import type { ReasoningEffort } from './catalog';

/**
 * Per-provider reasoning-effort vocabularies.
 *
 * `ReasoningEffort` (catalog.ts) is the union of every provider's scale so a catalog entry or
 * a per-call override can name any level; each provider accepts only its own slice and most
 * reject the rest with a 400. The `to<Provider>Effort` helpers clamp a generic level to the
 * nearest one the provider takes, so a consumer can say "high" for every model and let the
 * agent translate. Nearest is by rank on the shared scale; a tie resolves upward (asking for
 * "medium" from a provider with only low|high gets high — never less reasoning than asked).
 *
 * Verified against provider docs 2026-08-30:
 * - OpenAI GPT-5.x: minimal|low|medium|high|xhigh
 * - Anthropic adaptive thinking (Fable 5 / Opus 4.8 / Sonnet 5): low|medium|high|xhigh|max
 * - Gemini 3.x thinkingLevel: minimal|low|medium|high (4 Neon rejects minimal; Helium takes it, and xhigh)
 * - Z.AI GLM-5.3 / 5.3-Flash: low|high|max only
 * - DeepSeek V4: low|high|max (the API itself aliases medium → high)
 * - Sakana Fugu (verified live 2026-09-20): high|xhigh|max on every model ("low" → 400 naming
 *   exactly that enum). The server default is xhigh for fugu-ultra and high for the rest.
 * - Meta Muse Spark (verified 2026-09-12): minimal|low|medium|high|xhigh|max ("none" → 400; max is
 *   Standard tier only)
 * - Mistral Small 4 / Medium 3.5 / Large 4: the documented API enum is
 *   none|minimal|low|medium|high|xhigh, but Small 4 accepts only "none" and "high" (each other
 *   value is a 400 "not supported for this model, supported values: [high, none]", checked
 *   2026-10-06). Large 4 takes low|medium|high since at least 2026-10-30 (its 400 for "none"
 *   lists exactly those), but the level barely changed its latency or trace size on real game
 *   turns and it is pinned to the documented "high" default, so the shared slice stays just
 *   high: a lower request on Large clamps up rather than risk a 400 on Small. Reasoning is OFF
 *   on Small unless the field is sent ("none" = "don't reason", which an agent expresses by
 *   omitting the field); Large reasons even when the field is omitted.
 * - Mistral 5 Nano / Flash (the only Mistral entries since 0.50.0; model list and live 400s,
 *   2026-12-17): low|high|max. "none" and "medium" are a 400, so reasoning cannot be turned
 *   off, and the notes above about Small 4 and Large 4 are history.
 * - xAI Grok 4.7 (docs.x.ai/developers/model-capabilities/text/reasoning, 2026-09-22):
 *   low|medium|high|xhigh, default high, sent on the Responses API as `reasoning: {effort}`.
 *   Chat Completions has no equivalent. Grok 4.6 and earlier had no knob at all.
 * - Moonshot Kimi K3 (platform.kimi.ai/docs/guide/use-reasoning-effort, 2026-09-22):
 *   low|high|max, default max, top-level on Chat Completions. Moonshot shipped the lower
 *   levels after launch; K3 accepted only "max" when this agent was written. K3.2 Flash
 *   (same page, 2026-12-28) takes low|medium|high|xhigh|max, default max.
 * - Qwen 3.8 max/flash (docs.qwencloud.com, re-probed 2026-09-22): low|medium|xhigh, default
 *   xhigh, with `high` and `max` aliased onto xhigh and `minimal` onto low. It is a coarse
 *   alias for thinking_budget (low = 4,096, medium = 16,384, xhigh = 262,144 tokens) and the
 *   two are mutually exclusive — sending both is a 400. QwenAgent sends the budget instead,
 *   because 1,024 is tighter than the lowest level effort can express.
 * - MiniMax M3.1 Flash (platform.minimax.io text-chat-openai reference, 2026-10-27):
 *   low|medium|high|xhigh|max, default max, top-level `reasoning_effort` on Chat Completions;
 *   "none" → 400. Only M3.1 Flash honours it — M3 and M2.x ignore the field.
 */
export type OpenAIReasoningEffort = 'minimal' | 'low' | 'medium' | 'high' | 'xhigh';
export type AnthropicReasoningEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export type GeminiReasoningEffort = 'minimal' | 'low' | 'medium' | 'high';
export type GlmReasoningEffort = 'low' | 'high' | 'max';
export type DeepSeekReasoningEffort = 'low' | 'high' | 'max';
export type FuguReasoningEffort = 'high' | 'xhigh' | 'max';
export type MetaReasoningEffort = 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export type MistralReasoningEffort = 'low' | 'high' | 'max';
export type XaiReasoningEffort = 'low' | 'medium' | 'high' | 'xhigh';
export type KimiReasoningEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export type MiniMaxReasoningEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

/** The shared scale, lowest first. */
export const REASONING_EFFORT_SCALE: readonly ReasoningEffort[] = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

export const OPENAI_REASONING_EFFORTS: readonly OpenAIReasoningEffort[] = ['minimal', 'low', 'medium', 'high', 'xhigh'];
export const ANTHROPIC_REASONING_EFFORTS: readonly AnthropicReasoningEffort[] = ['low', 'medium', 'high', 'xhigh', 'max'];
export const GEMINI_REASONING_EFFORTS: readonly GeminiReasoningEffort[] = ['minimal', 'low', 'medium', 'high'];
export const GLM_REASONING_EFFORTS: readonly GlmReasoningEffort[] = ['low', 'high', 'max'];
export const DEEPSEEK_REASONING_EFFORTS: readonly DeepSeekReasoningEffort[] = ['low', 'high', 'max'];
export const FUGU_REASONING_EFFORTS: readonly FuguReasoningEffort[] = ['high', 'xhigh', 'max'];
export const META_REASONING_EFFORTS: readonly MetaReasoningEffort[] = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
export const MISTRAL_REASONING_EFFORTS: readonly MistralReasoningEffort[] = ['low', 'high', 'max'];
export const XAI_REASONING_EFFORTS: readonly XaiReasoningEffort[] = ['low', 'medium', 'high', 'xhigh'];
/** K3 and K3.1 Pro (both serving tiers). */
export const KIMI_REASONING_EFFORTS: readonly KimiReasoningEffort[] = ['low', 'high', 'max'];
export const KIMI_FLASH_REASONING_EFFORTS: readonly KimiReasoningEffort[] = ['low', 'medium', 'high', 'xhigh', 'max'];
export const MINIMAX_REASONING_EFFORTS: readonly MiniMaxReasoningEffort[] = ['low', 'medium', 'high', 'xhigh', 'max'];

/** Clamps `effort` to the nearest level in `allowed` (by rank on the shared scale, ties go up). */
export function clampReasoningEffort<T extends ReasoningEffort>(effort: ReasoningEffort, allowed: readonly T[]): T {
    const rank = REASONING_EFFORT_SCALE.indexOf(effort);
    let best: T = allowed[0];
    let bestDistance = Infinity;
    for (const candidate of allowed) {
        const distance = Math.abs(REASONING_EFFORT_SCALE.indexOf(candidate) - rank);
        // Strictly closer wins; an equally close candidate wins only if it ranks higher.
        if (distance < bestDistance || (distance === bestDistance && REASONING_EFFORT_SCALE.indexOf(candidate) > REASONING_EFFORT_SCALE.indexOf(best))) {
            best = candidate;
            bestDistance = distance;
        }
    }
    return best;
}

export const toOpenAIEffort = (effort: ReasoningEffort): OpenAIReasoningEffort => clampReasoningEffort(effort, OPENAI_REASONING_EFFORTS);
export const toAnthropicEffort = (effort: ReasoningEffort): AnthropicReasoningEffort => clampReasoningEffort(effort, ANTHROPIC_REASONING_EFFORTS);
export const toGeminiEffort = (effort: ReasoningEffort): GeminiReasoningEffort => clampReasoningEffort(effort, GEMINI_REASONING_EFFORTS);
export const toGlmEffort = (effort: ReasoningEffort): GlmReasoningEffort => clampReasoningEffort(effort, GLM_REASONING_EFFORTS);
export const toDeepSeekEffort = (effort: ReasoningEffort): DeepSeekReasoningEffort => clampReasoningEffort(effort, DEEPSEEK_REASONING_EFFORTS);
export const toMetaEffort = (effort: ReasoningEffort): MetaReasoningEffort => clampReasoningEffort(effort, META_REASONING_EFFORTS);
export const toFuguEffort = (effort: ReasoningEffort): FuguReasoningEffort => clampReasoningEffort(effort, FUGU_REASONING_EFFORTS);
export const toMistralEffort = (effort: ReasoningEffort): MistralReasoningEffort => clampReasoningEffort(effort, MISTRAL_REASONING_EFFORTS);
export const toXaiEffort = (effort: ReasoningEffort): XaiReasoningEffort => clampReasoningEffort(effort, XAI_REASONING_EFFORTS);
/** The Flash models take two more levels than Pro. */
export const toKimiEffort = (effort: ReasoningEffort, modelApiName = ''): KimiReasoningEffort =>
    clampReasoningEffort(effort, modelApiName.includes('flash') ? KIMI_FLASH_REASONING_EFFORTS : KIMI_REASONING_EFFORTS);
export const toMiniMaxEffort = (effort: ReasoningEffort): MiniMaxReasoningEffort => clampReasoningEffort(effort, MINIMAX_REASONING_EFFORTS);
