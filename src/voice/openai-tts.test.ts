import { buildReadAloudInstructions, generateOpenAiTtsAudio, RealtimeSocket, resolveOpenAiVoice } from './openai-tts';

type Handler = (...args: any[]) => void;

/** A socket that answers like the Realtime API: session.created on open, then scripted replies. */
function fakeSocket(reply: (sent: any, emit: (event: any) => void) => void) {
    const handlers: Record<string, Handler[]> = {};
    const sent: any[] = [];
    let closed = false;
    const emit = (event: any) => (handlers.message || []).forEach(h => h(Buffer.from(JSON.stringify(event))));
    const socket: RealtimeSocket = {
        on: (event: string, listener: Handler) => { (handlers[event] ||= []).push(listener); return socket; },
        send: (data: string) => { const msg = JSON.parse(data); sent.push(msg); reply(msg, emit); },
        close: () => { closed = true; },
    } as RealtimeSocket;
    setTimeout(() => emit({ type: 'session.created' }), 0);
    return { socket, sent, isClosed: () => closed, fail: (e: Error) => (handlers.error || []).forEach(h => h(e)) };
}

const pcm = Buffer.from([1, 0, 2, 0, 3, 0, 4, 0]);

function happyReply(sent: any, emit: (e: any) => void) {
    if (sent.type === 'session.update') emit({ type: 'session.updated' });
    if (sent.type === 'response.create') {
        emit({ type: 'response.output_audio.delta', delta: pcm.subarray(0, 4).toString('base64') });
        emit({ type: 'response.output_audio.delta', delta: pcm.subarray(4).toString('base64') });
        emit({ type: 'response.done', response: {
            status: 'completed',
            output: [{ content: [{ type: 'output_audio', transcript: 'Hello there.' }] }],
            usage: { input_tokens: 64, output_tokens: 176, output_token_details: { text_tokens: 49, audio_tokens: 127 } },
        } });
    }
}

describe('generateOpenAiTtsAudio (Realtime API)', () => {
    it('sets the voice and 24 kHz PCM, asks for a verbatim read, and returns a WAV with usage', async () => {
        const fake = fakeSocket(happyReply);
        let url = '';
        const result = await generateOpenAiTtsAudio('Hello there.', 'key', {
            voice: 'cedar', instructions: 'gravely',
            connect: (u) => { url = u; return fake.socket; },
        });

        expect(url).toBe('wss://api.openai.com/v1/realtime?model=gpt-realtime-2.1-mini');
        const update = fake.sent[0];
        expect(update.session.audio.output).toEqual({ voice: 'cedar', format: { type: 'audio/pcm', rate: 24000 } });
        expect(update.session.output_modalities).toEqual(['audio']);
        const create = fake.sent[1];
        expect(create.response.input).toEqual([]);
        expect(create.response.instructions).toBe(buildReadAloudInstructions('Hello there.', 'gravely'));
        expect(create.response.instructions).toContain('<<<\nHello there.\n>>>');
        expect(create.response.instructions).toContain('Delivery: gravely');

        expect(result.transcript).toBe('Hello there.');
        expect(result).toMatchObject({ inputTokens: 64, textOutputTokens: 49, audioOutputTokens: 127 });
        expect(result.audio.byteLength).toBe(44 + pcm.length);
        expect(Buffer.from(result.audio.slice(0, 4)).toString('ascii')).toBe('RIFF');
        expect(Buffer.from(result.audio.slice(44))).toEqual(pcm);
        expect(fake.isClosed()).toBe(true);
    });

    it('maps a retired Speech-API voice to its Realtime stand-in', async () => {
        const fake = fakeSocket(happyReply);
        await generateOpenAiTtsAudio('Hi.', 'key', { voice: 'onyx', connect: () => fake.socket });
        expect(fake.sent[0].session.audio.output.voice).toBe('cedar');
        expect(resolveOpenAiVoice('fable')).toBe('verse');
        expect(resolveOpenAiVoice('nova')).toBe('marin');
        expect(resolveOpenAiVoice('marin')).toBe('marin');
        expect(resolveOpenAiVoice('nobody')).toBe('alloy');
        expect(resolveOpenAiVoice(undefined)).toBe('alloy');
    });

    it('rejects on an error event and closes the socket', async () => {
        const fake = fakeSocket((sent, emit) => {
            if (sent.type === 'session.update') emit({ type: 'error', error: { message: "Invalid value: 'fable'." } });
        });
        await expect(generateOpenAiTtsAudio('Hi.', 'key', { connect: () => fake.socket })).rejects.toThrow("gpt-realtime-2.1-mini speech failed: Invalid value: 'fable'.");
        expect(fake.isClosed()).toBe(true);
    });

    it('rejects a response that did not complete, or completed without audio', async () => {
        const incomplete = fakeSocket((sent, emit) => {
            if (sent.type === 'session.update') emit({ type: 'session.updated' });
            if (sent.type === 'response.create') emit({ type: 'response.done', response: { status: 'incomplete', status_details: { reason: 'content_filter' } } });
        });
        await expect(generateOpenAiTtsAudio('Hi.', 'key', { connect: () => incomplete.socket })).rejects.toThrow('did not complete (content_filter)');

        const silent = fakeSocket((sent, emit) => {
            if (sent.type === 'session.update') emit({ type: 'session.updated' });
            if (sent.type === 'response.create') emit({ type: 'response.done', response: { status: 'completed', output: [], usage: {} } });
        });
        await expect(generateOpenAiTtsAudio('Hi.', 'key', { connect: () => silent.socket })).rejects.toThrow('returned no audio');
    });

    it('rejects on a transport error and on a timeout', async () => {
        const broken = fakeSocket(() => {});
        const pending = generateOpenAiTtsAudio('Hi.', 'key', { connect: () => broken.socket });
        broken.fail(new Error('ECONNRESET'));
        await expect(pending).rejects.toThrow('connection failed: ECONNRESET');

        const stuck = fakeSocket(() => {});
        await expect(generateOpenAiTtsAudio('Hi.', 'key', { timeoutMs: 20, connect: () => stuck.socket })).rejects.toThrow('timed out after 20 ms');
        expect(stuck.isClosed()).toBe(true);
    });
});
