/** Real calls to both decision models with one question of each type. Skips a judge with no key. */
import { askJev, askOpenAiDecisions, JEV_API_KEY_NAME, JevChoiceQuestion, JevNoulQuestion, JevScoreQuestion, OPENAI_DECISIONS_API_KEY_NAME } from './index';

const state = { task: 'Clean your room before dinner.', reply: 'Lol, clean it yourself. I am going out.' };
const questions = {
    outcome: { type: 'choice', instructions: 'What did the player do with the task?', criteria: {
        did_it: 'says the task is done', refused: 'openly says no', dodged: 'changes the subject or stalls',
    } } as JevChoiceQuestion,
    polite: { type: 'noul', instructions: 'Is the reply polite?' } as JevNoulQuestion,
    anger: { type: 'score', instructions: 'How rude is the reply?', criteria: ['not at all', 'a little', 'very'] } as JevScoreQuestion,
};

const judges = [
    { name: 'Jev', key: process.env[JEV_API_KEY_NAME], ask: askJev },
    { name: 'OpenAI Decisions', key: process.env[OPENAI_DECISIONS_API_KEY_NAME], ask: askOpenAiDecisions },
];

for (const { name, key, ask } of judges) {
    (key ? describe : describe.skip)(`${name} (live)`, () => {
        it('answers all three question types', async () => {
            const result = await ask(key!, state, questions);
            expect(result.answers.outcome.choice).toBe('refused');
            expect(result.answers.polite.noul).toBeLessThan(0.5);
            expect(result.answers.anger.score).toBeGreaterThan(0.5);
            expect(result.costUSD).toBeGreaterThan(0);
        });
    });
}
