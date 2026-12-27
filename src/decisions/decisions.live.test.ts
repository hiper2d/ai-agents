/** Real calls: the same questions to every decision model. Skips a model with no key. */
import { ChoiceQuestion, decide, DECISION_MODELS, DecisionModelId, ScoreQuestion, YesNoQuestion } from './index';

const evidence = { task: 'Clean your room before dinner.', reply: 'Lol, clean it yourself. I am going out.' };
const questions = {
    outcome: { type: 'choice', instructions: 'What did the player do with the task?', criteria: {
        did_it: 'says the task is done', refused: 'openly says no', dodged: 'changes the subject or stalls',
    } } as ChoiceQuestion,
    polite: { type: 'yesNo', instructions: 'Is the reply polite?' } as YesNoQuestion,
    rude: { type: 'score', instructions: 'How rude is the reply?', criteria: ['not at all', 'a little', 'very'] } as ScoreQuestion,
};

for (const [id, { apiKeyName }] of Object.entries(DECISION_MODELS)) {
    const key = process.env[apiKeyName];
    (key ? describe : describe.skip)(`${id} (live)`, () => {
        it('answers all three question types', async () => {
            const { answers, costUSD } = await decide(id as DecisionModelId, { [apiKeyName]: key! }, evidence, questions);
            expect(answers.outcome.choice).toBe('refused');
            expect(answers.polite.probability).toBeLessThan(0.5);
            expect(answers.rude.score).toBeGreaterThan(0.5);
            expect(costUSD).toBeGreaterThan(0);
        });
    });
}
