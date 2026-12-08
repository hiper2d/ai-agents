/**
 * Voice agents: the speech counterpart of the text agents. One agent per
 * provider, chosen through `VoiceAgentFactory` — a caller asks for a provider
 * and gets `speak()` / `transcribe()` without knowing which SDK or model is
 * behind them. Agents are pure: no auth, tier or billing logic. Each result
 * carries what the call produced and what it cost, and the host decides whom
 * to bill.
 */

export type VoiceProvider = 'openai' | 'google';

export interface SpeechRequest {
    text: string;
    /** A voice id of this provider's set (e.g. OpenAI "cedar", Gemini "Kore"). */
    voice: string;
    /** Delivery direction: a short adverb ("mysteriously") or a longer sentence. */
    voiceStyle?: string;
}

export interface SpeechUsage {
    /** Before 0.47.0 OpenAI billed speech per input character; no longer set. */
    characters?: number;
    /** Speech is billed per token: text prompt in, audio (and for OpenAI text/reasoning) out. */
    inputTokens?: number;
    outputTokens?: number;
}

export interface SpeechResult {
    /** WAV audio, 24 kHz mono 16-bit from both providers. */
    audio: ArrayBuffer;
    costUSD: number;
    usage: SpeechUsage;
    /** Gemini only: the styled request was safety-blocked, so the line was read without its style. */
    styleDropped?: boolean;
}

export interface TranscriptionRequest {
    audio: ArrayBuffer;
    /** Container of the recording, e.g. "audio/webm" (browser MediaRecorder) or "audio/wav". */
    mimeType?: string;
    /** OpenAI reads the container from the file name's extension. */
    fileName?: string;
    language?: string;
    prompt?: string;
}

export interface TranscriptionUsage {
    /** OpenAI bills transcription per minute of audio. */
    audioSeconds?: number;
    /** Gemini bills per token: audio in (~25/s), text out. */
    inputTokens?: number;
    outputTokens?: number;
}

export interface TranscriptionResult {
    text: string;
    /** Audio length; Gemini reports none, so it is derived from audio tokens. */
    durationSeconds: number;
    costUSD: number;
    usage: TranscriptionUsage;
}

export interface VoiceAgent {
    readonly provider: VoiceProvider;
    readonly ttsModel: string;
    readonly sttModel: string;
    speak(request: SpeechRequest): Promise<SpeechResult>;
    transcribe(request: TranscriptionRequest): Promise<TranscriptionResult>;
}
