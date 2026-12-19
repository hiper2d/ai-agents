/**
 * Live suite for the Mistral agent (Mistral SDK chat.complete). Real calls; skips itself
 * when MISTRAL_API_KEY is missing. What it pins:
 * - schema asks return typed replies with token usage AND a reasoning trace on both hybrid
 *   models (Small 4, Large 4) — `reasoning_effort` rides in the wire body and the trace
 *   arrives as a `thinking` content chunk even with json_schema structured output
 * - a stored trace on a prior assistant turn is replayed as [thinking, text] chunks and the
 *   API accepts the shape
 * - a large 8-character structured response parses cleanly on Small
 * - provider errors, empty choices, and missing content surface as the agent's own errors
 * - catalog pricing for Large and Small
 */
import { MistralAgent } from './mistral-agent';
import { API_KEY_CONSTANTS, LLM_CONSTANTS, SupportedAiModels, calculateModelCost, isHybridThinkingModel } from '../catalog';
import { validateResponse } from '../zod-validate';
import type { AIMessage } from '../types';
import { assistantPrompt, sampleHistory, ReplySchema, SceneSchema, SILENT_LOGGING } from '../testing/fixtures';

const apiKey = process.env[API_KEY_CONSTANTS.MISTRAL];
const describeLive = apiKey ? describe : describe.skip;

const createAgent = (name: string, modelType: string, enableThinking?: boolean): MistralAgent =>
    new MistralAgent(
        name,
        assistantPrompt({ name }),
        SupportedAiModels[modelType].modelApiName,
        apiKey || 'test_key',
        enableThinking ?? SupportedAiModels[modelType].hasThinking,
        SILENT_LOGGING,
    );

const SCENE_REQUEST: AIMessage[] = [{
    role: 'user',
    content: 'Invent a scene in the ruined castle with exactly 8 characters. For each give a name, a role in the party, and one spoken line. Reply as JSON.',
}];

describe('MistralAgent live', () => {
    describeLive('askWithZodSchema against the real API', () => {
        const expectTypedReplyWithTrace = async (modelType: string) => {
            const agent = createAgent('Mira', modelType);
            const [response, thinking, tokenUsage] = await agent.askWithZodSchema(ReplySchema, sampleHistory());

            expect(typeof response).toBe('object');
            expect(typeof response.reply).toBe('string');
            expect(response.reply.length).toBeGreaterThan(0);
            // reasoning_effort: high — the thinking chunk arrives alongside json_schema output.
            expect(thinking.length).toBeGreaterThan(0);

            expect(tokenUsage).toBeDefined();
            expect(tokenUsage!.inputTokens).toBeGreaterThan(0);
            expect(tokenUsage!.outputTokens).toBeGreaterThan(0);
            expect(tokenUsage!.totalTokens).toBe(tokenUsage!.inputTokens + tokenUsage!.outputTokens);
            expect(tokenUsage!.costUSD).toBeGreaterThan(0);
            console.log(`ℹ️ ${modelType} schema ask: ${thinking.length} chars of thinking, ${tokenUsage!.outputTokens} output tokens, ${tokenUsage!.durationMs}ms`);
        };

        it('Mistral 5 Nano returns a typed reply with a reasoning trace', async () => {
            await expectTypedReplyWithTrace(LLM_CONSTANTS.MISTRAL_NANO);
        }, 60000);

        it('Mistral 5 Flash returns a typed reply with a reasoning trace', async () => {
            await expectTypedReplyWithTrace(LLM_CONSTANTS.MISTRAL_FLASH);
        }, 60000);

        it('replays a stored trace on a prior assistant turn as thinking chunks', async () => {
            const agent = createAgent('Mira', LLM_CONSTANTS.MISTRAL_NANO);
            const history = sampleHistory();
            // First turn: capture a real trace.
            const [, firstThinking] = await agent.askWithZodSchema(ReplySchema, history.slice(0, 1));
            expect(firstThinking.length).toBeGreaterThan(0);

            // Second turn: the prior answer carries that trace; the API must accept the shape.
            const withTrace: AIMessage[] = [
                history[0],
                { ...history[1], thinking: firstThinking },
                history[2],
            ];
            const [response, thinking, tokenUsage] = await agent.askWithZodSchema(ReplySchema, withTrace);
            expect(response.reply.length).toBeGreaterThan(0);
            expect(thinking.length).toBeGreaterThan(0);
            expect(tokenUsage!.costUSD).toBeGreaterThan(0);
        }, 90000);

        it('Mistral 5 Nano generates an 8-character scene with reasoning on', async () => {
            const agent = createAgent('Narrator', LLM_CONSTANTS.MISTRAL_NANO);
            agent.maxOutputTokens = 16384;
            const [scene, thinking, tokenUsage] = await agent.askWithZodSchema(SceneSchema, SCENE_REQUEST);

            expect(scene.characters).toHaveLength(8);
            expect(thinking.length).toBeGreaterThan(0);
            expect(tokenUsage!.costUSD).toBeGreaterThan(0);
        }, 120000);
    });

    describeLive('askText against the real API', () => {
        it('Mistral 5 Nano returns plain text from its [thinking, text] content array', async () => {
            const agent = createAgent('Mira', LLM_CONSTANTS.MISTRAL_NANO);
            const [reply, thinking, tokenUsage] = await agent.askText([
                { role: 'user', content: 'Introduce yourself to the party in two sentences.' },
            ]);

            expect(typeof reply).toBe('string');
            expect(reply.trim().length).toBeGreaterThan(0);
            expect(reply).not.toMatch(/"type"\s*:\s*"thinking"/);
            expect(thinking.length).toBeGreaterThan(0);
            expect(tokenUsage!.outputTokens).toBeGreaterThan(0);
        }, 60000);
    });

    describe('error handling', () => {
        const small = SupportedAiModels[LLM_CONSTANTS.MISTRAL_NANO].modelApiName;
        const ping: AIMessage[] = [{ role: 'user', content: 'Test message' }];

        it('wraps API errors in the agent error, not a schema error', async () => {
            const agent = new MistralAgent('Mira', 'Test instruction', small, 'invalid_api_key', false, SILENT_LOGGING);
            await expect(agent.askWithZodSchema(ReplySchema, ping))
                .rejects.toThrow('Failed to get response from Mistral API');
        }, 30000);

        it('rejects a response with no choices', async () => {
            const agent = createAgent('Mira', LLM_CONSTANTS.MISTRAL_NANO);
            (agent as any).client.chat.complete = jest.fn().mockResolvedValue({ choices: [] });
            await expect(agent.askWithZodSchema(ReplySchema, ping))
                .rejects.toThrow('Empty or undefined response from Mistral API');
        });

        it('rejects a choice with no content', async () => {
            const agent = createAgent('Mira', LLM_CONSTANTS.MISTRAL_NANO);
            (agent as any).client.chat.complete = jest.fn().mockResolvedValue({ choices: [{ message: {} }] });
            await expect(agent.askWithZodSchema(ReplySchema, ping))
                // Since 0.30.0 a missing body is a ModelInvalidResponseError (the one kind the
                // host may re-send once), not the generic provider wrapper.
                .rejects.toThrow('failed to produce a valid response: Invalid response format from Mistral API');
        });
    });

    describe('a reply cut off at the output cap', () => {
        const ping: AIMessage[] = [{ role: 'user', content: 'Test message' }];

        it('names the cap instead of a JSON parse error, and stays re-sendable', async () => {
            const agent = createAgent('Mira', LLM_CONSTANTS.MISTRAL_NANO);
            // The production shape of 2026-12-19: the trace used the whole budget, no text chunk.
            (agent as any).client.chat.complete = jest.fn().mockResolvedValue({
                choices: [{ finishReason: 'length', message: { content: [{ type: 'thinking', thinking: [{ type: 'text', text: 'still weighing...' }] }] } }],
            });
            const error: any = await agent.askWithZodSchema(ReplySchema, ping).catch((e) => e);
            expect(error.message).toContain('was cut off at the 16384-token output cap (reasoning included)');
            expect(error.truncated).toBe(false);
        });

        it('still accepts a complete object that ended exactly at the cap', async () => {
            const agent = createAgent('Mira', LLM_CONSTANTS.MISTRAL_NANO);
            (agent as any).client.chat.complete = jest.fn().mockResolvedValue({
                choices: [{ finishReason: 'length', message: { content: [{ type: 'text', text: '{"reply":"pong"}' }] } }],
            });
            const [response] = await agent.askWithZodSchema(ReplySchema, ping);
            expect(response.reply).toBe('pong');
        });
    });

    describe('catalog', () => {
        it('both Mistral 5 models get a 16384-token output cap', () => {
            expect(SupportedAiModels[LLM_CONSTANTS.MISTRAL_NANO].maxOutputTokens).toBe(16384);
            expect(SupportedAiModels[LLM_CONSTANTS.MISTRAL_FLASH].maxOutputTokens).toBe(16384);
        });

        it('Mistral 5 Nano: $0.105 in / $0.30 out per 1M', () => {
            const apiName = SupportedAiModels[LLM_CONSTANTS.MISTRAL_NANO].modelApiName;
            expect(calculateModelCost(apiName, 1_000_000, 1_000_000)).toBeCloseTo(0.405, 4);
        });

        it('Mistral 5 Flash: $0.21 in / $0.60 out per 1M', () => {
            const apiName = SupportedAiModels[LLM_CONSTANTS.MISTRAL_FLASH].modelApiName;
            expect(calculateModelCost(apiName, 1_000_000, 1_000_000)).toBeCloseTo(0.81, 4);
        });

        it('every entry always reasons, pinned to low effort, and is not hybrid', () => {
            for (const id of [LLM_CONSTANTS.MISTRAL_FLASH, LLM_CONSTANTS.MISTRAL_NANO]) {
                const config = SupportedAiModels[id];
                expect(config.hasThinking).toBe(true);
                expect(config.reasoningEffort).toBe('low');
                expect(isHybridThinkingModel(config.modelApiName)).toBe(false);
            }
        });
    });

    describe('validation helper', () => {
        it('accepts a matching object and rejects a mismatched one', () => {
            expect(validateResponse(ReplySchema, { reply: 'Hello from the castle.' }).reply).toBe('Hello from the castle.');
            expect(() => validateResponse(ReplySchema, { message: 'wrong key' })).toThrow();
        });
    });
});
