import { ApiKeyMap } from '../types';
import { AbstractAgent } from "./abstract-agent";
import { Gpt5Agent } from "./gpt-5-agent";
import { LLM_CONSTANTS, SupportedAiModels } from "../catalog";
import { ClaudeAgent } from "./anthropic-agent";
import { GoogleAgent } from "./google-agent";
import { MistralAgent } from "./mistral-agent";
import { DeepSeekV2Agent } from "./deepseek-v2-agent";
import { GrokAgent } from "./grok-agent";
import { KimiAgent } from "./kimi-agent";
import { GlmAgent } from "./glm-agent";
import { FuguAgent } from "./fugu-agent";
import { QwenAgent } from "./qwen-agent";
import { MiniMaxAgent } from "./minimax-agent";
import { MetaAgent } from "./meta-agent";

export class AgentFactory {

    static createAgent(
        name: string,
        instruction: string,
        llmType: string,
        apiKeys: ApiKeyMap,
        enableThinking: boolean = false
    ): AbstractAgent {
        const modelName = this.validateLlmTypeAndGet(llmType)
        const model = SupportedAiModels[modelName]
        const apiKeyName = model.apiKeyName
        const key = apiKeys[apiKeyName]

        // Determine if thinking should be enabled based on model configuration
        const shouldEnableThinking = model.hasThinking;

        switch (modelName) {
            // Claude models — thinking-only since 2026-08-05
            case LLM_CONSTANTS.CLAUDE_FABLE:
            case LLM_CONSTANTS.CLAUDE_OPUS:
            case LLM_CONSTANTS.CLAUDE_SONNET:
            case LLM_CONSTANTS.CLAUDE_HAIKU:
                return new ClaudeAgent(name, instruction, model.modelApiName, key, shouldEnableThinking);

            // Always-on reasoning models
            case LLM_CONSTANTS.GPT_ASTRA:
            case LLM_CONSTANTS.GPT_SOL:
            case LLM_CONSTANTS.GPT:
            case LLM_CONSTANTS.GPT_MINI:
                return new Gpt5Agent(name, instruction, model.modelApiName, key, model.temperature!, shouldEnableThinking);
            case LLM_CONSTANTS.GEMINI_NEON:
            case LLM_CONSTANTS.GEMINI_FLASH:
            case LLM_CONSTANTS.GEMINI_LITE:
                return new GoogleAgent(name, instruction, model.modelApiName, key, shouldEnableThinking);
            case LLM_CONSTANTS.GROK:
                return new GrokAgent(name, instruction, model.modelApiName, key, model.temperature!, shouldEnableThinking);

            // DeepSeek V4 models — thinking-only since 2026-08-05
            case LLM_CONSTANTS.DEEPSEEK_FLASH:
            case LLM_CONSTANTS.DEEPSEEK_PRO:
                return new DeepSeekV2Agent(name, instruction, model.modelApiName, key, model.temperature ?? 0, shouldEnableThinking);

            // Mistral models
            case LLM_CONSTANTS.MISTRAL_FLASH:
            case LLM_CONSTANTS.MISTRAL_NANO:
                return new MistralAgent(name, instruction, model.modelApiName, key, shouldEnableThinking);
            case LLM_CONSTANTS.KIMI:
            case LLM_CONSTANTS.KIMI_HIGHSPEED:
            case LLM_CONSTANTS.KIMI_FLASH:
                // Kimi K3 rejected any temperature but 1; the agent never sends the field.
                return new KimiAgent(name, instruction, model.modelApiName, key, 0, shouldEnableThinking);

            // Z.AI models — thinking-only since 2026-08-05
            case LLM_CONSTANTS.GLM:
            case LLM_CONSTANTS.GLM_FLASH:
                return new GlmAgent(name, instruction, model.modelApiName, key, model.temperature!, shouldEnableThinking);

            // Sakana Fugu models — always-on reasoning, no temperature (ignored by the model)
            case LLM_CONSTANTS.FUGU_MAX:
                return new FuguAgent(name, instruction, model.modelApiName, key, shouldEnableThinking);

            // Qwen models — thinking-only (enable_thinking always sent)
            case LLM_CONSTANTS.QWEN_MAX:
            case LLM_CONSTANTS.QWEN_FLASH:
                return new QwenAgent(name, instruction, model.modelApiName, key, model.temperature!, shouldEnableThinking);

            // MiniMax M3.1 Flash and M4 — always-on adaptive thinking, effort from the catalog
            case LLM_CONSTANTS.MINIMAX:
            case LLM_CONSTANTS.MINIMAX_FLAGSHIP:
                return new MiniMaxAgent(name, instruction, model.modelApiName, key, model.temperature!, shouldEnableThinking);

            // Meta Muse Spark — Responses API with encrypted reasoning replay, effort from the catalog
            case LLM_CONSTANTS.MUSE_SPARK:
            case LLM_CONSTANTS.MUSE_WONDER:
                return new MetaAgent(name, instruction, model.modelApiName, key, model.temperature!, shouldEnableThinking);
            default:
                throw new Error(`Unknown Key: ${modelName}`);
        }
    }

    private static validateLlmTypeAndGet(llmType: string): string {
        // Deprecated-id migration and RANDOM resolution are consumer concerns — resolve
        // both before calling the library factory. Ids here must be live catalog ids.
        const llmValues = Object.values(LLM_CONSTANTS) as string[];
        if (!llmValues.includes(llmType)) {
            throw new Error(`Invalid llmType: ${llmType}`);
        }
        return llmType;
    }
}
