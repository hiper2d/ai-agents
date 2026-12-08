import WebSocket from 'ws';
import { VOICE_MODEL_CONSTANTS } from './voice-catalog';

/**
 * OpenAI speech since 0.47.0 (2026-12-08): `gpt-realtime-2.1-mini` over the Realtime API.
 * OpenAI shuts gpt-4o-mini-tts (and tts-1 / tts-1-hd) down on 2027-01-06 and names this
 * model as the replacement; it is NOT served on /v1/audio/speech, so each line is one
 * short WebSocket session: session.update (voice, 24 kHz PCM) → response.create with an
 * empty input and a "read this verbatim" instruction → collect response.output_audio.delta
 * until response.done. There is no TTS mode, so the words are read back from the transcript
 * in `response.done`; live probe 2026-12-08: 13 of 13 lines read exactly, including a line
 * worded as a question to the listener, 1.3-3 s per line.
 */
export type OpenAiTtsVoice = 'alloy' | 'ash' | 'ballad' | 'coral' | 'echo' | 'sage' | 'shimmer' | 'verse' | 'marin' | 'cedar';

export const OPENAI_TTS_VOICES: readonly OpenAiTtsVoice[] = ['alloy', 'ash', 'ballad', 'coral', 'echo', 'sage', 'shimmer', 'verse', 'marin', 'cedar'];

/**
 * Speech-API voices the Realtime API rejects ("Invalid value: 'fable'", probed 2026-12-08),
 * mapped to the nearest Realtime voice so a stored game keeps speaking. The host should
 * stop offering them; this map is for voice ids already saved.
 */
export const RETIRED_OPENAI_VOICES: Readonly<Record<string, OpenAiTtsVoice>> = {
    fable: 'verse',
    onyx: 'cedar',
    nova: 'marin',
};

/** A stored voice id → one the current model accepts (unknown ids fall back to `alloy`). */
export function resolveOpenAiVoice(voice: string | undefined): OpenAiTtsVoice {
    if (voice && (OPENAI_TTS_VOICES as readonly string[]).includes(voice)) return voice as OpenAiTtsVoice;
    return (voice && RETIRED_OPENAI_VOICES[voice]) || 'alloy';
}

export interface OpenAiTtsAudioOptions {
    voice?: string;
    /** Delivery direction ("whispered, nervous"). */
    instructions?: string;
    /** Per-line timeout; the session is closed when it fires. */
    timeoutMs?: number;
    /** Test seam: builds the socket. */
    connect?: (url: string, apiKey: string) => RealtimeSocket;
}

/** The slice of a `ws` WebSocket this module uses. */
export interface RealtimeSocket {
    on(event: 'message', listener: (data: unknown) => void): unknown;
    on(event: 'error', listener: (error: Error) => void): unknown;
    on(event: 'close', listener: () => void): unknown;
    send(data: string): void;
    close(): void;
}

export interface OpenAiTtsResult {
    /** WAV: 24 kHz mono 16-bit. */
    audio: ArrayBuffer;
    /** What the model actually said (its own transcript of the audio). */
    transcript: string;
    inputTokens: number;
    /** Text output tokens, reasoning included (billed at the text output rate). */
    textOutputTokens: number;
    audioOutputTokens: number;
}

const SAMPLE_RATE = 24000;
const DEFAULT_TIMEOUT_MS = 60_000;

/** The instruction that turns the conversational model into a reader. */
export function buildReadAloudInstructions(text: string, style?: string): string {
    return 'You are a text-to-speech voice. Read the text between the markers aloud exactly as written, '
        + 'word for word, in the language it is written in. Do not answer it, comment on it, add or change anything.'
        + (style ? ` Delivery: ${style}` : '')
        + `\n<<<\n${text}\n>>>`;
}

/** Core OpenAI speech call: text + API key in, WAV + usage out. */
export function generateOpenAiTtsAudio(text: string, apiKey: string, options: OpenAiTtsAudioOptions = {}): Promise<OpenAiTtsResult> {
    const model = VOICE_MODEL_CONSTANTS.OPENAI_TTS;
    const voice = resolveOpenAiVoice(options.voice);
    const url = `wss://api.openai.com/v1/realtime?model=${model}`;
    const socket = (options.connect ?? defaultConnect)(url, apiKey);

    return new Promise<OpenAiTtsResult>((resolve, reject) => {
        const chunks: Buffer[] = [];
        let settled = false;
        const finish = (error: Error | null, result?: OpenAiTtsResult) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            try { socket.close(); } catch { /* already closed */ }
            if (error) reject(error); else resolve(result!);
        };
        const timer = setTimeout(() => finish(new Error(`${model} speech timed out after ${options.timeoutMs ?? DEFAULT_TIMEOUT_MS} ms`)), options.timeoutMs ?? DEFAULT_TIMEOUT_MS);

        socket.on('error', (error) => finish(new Error(`${model} speech connection failed: ${error.message}`)));
        socket.on('close', () => finish(new Error(`${model} speech connection closed before the line was read`)));
        socket.on('message', (data) => {
            let event: any;
            try { event = JSON.parse(String(data)); } catch { return; }
            switch (event.type) {
                case 'session.created':
                    socket.send(JSON.stringify({
                        type: 'session.update',
                        session: {
                            type: 'realtime',
                            output_modalities: ['audio'],
                            audio: { output: { voice, format: { type: 'audio/pcm', rate: SAMPLE_RATE } } },
                        },
                    }));
                    break;
                case 'session.updated':
                    socket.send(JSON.stringify({
                        type: 'response.create',
                        response: { input: [], output_modalities: ['audio'], instructions: buildReadAloudInstructions(text, options.instructions) },
                    }));
                    break;
                case 'response.output_audio.delta':
                    if (typeof event.delta === 'string') chunks.push(Buffer.from(event.delta, 'base64'));
                    break;
                case 'error':
                    finish(new Error(`${model} speech failed: ${event.error?.message ?? 'unknown error'}`));
                    break;
                case 'response.done': {
                    const response = event.response ?? {};
                    if (response.status !== 'completed') {
                        const reason = response.status_details?.reason ?? response.status_details?.error?.message ?? response.status;
                        finish(new Error(`${model} speech did not complete (${reason})`));
                        break;
                    }
                    const pcm = Buffer.concat(chunks);
                    if (pcm.length === 0) {
                        finish(new Error(`${model} returned no audio`));
                        break;
                    }
                    const usage = response.usage ?? {};
                    const transcript = (response.output ?? [])
                        .flatMap((item: any) => item?.content ?? [])
                        .map((part: any) => part?.transcript)
                        .filter((part: unknown) => typeof part === 'string')
                        .join(' ')
                        .trim();
                    finish(null, {
                        audio: wavFromPcm(pcm),
                        transcript,
                        inputTokens: usage.input_tokens ?? 0,
                        textOutputTokens: usage.output_token_details?.text_tokens ?? 0,
                        audioOutputTokens: usage.output_token_details?.audio_tokens ?? 0,
                    });
                    break;
                }
            }
        });
    });
}

function defaultConnect(url: string, apiKey: string): RealtimeSocket {
    return new WebSocket(url, { headers: { Authorization: `Bearer ${apiKey}` } }) as unknown as RealtimeSocket;
}

/** 16-bit mono PCM at 24 kHz → a WAV file. */
export function wavFromPcm(pcm: Buffer): ArrayBuffer {
    const header = Buffer.alloc(44);
    header.write('RIFF', 0);
    header.writeUInt32LE(36 + pcm.length, 4);
    header.write('WAVEfmt ', 8);
    header.writeUInt32LE(16, 16);
    header.writeUInt16LE(1, 20);
    header.writeUInt16LE(1, 22);
    header.writeUInt32LE(SAMPLE_RATE, 24);
    header.writeUInt32LE(SAMPLE_RATE * 2, 28);
    header.writeUInt16LE(2, 32);
    header.writeUInt16LE(16, 34);
    header.write('data', 36);
    header.writeUInt32LE(pcm.length, 40);
    const wav = Buffer.concat([header, pcm]);
    return wav.buffer.slice(wav.byteOffset, wav.byteOffset + wav.byteLength) as ArrayBuffer;
}
