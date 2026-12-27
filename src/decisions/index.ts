/**
 * `@hiper2d/ai-agents/decisions` — decision models: judges that answer fixed questions.
 *
 * They read evidence plus named questions (pick one, yes/no, a level on a scale) and return
 * calibrated probabilities for all of them in one sub-second call, billed on input tokens only.
 * They cannot write text or count. Two providers, one question and answer shape (Jev's), so a
 * host can swap them or use one as the other's backup. Kept off the main entry because it
 * needs no provider SDK.
 */
export * from './jev';
export * from './openai-decisions';
