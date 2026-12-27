/** Names of the keys in an `ApiKeyMap`. Apart from the catalog so small entries can use them. */
export const API_KEY_CONSTANTS = {
    OPENAI: 'OPENAI_API_KEY',
    ANTHROPIC: 'ANTHROPIC_API_KEY',
    GOOGLE: 'GOOGLE_API_KEY',
    MISTRAL: 'MISTRAL_API_KEY',
    DEEPSEEK: 'DEEPSEEK_API_KEY',
    GROK: 'GROK_API_KEY',
    MOONSHOT: 'MOONSHOT_API_KEY',
    Z_AI: 'Z_AI_API_KEY',
    FUGU: 'FUGU_API_KEY',
    QWEN: 'QWEN_API_KEY',
    MINIMAX: 'MINIMAX_API_KEY',
    META: 'META_API_KEY'
} as const;
