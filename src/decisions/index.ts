/**
 * `@hiper2d/ai-agents/decisions` — decision models: judges that answer fixed questions.
 *
 * `decide(modelId, apiKeys, evidence, questions)` returns calibrated probabilities for every
 * question in one sub-second call, billed on input tokens only. The models cannot write text or
 * count. Questions, answers and errors are the same for every provider, so a host swaps models,
 * or uses one as another's backup, by changing the id. The models are not calibrated alike:
 * thresholds belong to the host, per model.
 */
export { decide } from './decide';
export * from './decision-catalog';
export { DecisionError } from './types';
export type {
    DecisionEvidence, ChoiceQuestion, YesNoQuestion, ScoreQuestion, DecisionQuestion,
    ChoiceAnswer, YesNoAnswer, ScoreAnswer, DecisionAnswerFor, DecisionResult, DecideOptions,
} from './types';
