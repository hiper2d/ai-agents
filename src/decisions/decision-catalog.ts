import { API_KEY_CONSTANTS } from '../api-keys';

/** Decision model ids: what a host stores and passes to `decide`. */
export const DECISION_MODEL_CONSTANTS = {
    JEV: 'jev',
    OPENAI_DECISIONS: 'openai-decisions',
} as const;

export type DecisionModelId = typeof DECISION_MODEL_CONSTANTS[keyof typeof DECISION_MODEL_CONSTANTS];

export interface DecisionModelConfig {
    displayName: string;
    /** The provider's name for the model. */
    modelApiName: string;
    /** Name of the key in the `ApiKeyMap`. */
    apiKeyName: string;
    /** USD per 1M input tokens. Neither provider bills output. */
    inputPricePerM: number;
}

export const DECISION_MODELS: Record<DecisionModelId, DecisionModelConfig> = {
    [DECISION_MODEL_CONSTANTS.JEV]: {
        displayName: 'Jev', modelApiName: 'jev-latest', apiKeyName: 'TYPESAFE_API_KEY', inputPricePerM: 0.042,
    },
    // gpt-6-luna is the only model the endpoint accepts during the beta.
    [DECISION_MODEL_CONSTANTS.OPENAI_DECISIONS]: {
        displayName: 'OpenAI Decisions', modelApiName: 'gpt-6-luna', apiKeyName: API_KEY_CONSTANTS.OPENAI, inputPricePerM: 0.10,
    },
};

export function calculateDecisionCost(modelId: DecisionModelId, inputTokens: number): number {
    return parseFloat(((inputTokens / 1_000_000) * DECISION_MODELS[modelId].inputPricePerM).toFixed(8));
}
