/** One surface over both providers: the wire formats differ, the questions, answers and errors do not. */
import { calculateDecisionCost, ChoiceQuestion, decide, DecisionError, ScoreQuestion, YesNoQuestion } from './index';

const keys = { TYPESAFE_API_KEY: 'ts', OPENAI_API_KEY: 'sk' };
const questions = {
    dramatic: { type: 'yesNo', instructions: 'Is it dramatic?', criteria: { true: 'a confrontation' } } as YesNoQuestion,
    pick: { type: 'choice', instructions: 'Who?', criteria: { Ivo: null, Mara: 'the silent one' } } as ChoiceQuestion,
    reply: { type: 'score', instructions: 'Should Ivo reply?', criteria: ['no', 'maybe', 'must'] } as ScoreQuestion,
};
const neutral = {
    dramatic: { probability: 0.16 },
    pick: { choice: 'Ivo', probabilities: { Ivo: 0.9, Mara: 0.1 }, confidence: 0.8 },
    reply: { score: 1.6, probabilities: { '0': 0, '1': 0.4, '2': 0.6 }, confidence: 0.6 },
};
const jevBody = {
    model: 'jev-1.14.0',
    answers: {
        dramatic: { type: 'noul', noul: 0.16 },
        pick: { type: 'choice', ...neutral.pick },
        reply: { type: 'score', legend: { '0': 'no' }, ...neutral.reply },
    },
    usage: { input_tokens: 400, output_tokens: 70 },
};
const openAiBody = {
    model: 'gpt-6-luna',
    answers: [
        { type: 'predicate', name: 'dramatic', probability: 0.16 },
        { type: 'choice', name: 'pick', choice: 'Ivo', probabilities: [{ value: 'Ivo', probability: 0.9 }, { value: 'Mara', probability: 0.1 }], confidence: 0.8 },
        { type: 'score', name: 'reply', score: 1.6, probabilities: [{ value: 0, probability: 0 }, { value: 1, probability: 0.4 }, { value: 2, probability: 0.6 }], confidence: 0.6 },
    ],
    usage: { input_tokens: 459 },
};

function mockFetch(status: number, body: unknown) {
    const mock = jest.fn(async () => ({ ok: status < 400, status, text: async () => typeof body === 'string' ? body : JSON.stringify(body) }));
    (global as any).fetch = mock;
    return mock;
}
const sent = (mock: jest.Mock) => {
    const [url, init] = mock.mock.calls[0];
    return { url, auth: init.headers.Authorization, body: JSON.parse(init.body) };
};

describe('decide', () => {
    it.each([['jev', jevBody, 400], ['openai-decisions', openAiBody, 459]] as const)('%s: neutral answers and input-only cost', async (id, body, tokens) => {
        mockFetch(200, body);
        const result = await decide(id, keys, 'evidence', questions);
        expect(result.answers).toEqual(neutral);
        expect(result).toMatchObject({ model: body.model, inputTokens: tokens, costUSD: calculateDecisionCost(id, tokens) });
        expect(result.refused).toBeUndefined();
    });

    it('prices a million input tokens at the documented rates', () => {
        expect(calculateDecisionCost('jev', 1_000_000)).toBe(0.042);
        expect(calculateDecisionCost('openai-decisions', 1_000_000)).toBe(0.1);
    });

    it('speaks Jev wire format', async () => {
        const mock = mockFetch(200, jevBody);
        await decide('jev', keys, { chat: ['hi'] }, questions);
        expect(sent(mock)).toEqual({
            url: 'https://api.typesafe.ai/v1/systemone', auth: 'Bearer ts',
            body: { model: 'jev-latest', state: { chat: ['hi'] }, questions: { ...questions, dramatic: { ...questions.dramatic, type: 'noul' } } },
        });
    });

    it('speaks OpenAI wire format', async () => {
        const mock = mockFetch(200, openAiBody);
        await decide('openai-decisions', keys, { chat: ['hi'] }, questions);
        expect(sent(mock)).toEqual({
            url: 'https://api.openai.com/v1/decisions', auth: 'Bearer sk',
            body: { model: 'gpt-6-luna', input: '{"chat":["hi"]}', questions: [
                { type: 'predicate', name: 'dramatic', instructions: 'Is it dramatic?\nTrue means: a confrontation' },
                { type: 'choice', name: 'pick', instructions: 'Who?', choices: [{ value: 'Ivo' }, { value: 'Mara', description: 'the silent one' }] },
                { type: 'score', name: 'reply', instructions: 'Should Ivo reply?', levels: [
                    { label: '0', description: 'no' }, { label: '1', description: 'maybe' }, { label: '2', description: 'must' }] },
            ] },
        });
    });

    it('drops a declined optional question, and fails on any other', async () => {
        const declined = { ...openAiBody, answers: [openAiBody.answers[0], { type: 'refusal', name: 'pick' }, openAiBody.answers[2]] };
        mockFetch(200, declined);
        const result = await decide('openai-decisions', keys, 'e', questions, { optionalQuestions: ['pick'] });
        expect(result.refused).toEqual(['pick']);
        expect('pick' in result.answers).toBe(false);
        await expect(decide('openai-decisions', keys, 'e', questions)).rejects.toThrow('OpenAI Decisions refused: pick');
    });

    it('accepts a reply that leaves an optional question out', async () => {
        const { pick, ...rest } = jevBody.answers;
        mockFetch(200, { ...jevBody, answers: rest });
        const { answers } = await decide('jev', keys, 'e', questions, { optionalQuestions: ['pick'] });
        expect(Object.keys(answers)).toEqual(['dramatic', 'reply']);
        await expect(decide('jev', keys, 'e', questions)).rejects.toThrow('missing answers: pick');
    });

    it.each(['jev', 'openai-decisions'] as const)('%s: every failure is a DecisionError', async id => {
        const attempt = () => decide(id, keys, 'e', questions).catch(e => e);
        mockFetch(429, 'rate limited');
        expect(await attempt()).toMatchObject({ name: 'DecisionError', modelId: id, status: 429, body: 'rate limited' });
        mockFetch(200, 'not json');
        expect((await attempt()).message).toContain('non-JSON');
        mockFetch(200, {});
        expect((await attempt()).message).toContain('no answers');
        mockFetch(200, { answers: id === 'jev' ? { dramatic: { noul: 1 } } : [openAiBody.answers[0]] });
        expect((await attempt()).message).toContain('missing answers: pick, reply');
        (global as any).fetch = jest.fn(async () => { throw new TypeError('fetch failed'); });
        const network = await attempt();
        expect(network).toBeInstanceOf(DecisionError);
        expect(network.message).toMatch(/request failed after \d+ ms: fetch failed/);
        expect(network.status).toBeNull();
    });

    it('refuses to call without a key or with an unknown model', async () => {
        const mock = mockFetch(200, jevBody);
        await expect(decide('jev', {}, 'e', questions)).rejects.toThrow('Missing API key TYPESAFE_API_KEY for Jev');
        await expect(decide('nope' as any, keys, 'e', questions)).rejects.toThrow('Unknown decision model');
        expect(mock).not.toHaveBeenCalled();
    });

    it.each([[5_000, { timeoutMs: 5_000 }], [15_000, {}]])('gives up after %i ms, also when only the body stalls', async (ms, options) => {
        jest.useFakeTimers();
        try {
            const stall = (signal: AbortSignal) => new Promise<never>((_r, reject) => signal.addEventListener('abort', () => reject(new Error('aborted'))));
            for (const impl of [
                (_u: string, init: any) => stall(init.signal),
                async (_u: string, init: any) => ({ ok: true, status: 200, text: () => stall(init.signal) }),
            ]) {
                (global as any).fetch = jest.fn(impl);
                const settled = jest.fn();
                const call = decide('jev', keys, 'e', questions, options).catch(e => e);
                call.then(settled);
                await jest.advanceTimersByTimeAsync(ms - 1);
                expect(settled).not.toHaveBeenCalled();
                await jest.advanceTimersByTimeAsync(1);
                expect((await call).message).toBe(`Jev request timed out after ${ms} ms`);
            }
        } finally {
            jest.useRealTimers();
        }
    });
});
