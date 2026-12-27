import { ClaudeAgent } from './anthropic-agent';
import { ModelInvalidResponseError, ModelRefusalError } from '../errors';
import { SILENT_LOGGING, ReplySchema } from '../testing/fixtures';
import { type AIMessage } from '../types';

/**
 * Anthropic signals a safety refusal as `stop_reason: "refusal"` with an empty content
 * array. Both ask paths must surface that as ModelRefusalError — not the generic "Empty
 * response" — so a caller can tell "change the prompt" from "retry".
 */
const MESSAGES: AIMessage[] = [{ role: 'user', content: 'Say something.' }];

function refusingAgent(stop_details: unknown = null) {
    const agent = new ClaudeAgent('Mira', 'instruction', 'claude-sonnet-5-5', 'key', false, SILENT_LOGGING);
    (agent as any).client = {
        messages: { create: async () => ({ id: 'msg', stop_reason: 'refusal', stop_details, content: [], usage: { input_tokens: 10, output_tokens: 0 } }) },
    };
    return agent;
}

describe('ClaudeAgent refusal handling', () => {
    it('askText throws ModelRefusalError on stop_reason refusal', async () => {
        await expect(refusingAgent().askText(MESSAGES)).rejects.toBeInstanceOf(ModelRefusalError);
    });

    it('askWithZodSchema throws ModelRefusalError on stop_reason refusal', async () => {
        const err = await refusingAgent().askWithZodSchema(ReplySchema, MESSAGES).catch(e => e);
        expect(err).toBeInstanceOf(ModelRefusalError);
        expect(err.modelType).toBe('claude-sonnet-5-5');
        expect(err.message).toMatch(/refused/);
    });

    it('carries the category Anthropic gives as the reason, on both ask paths', async () => {
        const details = { type: 'refusal', category: 'reasoning_extraction', explanation: 'x' };
        for (const ask of [(x: ClaudeAgent) => x.askText(MESSAGES), (x: ClaudeAgent) => x.askWithZodSchema(ReplySchema, MESSAGES)]) {
            const err = await ask(refusingAgent(details)).catch(e => e);
            expect(err).toBeInstanceOf(ModelRefusalError);
            expect(err.reason).toBe('reasoning_extraction');
            expect(err.message).toMatch(/refused to answer \(stop_reason: refusal, category: reasoning_extraction\)/);
        }
        expect((await refusingAgent().askText(MESSAGES).catch(e => e)).reason).toBe('refusal');
    });

    it('still reports a plain empty response as ModelInvalidResponseError, not a refusal', async () => {
        const agent = new ClaudeAgent('Mira', 'instruction', 'claude-sonnet-5-5', 'key', false, SILENT_LOGGING);
        (agent as any).client = { messages: { create: async () => ({ id: 'msg', stop_reason: 'end_turn', content: [] }) } };
        const err = await agent.askText(MESSAGES).catch(e => e);
        expect(err).toBeInstanceOf(ModelInvalidResponseError);
        expect(err).not.toBeInstanceOf(ModelRefusalError);
        expect(err.message).toMatch(/Empty response/);
    });
});
