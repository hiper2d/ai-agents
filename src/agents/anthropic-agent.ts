import { ModelError, ModelRefusalError, ModelInvalidResponseError } from "../errors";
import { toAnthropicEffort } from "../reasoning-effort";
import { AbstractAgent } from "./abstract-agent";
import { AIMessage, BotResponseError, TokenUsage, AgentLoggingConfig, DEFAULT_LOGGING_CONFIG } from "../types";
import { Anthropic } from '@anthropic-ai/sdk';
import { calculateAnthropicCost } from "../pricing";
import { z } from 'zod';
import { ZodSchemaConverter } from '../zod-schema-converter';
import { parseAndValidateLlmJson } from '../json-response-parser';

type AnthropicRole = 'user' | 'assistant';

// Content block types for thinking-enabled messages
interface ThinkingBlock {
    type: 'thinking';
    thinking: string;
    signature?: string;  // Required for Claude 4+ multi-turn conversations
}

type CacheTtl = '5m' | '1h';
/** Prompt-cache setting for a ClaudeAgent: a TTL for every breakpoint, or 'off' for none. */
export type ClaudeCacheMode = CacheTtl | 'off';

/** Anthropic bills a cache write at a multiple of the input rate, by TTL. */
const CACHE_WRITE_MULTIPLIER: Record<CacheTtl, number> = { '5m': 1.25, '1h': 2 };

/**
 * Models that reject `thinking: {type: "disabled"}` with a 400 and can only run adaptive.
 * Fable has no non-thinking variant at all; Opus 5.5 (2026-09-22) dropped the disabled mode
 * that Opus 5 still accepted at effort <= high, answering with
 *   "thinking.type.disabled" is not supported for this model.
 * For these, omit `thinking` entirely — the API then runs adaptive at the model's default
 * effort, which is the only legal way to ask them for a cheap, shallow answer.
 */
const rejectsDisabledThinking = (model: string): boolean =>
    model.includes('fable') || model.includes('opus-5-5') ||
    model.includes('opus-5-6') || model.includes('sonnet-5-6');

/**
 * Sonnet 5.5 (2026-09-28) also rejects `disabled`, but unlike Fable and Opus 5.5 it has a real
 * off switch: `thinking: {type: "between_tools"}` turns off up-front thinking (only progress
 * notes between tool calls remain, and we send no tools). It takes no other field and is legal
 * only at effort <= high, so it goes out without `output_config`.
 * Sonnet 5.6 (2026-12-21) took the switch away again ("thinking.type.between_tools" is not
 * supported for this model): it is in rejectsDisabledThinking with Fable and Opus.
 */
const usesBetweenToolsForOff = (model: string): boolean => model.includes('sonnet-5-5');

/**
 * Every current Claude model thinks adaptively, steered by `output_config.effort`, and rejects
 * a non-default temperature. Only Haiku 4.5 predates that: it takes `enabled` thinking with
 * `budget_tokens`. Haiku 5.5 (2026-10-07) moved to adaptive and answers `enabled` with
 *   "thinking.type.enabled" is not supported for this model.
 * Unlike Sonnet 5.5 it still accepts `disabled` (and rejects `between_tools`).
 */
const usesAdaptiveThinking = (model: string): boolean => !model.includes('haiku-4');

/**
 * Models that answer a 400 when a thinking block comes back and ANYTHING before it differs
 * from the request that produced it: the system prompt, or any earlier message
 *   Invalid `signature` in `thinking` block. The block is bound to a different conversation.
 * Fable 5.2 runs the check on every account, Opus 5.6 and Sonnet 5.6 (2026-12-21) by default;
 * the 5.5 models "might or might not". Probed live 2026-12-21 on all three: an edited earlier
 * user message and a longer system prompt both 400; a moved cache_control marker does not.
 * A host can edit history for good reasons (a hidden message, a stored reply that lost one of
 * several thinking blocks), and a game must not stop on it, so for these models the agent asks
 * the API to drop the blocks that fail instead (`prefix_mismatch_behavior: "drop_block"`, beta
 * header below). With an unchanged history nothing is dropped and nothing changes; a drop
 * costs that turn's earlier reasoning and is logged from `input_transformations`.
 */
const checksThinkingBinding = (model: string): boolean =>
    model.includes('fable-5-2') || model.includes('opus-5-6') || model.includes('sonnet-5-6');
const THINKING_BINDING_BETA = 'thinking-binding-controls-2026-08-01';

/** The adaptive thinking config for a thinking-on request (see checksThinkingBinding). */
const adaptiveThinkingConfig = (model: string): Record<string, unknown> => ({
    type: 'adaptive',
    // display: "summarized" is required to surface the reasoning — these models default to
    // "omitted", which returns thinking blocks with an empty field.
    display: 'summarized',
    ...(checksThinkingBinding(model) ? { block_binding: { prefix_mismatch_behavior: 'drop_block' } } : {}),
});

/** Per-request options: the beta header `block_binding` needs, only where it is sent. */
const requestOptionsFor = (model: string, thinkingOn: boolean): { headers: Record<string, string> } | undefined =>
    thinkingOn && usesAdaptiveThinking(model) && checksThinkingBinding(model)
        ? { headers: { 'anthropic-beta': THINKING_BINDING_BETA } }
        : undefined;

interface TextBlock {
    type: 'text';
    text: string;
    cache_control?: { type: 'ephemeral'; ttl?: CacheTtl };
}

type ContentBlock = ThinkingBlock | TextBlock;

interface AnthropicMessage {
    role: AnthropicRole;
    content: string | ContentBlock[];
}

export class ClaudeAgent extends AbstractAgent {
    private readonly client: Anthropic;
    /**
     * TTL for every breakpoint this agent places (system tiers and the message anchor), or
     * 'off' to place none. Anthropic bills a 5m write at 1.25x input, a 1h write at 2x, reads
     * at 0.1x, and a read refreshes the timer on either TTL; with no breakpoint every token is
     * plain 1x input (Claude has no implicit caching). Caching pays only when enough of what
     * is written gets read back: break-even is ~22% of the prompt read at 5m and ~53% at 1h.
     * Measured on Werewolf (human-paced, consecutive calls for one bot 12-78 minutes apart):
     * 5m read 0-16% back, 1h 42-43% over 30 days of production bot turns (2026-11-06) — both
     * cost more than no cache, so that host sets 'off'. Default '1h' for continuous traffic
     * where calls land inside the window. One knob for all breakpoints on purpose: Anthropic
     * requires 1h entries to precede 5m ones, and a single TTL keeps that trivially true.
     */
    cacheTtl: ClaudeCacheMode = '1h';

    /**
     * Which message carries the message breakpoint (see applyCacheBreakpoint).
     * 'previous' (default): the second-to-last message, for hosts whose final message carries
     * content they never send again (an unsaved reminder) - a breakpoint there would only pay
     * the write. 'last': the final message, for hosts that replay every request in full on the
     * next one (Werewolf since 2026-11-15 stores its turn tail and replays it), so the whole
     * request is written and the next call reads all of it.
     */
    cacheAnchor: 'previous' | 'last' = 'previous';

    /** The cache_control to attach to a breakpoint, or none when caching is off. */
    private get cacheControl(): { cache_control: { type: 'ephemeral'; ttl: CacheTtl } } | Record<string, never> {
        return this.cacheTtl === 'off' ? {} : { cache_control: { type: 'ephemeral', ttl: this.cacheTtl } };
    }
    // System-prompt breakpoints, one per cache tier (see CACHE_TIER_MARKER):
    //   block 1 - shared static rules, byte-identical across all bots and games with the
    //             same rule set. Caches are scoped per model, so one entry serves every bot
    //             ON THAT MODEL (not the whole lobby), and any of their calls refreshes it;
    //   block 2 - per-bot identity + game state + summaries, byte-stable between the game's
    //             state writes (a lynch, the night resolution, the summary rewrite, the new
    //             day), so every call inside one of those windows reads it.
    // GM prompts have no marker → single block, same behavior as before. Haiku 4.5 needs a
    // 4096-token cacheable prefix, so tiers below that silently no-op there; Haiku 5.5 caches
    // from ~1024 tokens (measured 2026-10-08: a 1,083-token prefix was written, 492 was not).
    // A getter, not a field: `maxOutputTokens` can be raised after construction, and a field
    // initializer would snapshot the default and silently ignore the override.
    private get defaultParams(): Omit<Anthropic.MessageCreateParams, 'messages'> {
        return {
            max_tokens: this.maxOutputTokens,
            system: this.instructionParts.map(part => (
                { type: 'text' as const, text: part, ...this.cacheControl }
            )),
            model: this.model,
        };
    }

    // Log message templates
    private readonly logTemplates = {
        error: (name: string, error: unknown) => `Error in ${name} agent: ${error}`,
    };

    // Error message templates
    private readonly errorMessages = {
        emptyResponse: 'Empty response from Anthropic API',
        invalidFormat: 'Invalid response format from Anthropic API',
        apiError: (error: unknown) =>
            `Failed to get response from Anthropic API: ${error instanceof Error ? error.message : String(error)}`,
        unsupportedRole: (role: string) => `Unsupported role type: ${role}`,
    };


    constructor(
        name: string, 
        instruction: string, 
        model: string, 
        apiKey: string, 
        enableThinking: boolean = false,
        agentLoggingConfig: AgentLoggingConfig = DEFAULT_LOGGING_CONFIG.agents
    ) {
        super(name, instruction, model, 0.2, enableThinking, agentLoggingConfig);
        this.client = new Anthropic({
            apiKey: apiKey,
        });
    }



    /**
     * Unlike the base class, does NOT merge consecutive user messages: the Messages API
     * combines consecutive user turns into a single turn while preserving separate content
     * blocks, so the trailing reminder stays out of the persisted command block and the
     * fast cache breakpoint (see applyCacheBreakpoint) lands on bytes that repeat.
     */
    protected prepareMessages(messages: AIMessage[]): AIMessage[] {
        return messages;
    }

    /** Logs the thinking blocks the API dropped under `drop_block` (see checksThinkingBinding). */
    private logDroppedThinking(response: unknown): void {
        const dropped = (response as any)?.input_transformations;
        if (Array.isArray(dropped) && dropped.length > 0) {
            this.logger(`⚠️ ${this.model} dropped ${dropped.length} earlier thinking block(s): the history before them changed (${dropped.map((d: any) => `${d.path}: ${d.reason}`).join('; ')})`);
        }
    }

    private convertToAnthropicMessages(messages: AIMessage[]): AnthropicMessage[] {
        return messages.map(msg => ({
            role: this.convertRole(msg.role),
            content: msg.content
        }));
    }

    /**
     * Converts messages for thinking-enabled requests.
     * Assistant messages include thinking blocks ONLY if they have valid signatures.
     * If a signature is missing, the thinking block is dropped to ensure API validity.
     */
    private convertToAnthropicMessagesWithThinking(messages: AIMessage[]): AnthropicMessage[] {
        // Track thinking stats for aggregated logging
        let assistantMsgCount = 0;
        let withThinking = 0;
        let withValidAnthropicSig = 0;
        let droppedGoogleSig = 0;
        let droppedNoSig = 0;

        const result = messages.map(msg => {
            const role = this.convertRole(msg.role);

            if (role === 'assistant') {
                assistantMsgCount++;

                if (msg.thinking && msg.anthropicThinkingSignature) {
                    withThinking++;
                    withValidAnthropicSig++;
                    const thinkingBlock: ThinkingBlock = {
                        type: 'thinking',
                        thinking: msg.thinking,
                        signature: msg.anthropicThinkingSignature
                    };
                    const contentBlocks: ContentBlock[] = [
                        thinkingBlock,
                        { type: 'text', text: msg.content }
                    ];
                    return { role, content: contentBlocks };
                }

                // Track dropped thinking
                if (msg.thinking) {
                    withThinking++;
                    if (msg.googleThoughtSignature) {
                        droppedGoogleSig++;
                    } else {
                        droppedNoSig++;
                    }
                }

                // Fallback for text-only messages or messages with missing signatures
                return { role, content: msg.content };
            }

            // User messages remain as simple strings
            return { role, content: msg.content };
        });

        // Log aggregated thinking stats once
        if (withThinking > 0) {
            const dropped = droppedGoogleSig + droppedNoSig;
            let dropReason = '';
            if (droppedGoogleSig > 0) dropReason += `${droppedGoogleSig} with Google signature`;
            if (droppedNoSig > 0) dropReason += `${droppedNoSig > 0 && droppedGoogleSig > 0 ? ', ' : ''}${droppedNoSig} without signature`;

            this.logger(`📊 Thinking history: ${assistantMsgCount} assistant msgs, ${withThinking} with thinking, ` +
                `${withValidAnthropicSig} included, ${dropped} dropped${dropped > 0 ? ` (${dropReason})` : ''}`);
        }

        return result;
    }

    /**
     * Breakpoint 2 (fast tier): the last message that will be re-sent byte-identically on
     * the next request. That is the SECOND-to-last message, not the last one — the final
     * user message carries unpersisted content (the reminder postfix / schema description)
     * appended to the GM command, so its bytes never repeat and a breakpoint there would be
     * a pure 1.25x write tax with no reads. The second-to-last message (the bot's previous
     * reply, or an earlier flushed block) reappears verbatim next turn, where the moved-
     * forward breakpoint finds it via the 20-block lookback.
     *
     * With `cacheAnchor = 'last'` the host says its final message IS replayed, and the
     * breakpoint goes on the last message instead.
     *
     * NOT the top-level auto-caching mode: that mode targets the LAST cacheable block,
     * which for us is exactly the never-repeated tail — every entry it wrote would be dead.
     */
    private applyCacheBreakpoint(messages: AnthropicMessage[]): void {
        if (this.cacheTtl === 'off') {
            return;
        }
        const back = this.cacheAnchor === 'last' ? 1 : 2;
        if (messages.length < back) {
            return; // nothing to anchor on: the system-prompt breakpoint still applies
        }
        const anchor = messages[messages.length - back];
        if (typeof anchor.content === 'string') {
            if (anchor.content.length > 0) {
                anchor.content = [{ type: 'text', text: anchor.content, cache_control: { type: 'ephemeral', ttl: this.cacheTtl } }];
            }
            return;
        }
        // Thinking blocks are not cacheable — mark the last text block instead.
        for (let i = anchor.content.length - 1; i >= 0; i--) {
            const block = anchor.content[i];
            if (block.type === 'text' && block.text.length > 0) {
                block.cache_control = { type: 'ephemeral', ttl: this.cacheTtl };
                return;
            }
        }
    }

    /**
     * Builds TokenUsage from the response. Anthropic's input_tokens EXCLUDES cached tokens
     * (total prompt = input_tokens + cache_read + cache_creation), unlike the OpenAI-shaped
     * providers whose prompt_tokens include them — so reconstruct the full prompt size here
     * before pricing. Cache reads bill at the cacheHitPrice (~0.1x). Cache writes bill at a
     * multiple of input by TTL (1.25x for 5m, 2x for 1h); MODEL_PRICING has no write rate, so
     * the premium is added on top at the call's effective input rate (which keeps any
     * long-context tier). Until 0.33.0 writes were priced at plain input, under-reporting
     * every 1h write by half.
     */
    private buildTokenUsage(usage: Anthropic.Messages.Usage): TokenUsage {
        const cacheReadTokens = usage.cache_read_input_tokens ?? 0;
        const cacheWriteTokens = usage.cache_creation_input_tokens ?? 0;
        const uncachedInputTokens = usage.input_tokens || 0;
        const inputTokens = uncachedInputTokens + cacheReadTokens + cacheWriteTokens;
        const outputTokens = usage.output_tokens || 0;
        let cost = calculateAnthropicCost(this.model, inputTokens, outputTokens, cacheReadTokens);

        if (cacheWriteTokens > 0) {
            // Split by TTL when the API reports it; otherwise every write used this agent's TTL.
            const byTtl = usage.cache_creation;
            const written1h = byTtl ? byTtl.ephemeral_1h_input_tokens ?? 0 : (this.cacheTtl === '1h' ? cacheWriteTokens : 0);
            const written5m = byTtl ? byTtl.ephemeral_5m_input_tokens ?? 0 : cacheWriteTokens - written1h;
            const inputRate = inputTokens > 0 ? calculateAnthropicCost(this.model, inputTokens, 0, 0) / inputTokens : 0;
            cost += inputRate * (written1h * (CACHE_WRITE_MULTIPLIER['1h'] - 1) + written5m * (CACHE_WRITE_MULTIPLIER['5m'] - 1));
        }

        if (cacheReadTokens > 0 || cacheWriteTokens > 0) {
            this.logger(`💾 Prompt cache: ${cacheReadTokens} read, ${cacheWriteTokens} written, ${uncachedInputTokens} uncached`);
        }

        return {
            inputTokens,
            outputTokens,
            totalTokens: inputTokens + outputTokens,
            costUSD: cost,
            // Breakdowns of inputTokens, omitted when zero (Firestore rejects undefined).
            ...(cacheReadTokens > 0 ? { cachedInputTokens: cacheReadTokens } : {}),
            ...(cacheWriteTokens > 0 ? { cacheWriteTokens } : {})
        };
    }

    private convertRole(role: string): AnthropicRole {
        if (role === 'system' || role === 'user') {
            return 'user';
        }
        if (role === 'assistant') {
            return 'assistant';
        }
        throw new Error(this.errorMessages.unsupportedRole(role));
    }

    /**
     * Schema-validated ask on Anthropic structured outputs: the Zod schema goes out as JSON
     * Schema in `output_config.format`, so the API constrains the reply to that shape and the
     * model cannot answer in another one. Until 0.25.0 the schema was only described in prose
     * appended to the last message and the reply parsed as text; Sonnet 5.5 once answered a
     * vote with a tool-call shaped `<invoke name="json">` block instead (2026-10-18). The
     * field descriptions travel inside the schema, so nothing is appended to the prompt any
     * more. The reply is still run through the shared lenient parser + Zod on our side: same
     * error messages for the host's retry hints, and a guard for a null-formatted reply.
     */
    async doAskWithZodSchema<T>(zodSchema: z.ZodSchema<T>, messages: AIMessage[]): Promise<[T, string, TokenUsage?, string?]> {
        // Validate roles first, before entering the main try-catch block
        const aiMessages = this.prepareMessages(messages);

        this.logAsking(messages);
        this.logMessages(messages);

        try {
            // Use thinking if enabled for this agent
            const canUseThinking = this.enableThinking;

            // Convert messages - use thinking-aware conversion when thinking can be used
            const anthropicMessages = canUseThinking
                ? this.convertToAnthropicMessagesWithThinking(aiMessages)
                : this.convertToAnthropicMessages(aiMessages);
            this.applyCacheBreakpoint(anthropicMessages);

            const params: Anthropic.MessageCreateParams = {
                ...this.defaultParams,
                messages: anthropicMessages as Anthropic.MessageParam[],
            };

            // Add thinking config for Anthropic models with thinking mode.
            // Adaptive models reject the temperature param (and budget_tokens) — only Haiku 4.5
            // still uses enabled thinking with a budget (see usesAdaptiveThinking).
            // Fable's thinking is always on: it has no non-thinking variant and rejects
            // thinking:{type:"disabled"}, so it only ever hits the adaptive branch below.
            const adaptive = usesAdaptiveThinking(this.model);
            if (canUseThinking) {
                if (adaptive) {
                    // Adaptive thinking with effort control.
                    (params as any).thinking = adaptiveThinkingConfig(this.model);
                    (params as any).output_config = { effort: toAnthropicEffort(this.reasoningEffort ?? "high") };
                } else {
                    // Haiku 4.5 uses enabled thinking with budget
                    (params as any).thinking = { type: "enabled", budget_tokens: this.thinkingBudgetTokens ?? 1024 };
                    params.temperature = 1;
                }
            } else if (adaptive) {
                // Opus 4.8 / Sonnet 5 reject a non-default temperature. Sonnet 5 also defaults to
                // adaptive thinking when `thinking` is omitted, so disable it explicitly to keep the
                // non-thinking variant from reasoning (avoiding extra thinking cost and latency).
                // Fable, Opus 5.5+ and Sonnet 5.6 refuse the disabled mode outright — leave `thinking` unset.
                // Sonnet 5.5 refuses it too, but turns thinking off with `between_tools`.
                if (usesBetweenToolsForOff(this.model)) {
                    (params as any).thinking = { type: "between_tools" };
                } else if (!rejectsDisabledThinking(this.model)) {
                    (params as any).thinking = { type: "disabled" };
                }
            } else {
                // Older models (Haiku 4.5): no adaptive thinking; pass the configured temperature.
                params.temperature = this.temperature;
            }

            // Structured output: merged into output_config next to `effort` (set above for
            // adaptive thinking), never replacing it. Each distinct schema is compiled once by
            // Anthropic and cached for 24h, so the handful of fixed game schemas cost one slow
            // first call each.
            params.output_config = {
                ...(params.output_config ?? {}),
                format: { type: 'json_schema', schema: ZodSchemaConverter.toAnthropicSchema(zodSchema) },
            };

            let response;
            try {
                response = await this.client.messages.create(params, requestOptionsFor(this.model, canUseThinking));
            } catch (apiError) {
                // Re-throw API errors immediately without wrapping them in schema validation errors
                this.logger(this.logTemplates.error(this.name, apiError));
                throw new Error(this.errorMessages.apiError(apiError));
            }

            if ((response as any).stop_reason === 'refusal') {
                throw new ModelRefusalError(this.model, undefined, 'refusal');
            }
            this.logDroppedThinking(response);
            // Opus 5.6 / Sonnet 5.6: a structured output can stop with HTTP 200 and this stop
            // reason, the JSON missing or unfinished. Malformed, so the host's one re-send applies.
            if ((response as any).stop_reason === 'schema_enforcement_failed') {
                throw new ModelInvalidResponseError(this.model, 'The model stopped without matching the answer schema (stop_reason: schema_enforcement_failed)');
            }
            if (!('content' in response) || !Array.isArray(response.content) || response.content.length === 0) {
                throw new ModelInvalidResponseError(this.model, this.errorMessages.emptyResponse);
            }

            // Handle thinking content if present and find text content
            let textContent = null;
            let thinkingContent = "";
            let anthropicThinkingSignature = "";

            for (const block of response.content) {
                // Extract thinking content and signature
                if (this.enableThinking && (block as any).type === 'thinking' && 'thinking' in block) {
                    thinkingContent = (block as any).thinking;
                    // Extract signature if present (required for Claude 4+ multi-turn)
                    if ('signature' in block) {
                        anthropicThinkingSignature = (block as any).signature;
                    }
                }

                // The JSON is the LAST text block (an earlier one can hold unfinished JSON)
                if ('text' in block && block.text) {
                    textContent = block.text;
                }
            }

            if (!textContent) {
                throw new ModelInvalidResponseError(this.model, this.errorMessages.invalidFormat);
            }

            // The text block is the schema-shaped JSON. Validate it on our side anyway: same
            // lenient parser and error wording as every other agent, so a host's retry hints
            // keep matching, and a defence for a reply the format did not constrain (e.g. a
            // max_tokens cut mid-object).
            const parsedData = parseAndValidateLlmJson(textContent, zodSchema, (m) => this.logger(m), this.model);

            this.logger(`✅ Response validated successfully with Zod schema`);

            // Extract token usage information
            let tokenUsage: TokenUsage | undefined;
            if (response.usage) {
                tokenUsage = this.buildTokenUsage(response.usage);

                // Log thinking information if available
                if (this.enableThinking && thinkingContent) {
                    this.logger(`Thinking enabled: ${thinkingContent.length} characters of thinking content`);
                    this.logger(`Note: Thinking tokens are included in output token count and cost`);
                }
            }

            if (parsedData) {
                this.logReply(parsedData, thinkingContent || undefined, tokenUsage);
            }

            return [parsedData, thinkingContent, tokenUsage, anthropicThinkingSignature || undefined];

        } catch (error) {
            // Typed model errors carry their own meaning (a refusal is not retryable and not
            // an API failure) — let them through untouched, as GoogleAgent does with its
            // ModelError family.
            if (error instanceof ModelError) {
                throw error;
            }
            const errorDetails = error instanceof Error ? error.message : String(error);

            // Check if this is an API overload error (529) which is recoverable
            const isRecoverable = errorDetails.includes('overloaded_error') ||
                errorDetails.includes('529') ||
                errorDetails.includes('rate_limit');

            throw new BotResponseError(
                'Failed to get response from Anthropic API with Zod schema',
                errorDetails,
                {
                    model: this.model,
                    agentName: this.name,
                    apiProvider: 'Anthropic',
                    schemaType: 'zod'
                },
                isRecoverable
            );
        }
    }

    /**
     * Plain-text ask: same request as askWithZodSchema but without a schema description
     * appended to the prompt and without JSON parsing. Thinking blocks and signatures
     * are extracted identically.
     */
    async doAskText(messages: AIMessage[]): Promise<[string, string, TokenUsage?, string?]> {
        const aiMessages = this.prepareMessages(messages);

        this.logAsking(messages);
        this.logMessages(messages);

        try {
            const canUseThinking = this.enableThinking;

            const anthropicMessages = canUseThinking
                ? this.convertToAnthropicMessagesWithThinking(aiMessages)
                : this.convertToAnthropicMessages(aiMessages);
            this.applyCacheBreakpoint(anthropicMessages);

            const params: Anthropic.MessageCreateParams = {
                ...this.defaultParams,
                messages: anthropicMessages as Anthropic.MessageParam[],
            };

            // Add thinking config for Anthropic models with thinking mode.
            // Adaptive models have deprecated the temperature param (and budget_tokens). Fable's
            // thinking is always on: it rejects thinking:{type:"disabled"}, so it only ever hits
            // the adaptive branch below.
            const adaptive = usesAdaptiveThinking(this.model);
            if (canUseThinking) {
                if (adaptive) {
                    (params as any).thinking = adaptiveThinkingConfig(this.model);
                    (params as any).output_config = { effort: toAnthropicEffort(this.reasoningEffort ?? "high") };
                } else {
                    (params as any).thinking = { type: "enabled", budget_tokens: this.thinkingBudgetTokens ?? 1024 };
                    params.temperature = 1;
                }
            } else if (adaptive) {
                // Opus 4.8 / Sonnet 5 reject a non-default temperature and default to adaptive
                // thinking when `thinking` is omitted; disable it explicitly for the non-thinking variant.
                // Fable, Opus 5.5+ and Sonnet 5.6 refuse the disabled mode outright — leave `thinking` unset.
                // Sonnet 5.5 refuses it too, but turns thinking off with `between_tools`.
                if (usesBetweenToolsForOff(this.model)) {
                    (params as any).thinking = { type: "between_tools" };
                } else if (!rejectsDisabledThinking(this.model)) {
                    (params as any).thinking = { type: "disabled" };
                }
            } else {
                // Older models (Haiku 4.5): no adaptive thinking; pass the configured temperature.
                params.temperature = this.temperature;
            }

            let response;
            try {
                response = await this.client.messages.create(params, requestOptionsFor(this.model, canUseThinking));
            } catch (apiError) {
                this.logger(this.logTemplates.error(this.name, apiError));
                throw new Error(this.errorMessages.apiError(apiError));
            }

            if ((response as any).stop_reason === 'refusal') {
                throw new ModelRefusalError(this.model, undefined, 'refusal');
            }
            this.logDroppedThinking(response);
            if (!('content' in response) || !Array.isArray(response.content) || response.content.length === 0) {
                throw new ModelInvalidResponseError(this.model, this.errorMessages.emptyResponse);
            }

            // Extract thinking and concatenate all text blocks
            const textParts: string[] = [];
            let thinkingContent = "";
            let anthropicThinkingSignature = "";

            for (const block of response.content) {
                if (this.enableThinking && (block as any).type === 'thinking' && 'thinking' in block) {
                    thinkingContent = (block as any).thinking;
                    if ('signature' in block) {
                        anthropicThinkingSignature = (block as any).signature;
                    }
                }

                if ('text' in block) {
                    textParts.push(block.text);
                }
            }

            const textContent = textParts.join('');
            if (!textContent) {
                throw new ModelInvalidResponseError(this.model, this.errorMessages.emptyResponse);
            }

            let tokenUsage: TokenUsage | undefined;
            if (response.usage) {
                tokenUsage = this.buildTokenUsage(response.usage);

                if (this.enableThinking && thinkingContent) {
                    this.logger(`Thinking enabled: ${thinkingContent.length} characters of thinking content`);
                    this.logger(`Note: Thinking tokens are included in output token count and cost`);
                }
            }

            this.logReply(textContent, thinkingContent || undefined, tokenUsage);

            return [textContent, thinkingContent, tokenUsage, anthropicThinkingSignature || undefined];

        } catch (error) {
            // Typed model errors carry their own meaning (a refusal is not retryable and not
            // an API failure) — let them through untouched, as GoogleAgent does with its
            // ModelError family.
            if (error instanceof ModelError) {
                throw error;
            }
            const errorDetails = error instanceof Error ? error.message : String(error);

            const isRecoverable = errorDetails.includes('overloaded_error') ||
                errorDetails.includes('529') ||
                errorDetails.includes('rate_limit');

            throw new BotResponseError(
                'Failed to get response from Anthropic API',
                errorDetails,
                {
                    model: this.model,
                    agentName: this.name,
                    apiProvider: 'Anthropic',
                    schemaType: 'text'
                },
                isRecoverable
            );
        }
    }
}
