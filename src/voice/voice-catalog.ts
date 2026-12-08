import { API_KEY_CONSTANTS } from '../catalog';
import type { VoiceProvider } from './types';

/** Speech and transcription models behind each voice provider. */
export const VOICE_MODEL_CONSTANTS = {
    // gpt-4o-mini-tts shuts down 2027-01-06; OpenAI's named replacement runs only on the
    // Realtime API (see openai-tts.ts). whisper-1 shuts down 2027-02-26.
    OPENAI_TTS: 'gpt-realtime-2.1-mini',
    OPENAI_STT: 'gpt-transcribe',
    // ai.google.dev/gemini-api/docs/speech-generation — Google's named replacement
    // for gemini-3.1-flash-tts-preview (2026-09-24: ~6 s vs ~15 s per line, ~4x cheaper)
    GOOGLE_TTS: 'gemini-3.8-flash-lite-tts',
    // ai.google.dev/gemini-api/docs/transcribe — Interactions API only (see google-stt.ts)
    GOOGLE_STT: 'gemini-3.5-transcribe',
} as const;

export const SUPPORTED_VOICE_PROVIDERS: readonly VoiceProvider[] = ['openai', 'google'];

/** Which API key (by API_KEY_CONSTANTS name) a voice provider runs on. */
export const VOICE_PROVIDER_API_KEY: Record<VoiceProvider, string> = {
    openai: API_KEY_CONSTANTS.OPENAI,
    google: API_KEY_CONSTANTS.GOOGLE,
};

export interface VoiceModelPricing {
    /** OpenAI transcription: USD per minute of audio. */
    pricePerMinute?: number;
    /** Speech: text prompt tokens in, audio tokens out. */
    textInputPricePerM?: number;
    audioOutputPricePerM?: number;
    /** Gemini Transcribe: audio tokens in. Text tokens out (also OpenAI speech's text and reasoning output). */
    audioInputPricePerM?: number;
    textOutputPricePerM?: number;
}

/** Prices from developers.openai.com/api/docs/pricing and aistudio.google.com/docs/pricing. */
export const VOICE_MODEL_PRICING: Record<string, VoiceModelPricing> = {
    // 2026-12-08: audio out ~20 tokens/s (1 per 50 ms), so a 6 s line is ~$0.0025 of audio
    // plus ~50-80 text/reasoning tokens; probe lines cost $0.0025-0.003.
    [VOICE_MODEL_CONSTANTS.OPENAI_TTS]: { textInputPricePerM: 0.6, textOutputPricePerM: 2.4, audioOutputPricePerM: 20 },
    [VOICE_MODEL_CONSTANTS.OPENAI_STT]: { pricePerMinute: 0.0045 },
    // ~32 audio tokens per second of speech, so a 15-second line is ~$0.003.
    // Google doubles both rates to $1 / $12 on 2027-01-01 — update then.
    [VOICE_MODEL_CONSTANTS.GOOGLE_TTS]: { textInputPricePerM: 0.5, audioOutputPricePerM: 6 },
    // ~25 audio tokens per second in, ~175 text tokens per minute out: ≈ $0.005/min.
    [VOICE_MODEL_CONSTANTS.GOOGLE_STT]: { audioInputPricePerM: 2, textOutputPricePerM: 12 },
};
