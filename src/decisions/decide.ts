import type { ApiKeyMap } from '../types';
import { calculateDecisionCost, DECISION_MODEL_CONSTANTS, DECISION_MODELS, DecisionModelId } from './decision-catalog';
import { jevProvider } from './jev';
import { openAiDecisionsProvider } from './openai-decisions';
import { DecideOptions, DecisionError, DecisionEvidence, DecisionProvider, DecisionQuestion, DecisionResult } from './types';

const PROVIDERS: Record<DecisionModelId, DecisionProvider> = {
    [DECISION_MODEL_CONSTANTS.JEV]: jevProvider,
    [DECISION_MODEL_CONSTANTS.OPENAI_DECISIONS]: openAiDecisionsProvider,
};

/**
 * One decision call: every question is judged against the same evidence, in parallel, so ask
 * everything you may need at once. The model id picks the provider and its key. Pure: no auth,
 * no billing; the result reports its cost. Every failure is a `DecisionError`.
 */
export async function decide<Q extends Record<string, DecisionQuestion>>(
    modelId: DecisionModelId,
    apiKeys: ApiKeyMap,
    evidence: DecisionEvidence,
    questions: Q,
    options: DecideOptions = {},
): Promise<DecisionResult<Q>> {
    const config = DECISION_MODELS[modelId];
    if (!config) throw new DecisionError(`Unknown decision model: ${modelId}`, modelId, null);
    const { displayName, modelApiName, apiKeyName } = config;
    const apiKey = apiKeys[apiKeyName];
    if (!apiKey) throw new DecisionError(`Missing API key ${apiKeyName} for ${displayName}`, modelId, null);
    const provider = PROVIDERS[modelId];

    const started = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 15_000);
    let status: number;
    let ok: boolean;
    let text: string;
    try {
        const response = await fetch(provider.url, {
            method: 'POST',
            headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
            body: JSON.stringify(provider.buildBody(modelApiName, evidence, questions)),
            signal: controller.signal,
        });
        ({ status, ok } = response);
        // Inside the timer: a provider can also stall halfway through the body.
        text = await response.text();
    } catch (error: any) {
        // Elapsed time on every failure: it is the only way to tell our timeout from a network
        // error that failed fast.
        const elapsed = Date.now() - started;
        throw new DecisionError(controller.signal.aborted
            ? `${displayName} request timed out after ${elapsed} ms`
            : `${displayName} request failed after ${elapsed} ms: ${error?.message ?? error}`, modelId, null);
    } finally {
        clearTimeout(timer);
    }

    const fail = (what: string) => new DecisionError(`${displayName} ${what}`, modelId, status, text.slice(0, 500));
    if (!ok) throw fail(`returned HTTP ${status}`);
    let reply: any;
    try {
        reply = JSON.parse(text);
    } catch {
        throw fail('returned a non-JSON body');
    }
    const read = provider.readAnswers(reply);
    if (!read) throw fail('response has no answers');
    const { answers, refused } = read;
    const required = (name: string) => !options.optionalQuestions?.includes(name);
    const blocking = refused.filter(required);
    if (blocking.length > 0) throw fail(`refused: ${blocking.join(', ')}`);
    const missing = Object.keys(questions).filter(name => !(name in answers) && required(name));
    if (missing.length > 0) throw fail(`response is missing answers: ${missing.join(', ')}`);

    const inputTokens = Number(reply.usage?.input_tokens) || 0;
    return {
        model: reply.model ?? modelApiName,
        answers: answers as DecisionResult<Q>['answers'],
        inputTokens,
        costUSD: calculateDecisionCost(modelId, inputTokens),
        durationMs: Date.now() - started,
        ...(refused.length > 0 ? { refused } : {}),
    };
}
