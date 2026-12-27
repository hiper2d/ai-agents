/**
 * typesafe.ai's "System One" model, Jev. Docs: https://docs.typesafe.ai/llms.txt
 * Its word for a yes/no question is `noul`; the other two types carry our names already.
 */
import type { DecisionProvider } from './types';

export const jevProvider: DecisionProvider = {
    url: 'https://api.typesafe.ai/v1/systemone',

    buildBody: (model, evidence, questions) => ({
        state: evidence,
        model,
        questions: Object.fromEntries(Object.entries(questions).map(([name, question]) =>
            [name, question.type === 'yesNo' ? { ...question, type: 'noul' } : question])),
    }),

    readAnswers(reply) {
        if (!reply?.answers || typeof reply.answers !== 'object') return null;
        const answers = Object.fromEntries(Object.entries<any>(reply.answers).map(([name, answer]) => {
            if (answer?.noul !== undefined) return [name, { probability: Number(answer.noul) || 0 }];
            const shared = { probabilities: answer?.probabilities ?? {}, confidence: Number(answer?.confidence) || 0 };
            return [name, answer?.choice !== undefined
                ? { choice: String(answer.choice), ...shared }
                : { score: Number(answer?.score) || 0, ...shared }];
        }));
        return { answers, refused: [] };
    },
};
