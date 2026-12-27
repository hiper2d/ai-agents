/**
 * The provider-neutral surface of the decision models: questions in, answers out. Every
 * provider file translates to and from these shapes; nothing here names a provider's wording.
 */

/** What the judge reads: plain text, or JSON whose field names the questions can refer to. */
export type DecisionEvidence = string | Record<string, unknown> | unknown[];

/** Pick exactly one option. */
export interface ChoiceQuestion {
    type: 'choice';
    instructions: DecisionEvidence;
    /** option name → what it means (or null when the name speaks for itself). */
    criteria: Record<string, string | Record<string, unknown> | null>;
}

/** Is it true? Answered as a probability. */
export interface YesNoQuestion {
    type: 'yesNo';
    instructions: DecisionEvidence;
    criteria?: { true?: string; false?: string };
}

/** Where on a scale? */
export interface ScoreQuestion {
    type: 'score';
    instructions: DecisionEvidence;
    /** Ordered level descriptions, lowest first; at least two. */
    criteria: string[];
}

export type DecisionQuestion = ChoiceQuestion | YesNoQuestion | ScoreQuestion;

export interface ChoiceAnswer {
    choice: string;
    /** By option name. */
    probabilities: Record<string, number>;
    confidence: number;
}

export interface YesNoAnswer {
    /** Probability of yes, 0 to 1. */
    probability: number;
}

export interface ScoreAnswer {
    /** Weighted level: 0 (the first level) to the number of levels minus one. */
    score: number;
    /** By level index, as a string: "0", "1", … */
    probabilities: Record<string, number>;
    confidence: number;
}

export type DecisionAnswerFor<Q extends DecisionQuestion> =
    Q extends ChoiceQuestion ? ChoiceAnswer :
    Q extends YesNoQuestion ? YesNoAnswer :
    ScoreAnswer;

export interface DecisionResult<Q extends Record<string, DecisionQuestion>> {
    /** The provider's own name for the model that answered. */
    model: string;
    answers: { [K in keyof Q]: DecisionAnswerFor<Q[K]> };
    inputTokens: number;
    costUSD: number;
    durationMs: number;
    /** Optional questions the model declined; their keys are absent from `answers`. */
    refused?: string[];
}

export interface DecideOptions {
    /** Abandon the call after this long (default 15 s; a healthy call takes well under one). */
    timeoutMs?: number;
    /** Questions the model may decline or leave out without failing the whole call. */
    optionalQuestions?: readonly string[];
}

/**
 * Any failure of a decision call: a missing key, a timeout or network error (`status` null),
 * an HTTP error, a declined question, an unreadable reply. Never retried by the library.
 */
export class DecisionError extends Error {
    constructor(message: string, public readonly modelId: string, public readonly status: number | null, public readonly body?: string) {
        super(message);
        this.name = 'DecisionError';
    }
}

/** What a provider file implements. */
export interface DecisionProvider {
    url: string;
    buildBody(model: string, evidence: DecisionEvidence, questions: Record<string, DecisionQuestion>): unknown;
    /** Neutral answers by question name, plus the names it declined; null when the reply has none. */
    readAnswers(reply: any): { answers: Record<string, ChoiceAnswer | YesNoAnswer | ScoreAnswer>; refused: string[] } | null;
}
