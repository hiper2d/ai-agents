import { calculateImageCost } from './image-catalog';
import { describeBlockCode, ImageRefusalError } from './image-refusal';
import type { ImageProviderCall } from './generate-image';

const BLOCK_CODE_MARKERS = ['safety', 'prohibited', 'recitation', 'blocklist', 'spii', 'content_blocked', 'image_other'];

/** Wording Gemini uses in a 400 body or a text block when it filtered the drawing. */
const BLOCK_TEXT = /blocked|safety violation|prohibited|filtered out|prohibited use policy/i;

function isBlockCode(code: string): boolean {
    const tail = describeBlockCode(code);
    return BLOCK_CODE_MARKERS.some(marker => tail.includes(marker));
}

/** Gemini's messages end in a markdown link to the policy; keep the sentence, drop the link. */
function trimReason(text: string): string {
    return text.replace(/\s*\[[^\]]*\]\([^)]*\)[^.]*\.?/g, '').trim().slice(0, 300);
}

/**
 * One image call on Gemini's Interactions API. The usage block
 * reports image tokens by modality, the text the model wrote inside `total_output_tokens`,
 * and thinking apart as `total_thought_tokens` (shape verified live 2026-10-20).
 *
 * Throws `ImageRefusalError` when Gemini blocked the drawing (see the class), and a
 * plain `Error` naming the HTTP status, or the interaction status and error code, for
 * anything else.
 */
export const drawWithGemini: ImageProviderCall = async (model, apiKey, prompt, aspectRatio, opts) => {
    const thinkingLevel = opts.google?.thinkingLevel;
    const input: any[] = [{ type: 'text', text: prompt }];
    for (const ref of opts.references ?? []) {
        input.push({ type: 'text', text: ref.label });
        input.push({ type: 'image', mime_type: 'image/jpeg', data: ref.jpeg.toString('base64') });
    }
    const doFetch = opts.fetchImpl ?? fetch;
    const res = await doFetch('https://generativelanguage.googleapis.com/v1beta/interactions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
        body: JSON.stringify({
            model,
            input,
            response_format: { type: 'image', mime_type: 'image/jpeg', aspect_ratio: aspectRatio, image_size: opts.imageSize ?? '2K' },
            ...(thinkingLevel ? { generation_config: { thinking_level: thinkingLevel } } : {}),
        }),
    });
    if (!res.ok) {
        throw httpError(model, res.status, await res.text());
    }
    const json: any = await res.json();
    const b64 = (json.steps || [])
        .flatMap((s: any) => s.content || [])
        .find((c: any) => c.type === 'image' && c.data)?.data;
    if (!b64) throw imagelessReplyError(model, json);

    const usage = json.usage || {};
    const imageTokens = (usage.output_tokens_by_modality || [])
        .filter((m: any) => m.modality === 'image')
        .reduce((sum: number, m: any) => sum + (m.tokens || 0), 0);
    const inputTokens = usage.total_input_tokens || 0;
    const textTokens = Math.max(0, (usage.total_output_tokens || 0) - imageTokens) + (usage.total_thought_tokens || 0);

    return { buffer: Buffer.from(b64, 'base64'), costUSD: calculateImageCost(model, imageTokens, inputTokens, textTokens) };
};

/** Classifies a non-2xx reply: a 400 whose body says the drawing was filtered is a refusal. */
function httpError(model: string, status: number, body: string): Error {
    if (status === 400) {
        let error: { message?: unknown; code?: unknown } | undefined;
        try { error = JSON.parse(body)?.error; } catch { /* not JSON */ }
        const message = typeof error?.message === 'string' ? error.message : '';
        const code = typeof error?.code === 'string' ? error.code : '';
        if (BLOCK_TEXT.test(message) || BLOCK_TEXT.test(code)) {
            return new ImageRefusalError(model, 'http_400', trimReason(message || code));
        }
    }
    return new Error(`Image request failed: HTTP ${status} ${body.slice(0, 600)}`);
}

/** Classifies an HTTP 200 reply that carried no image block. */
function imagelessReplyError(model: string, json: any): Error {
    const errors: { code?: unknown; message?: unknown }[] = Array.isArray(json?.errors) ? json.errors : [];
    const codes = errors.map(e => String(e?.code ?? '')).filter(Boolean);
    const messages = errors.map(e => (typeof e?.message === 'string' ? e.message.trim() : '')).filter(Boolean);
    const block = codes.find(isBlockCode);
    if (block) {
        return new ImageRefusalError(model, block, messages[0] ? trimReason(messages[0]) : undefined);
    }
    // A reply with no errors[] sometimes explains itself in a text block instead.
    const text: string = (json?.steps || [])
        .flatMap((s: any) => s.content || [])
        .filter((c: any) => c.type === 'text' && typeof c.text === 'string')
        .map((c: any) => c.text.trim())
        .join(' ')
        .slice(0, 300);
    if (!codes.length && BLOCK_TEXT.test(text)) {
        return new ImageRefusalError(model, 'text_block', trimReason(text));
    }
    const status = typeof json?.status === 'string' ? json.status : 'unknown';
    const detail = [
        codes.length ? `code ${codes.map(describeBlockCode).join(', ')}` : '',
        messages[0]?.slice(0, 300) ?? '',
        text ? `text "${text}"` : '',
    ].filter(Boolean).join('; ');
    return new Error(`Image response contained no image data (status ${status}${detail ? `; ${detail}` : ''})`);
}
