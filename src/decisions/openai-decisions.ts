/**
 * OpenAI's Decisions API (POST /v1/decisions, public beta since 2026-10-06). Its word for a
 * yes/no question is `predicate`. Docs: https://developers.openai.com/api/docs/guides/decisions
 * Plain fetch: the pinned openai SDK (5.x) predates `client.decisions`.
 */
import type { DecisionEvidence, DecisionProvider, DecisionQuestion } from './types';

const asText = (value: DecisionEvidence): string => typeof value === 'string' ? value : JSON.stringify(value);

function toWire(name: string, question: DecisionQuestion): Record<string, unknown> {
    const instructions = asText(question.instructions);
    if (question.type === 'yesNo') {
        const { true: whenTrue, false: whenFalse } = question.criteria ?? {};
        const lines = [instructions, whenTrue && `True means: ${whenTrue}`, whenFalse && `False means: ${whenFalse}`];
        return { type: 'predicate', name, instructions: lines.filter(Boolean).join('\n') };
    }
    if (question.type === 'choice') {
        return {
            type: 'choice', name, instructions,
            choices: Object.entries(question.criteria).map(([value, description]) =>
                description == null ? { value } : { value, description: asText(description) }),
        };
    }
    // The API wants a label per level, so the index is the label and our text its description.
    return {
        type: 'score', name, instructions,
        levels: question.criteria.map((description, index) => ({ label: String(index), description })),
    };
}

function fromWire(answer: any) {
    if (answer.type === 'predicate') return { probability: Number(answer.probability) || 0 };
    const shared = {
        probabilities: Object.fromEntries((answer.probabilities ?? []).map((p: any) => [String(p.value), Number(p.probability) || 0])),
        confidence: Number(answer.confidence) || 0,
    };
    return answer.type === 'choice'
        ? { choice: String(answer.choice), ...shared }
        : { score: Number(answer.score) || 0, ...shared };
}

export const openAiDecisionsProvider: DecisionProvider = {
    url: 'https://api.openai.com/v1/decisions',

    buildBody: (model, evidence, questions) => ({
        model,
        input: asText(evidence),
        questions: Object.entries(questions).map(([name, question]) => toWire(name, question)),
    }),

    // It declines a question when no option fits (seen in production 2026-10-10/11).
    readAnswers(reply) {
        if (!Array.isArray(reply?.answers)) return null;
        const declined = (a: any) => a?.type === 'refusal';
        return {
            answers: Object.fromEntries(reply.answers.filter((a: any) => !declined(a)).map((a: any) => [a.name, fromWire(a)])),
            refused: reply.answers.filter(declined).map((a: any) => String(a.name)),
        };
    },
};
