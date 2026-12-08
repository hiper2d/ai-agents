import { OpenAI } from 'openai';
import { VOICE_MODEL_CONSTANTS } from './voice-catalog';

export interface OpenAiSttOptions {
    language?: string;
    prompt?: string;
    temperature?: number;
    /** The API detects the container format from the extension. */
    fileName?: string;
    mimeType?: string;
}

export interface OpenAiSttResult {
    text: string;
    durationSeconds: number;
}

/**
 * Core OpenAI transcription call: audio + API key in, transcript + duration out.
 * gpt-transcribe since 0.47.0 (whisper-1 shuts down 2027-02-26). It rejects
 * `verbose_json` ("Use 'json' or 'text'", probed 2026-12-08), so the duration comes
 * from `usage.seconds` (`{type: 'duration', seconds}`), which is what it bills on.
 */
export async function transcribeWithOpenAi(
    audioBuffer: ArrayBuffer,
    apiKey: string,
    options: OpenAiSttOptions = {}
): Promise<OpenAiSttResult> {
    const client = new OpenAI({ apiKey });
    const audioFile = new File([new Uint8Array(audioBuffer)], options.fileName || 'audio.webm', { type: options.mimeType || 'audio/webm' });

    const transcription: any = await client.audio.transcriptions.create({
        file: audioFile,
        model: VOICE_MODEL_CONSTANTS.OPENAI_STT,
        language: options.language || 'en',
        prompt: options.prompt,
        temperature: options.temperature || 0,
        response_format: 'json',
    });

    const durationSeconds = transcription?.usage?.type === 'duration' ? Number(transcription.usage.seconds) || 0 : 0;
    const text = typeof transcription?.text === 'string' ? transcription.text : '';
    return { text: text.trim(), durationSeconds };
}
