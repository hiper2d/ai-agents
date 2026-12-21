import { ClaudeAgent } from './anthropic-agent';
import { SILENT_LOGGING, ReplySchema } from '../testing/fixtures';
import type { AIMessage } from '../types';

/**
 * Pins the `thinking` field each Claude model gets, on both ask paths. The off switch differs
 * per model and a wrong one is a 400: Sonnet 5 takes `disabled`, Fable and Opus 5.5 reject it
 * (omit the field), Sonnet 5.5 rejects it and takes `between_tools` (no other thinking field),
 * Opus 5.6 and Sonnet 5.6 reject both (omit the field).
 * Haiku 5.5 takes `disabled` but rejects `enabled` thinking, so it must go adaptive when on.
 */
const MESSAGES: AIMessage[] = [{ role: 'user', content: 'Say something.' }];

function capture(model: string, enableThinking: boolean, response?: any) {
    const agent = new ClaudeAgent('Mira', 'instruction', model, 'key', enableThinking, SILENT_LOGGING);
    const calls: any[] = [];
    const options: any[] = [];
    (agent as any).client = {
        messages: {
            create: async (params: any, requestOptions?: any) => {
                calls.push(params);
                options.push(requestOptions);
                return response ?? {
                    id: 'msg', stop_reason: 'end_turn',
                    content: [{ type: 'text', text: '{"reply":"hi"}' }],
                    usage: { input_tokens: 10, output_tokens: 5 },
                };
            },
        },
    };
    return { agent, calls, options };
}

async function paramsFor(model: string, enableThinking: boolean) {
    const { agent, calls } = capture(model, enableThinking);
    await agent.askText(MESSAGES);
    await agent.askWithZodSchema(ReplySchema, MESSAGES).catch(() => undefined);
    return calls;
}

describe('ClaudeAgent thinking params', () => {
    it.each([
        ['claude-sonnet-5', { type: 'disabled' }],
        ['claude-sonnet-5-5', { type: 'between_tools' }],
        ['claude-haiku-5-5', { type: 'disabled' }],
        ['claude-opus-5-5', undefined],
        ['claude-opus-5-6', undefined],
        ['claude-sonnet-5-6', undefined],
        ['claude-fable-5-2', undefined],
    ])('thinking off on %s sends %j on both paths', async (model, expected) => {
        const calls = await paramsFor(model, false);
        expect(calls).toHaveLength(2);
        for (const params of calls) {
            expect(params.thinking).toEqual(expected);
            expect(params.output_config?.effort).toBeUndefined();
            expect(params.temperature).toBeUndefined();
        }
    });

    it.each(['claude-sonnet-5-5', 'claude-haiku-5-5'])(
        'thinking on for %s stays adaptive with a summarized display and effort', async (model) => {
            const calls = await paramsFor(model, true);
            for (const params of calls) {
                expect(params.thinking).toEqual({ type: 'adaptive', display: 'summarized' });
                expect(params.output_config.effort).toBe('high');
                expect(params.temperature).toBeUndefined();
            }
        });

    it('thinking on for Haiku 4.5 keeps the enabled budget mode', async () => {
        const calls = await paramsFor('claude-haiku-4-5', true);
        for (const params of calls) {
            expect(params.thinking).toEqual({ type: 'enabled', budget_tokens: 1024 });
            expect(params.output_config?.effort).toBeUndefined();
        }
    });
});

describe('ClaudeAgent structured output', () => {
    it('sends the Zod schema as a json_schema output format on the schema path only', async () => {
        const [textCall, schemaCall] = await paramsFor('claude-sonnet-5-5', true);
        expect(textCall.output_config.format).toBeUndefined();
        expect(schemaCall.output_config).toEqual({
            effort: 'high',
            format: {
                type: 'json_schema',
                schema: expect.objectContaining({ type: 'object', additionalProperties: false, required: ['reply'] }),
            },
        });
    });

    it('keeps the format when thinking is off and no effort is sent', async () => {
        const [, schemaCall] = await paramsFor('claude-sonnet-5-5', false);
        expect(schemaCall.output_config).toEqual({
            format: { type: 'json_schema', schema: expect.objectContaining({ type: 'object' }) },
        });
    });

    it('no longer appends a prose schema description to the last message', async () => {
        const [, schemaCall] = await paramsFor('claude-sonnet-5-5', false);
        const last = schemaCall.messages[schemaCall.messages.length - 1];
        const text = typeof last.content === 'string' ? last.content : last.content.map((b: any) => b.text ?? '').join('');
        expect(text).toBe('Say something.');
    });
});

describe('ClaudeAgent thinking blocks bound to their conversation', () => {
    const DROP = { type: 'adaptive', display: 'summarized', block_binding: { prefix_mismatch_behavior: 'drop_block' } };
    const BETA = { headers: { 'anthropic-beta': 'thinking-binding-controls-2026-08-01' } };

    it.each(['claude-opus-5-6', 'claude-sonnet-5-6', 'claude-fable-5-2'])(
        '%s asks for failing blocks to be dropped, with the beta header, on both paths', async (model) => {
            const { agent, calls, options } = capture(model, true);
            await agent.askText(MESSAGES);
            await agent.askWithZodSchema(ReplySchema, MESSAGES);
            expect(calls).toHaveLength(2);
            for (const params of calls) expect(params.thinking).toEqual(DROP);
            for (const o of options) expect(o).toEqual(BETA);
        });

    it.each(['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-haiku-5-5'])(
        '%s gets neither the setting nor the header', async (model) => {
            const { agent, calls, options } = capture(model, true);
            await agent.askText(MESSAGES);
            expect(calls[0].thinking).toEqual({ type: 'adaptive', display: 'summarized' });
            expect(options[0]).toBeUndefined();
        });

    it('sends no beta header when thinking is off', async () => {
        const { agent, options } = capture('claude-sonnet-5-6', false);
        await agent.askText(MESSAGES);
        expect(options[0]).toBeUndefined();
    });
});

describe('ClaudeAgent structured output that fails the schema', () => {
    it('reports schema_enforcement_failed as an invalid response', async () => {
        const { agent } = capture('claude-sonnet-5-6', true, {
            id: 'msg', stop_reason: 'schema_enforcement_failed',
            content: [{ type: 'text', text: '{"reply":' }],
            usage: { input_tokens: 10, output_tokens: 5 },
        });
        await expect(agent.askWithZodSchema(ReplySchema, MESSAGES)).rejects.toThrow(/schema_enforcement_failed/);
    });

    it('reads the JSON from the last text block', async () => {
        const { agent } = capture('claude-sonnet-5-6', true, {
            id: 'msg', stop_reason: 'end_turn',
            content: [{ type: 'text', text: '{"reply":' }, { type: 'text', text: '{"reply":"last"}' }],
            usage: { input_tokens: 10, output_tokens: 5 },
        });
        const [parsed] = await agent.askWithZodSchema(ReplySchema, MESSAGES);
        expect(parsed).toEqual({ reply: 'last' });
    });
});
