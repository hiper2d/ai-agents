import type { ApiKeyMap } from '../types';
import { drawWithGemini } from './google-image';
import { IMAGE_MODELS, ImageModelId, ImageProvider } from './image-catalog';
import type { GeneratedImage } from './types';

export type ImageAspectRatio = '1:1' | '3:4' | '4:3' | '3:2' | '2:3' | '16:9' | '9:16';

export interface GenerateImageOptions {
    /** Labeled reference JPEGs (an established scene, character portraits) that
     * anchor the drawing to a known style, place or faces. */
    references?: { label: string; jpeg: Buffer }[];
    /** Default 2K. */
    imageSize?: '1K' | '2K' | '4K';
    /** Settings only Gemini has; ignored when another provider draws. */
    google?: {
        /** How much the model thinks before drawing (Nano Banana 2.1 and 3; `medium` is the API
         * default). Thought tokens bill as text output, so `minimal` is the cheap draft mode. */
        thinkingLevel?: 'minimal' | 'medium' | 'high';
    };
    /** Test seam / custom transport; defaults to the global fetch. */
    fetchImpl?: typeof fetch;
}

/** What a provider file implements. */
export type ImageProviderCall = (
    model: ImageModelId, apiKey: string, prompt: string, aspectRatio: ImageAspectRatio, opts: GenerateImageOptions,
) => Promise<GeneratedImage>;

const PROVIDERS: Record<ImageProvider, ImageProviderCall> = {
    google: drawWithGemini,
};

/**
 * One image call; the model id picks the provider and its key. Pure: no auth, no billing, and
 * the result reports its cost so the host decides whom to charge.
 *
 * Throws `ImageRefusalError` when the provider declined to draw (not retryable on the same
 * prompt), and a plain `Error` for a missing key, a transport failure or an empty reply.
 */
export async function generateImage(
    modelId: ImageModelId, apiKeys: ApiKeyMap, prompt: string, aspectRatio: ImageAspectRatio, opts: GenerateImageOptions = {},
): Promise<GeneratedImage> {
    const config = IMAGE_MODELS[modelId];
    if (!config) throw new Error(`Unknown image model: ${modelId}`);
    const apiKey = apiKeys[config.apiKeyName];
    if (!apiKey) throw new Error(`Missing API key ${config.apiKeyName} for image model ${modelId}`);
    return PROVIDERS[config.provider](modelId, apiKey, prompt, aspectRatio, opts);
}
