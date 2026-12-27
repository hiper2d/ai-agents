/** The trailing identifier of a code URI such as `https://…/api-errors#image_safety`. */
export function describeBlockCode(code: string): string {
    const tail = code.split(/[#/]/).filter(Boolean).pop() ?? code;
    return tail.toLowerCase();
}

/**
 * The provider declined to draw the picture, whichever provider it was.
 *
 * Gemini's Interactions API blocks a drawing in two shapes (both seen in production,
 * 2026-10-13):
 *
 * - **HTTP 400** with `{"error": {"message": "Image generation blocked due to safety
 *   violations. Please modify your input and retry.", "code": "Unable to show the generated
 *   image. The image was filtered out because it violated Google's Generative AI Prohibited
 *   Use policy …"}}` — or "Request blocked due to prohibited content guidelines …". This is
 *   what an explicit prompt gets.
 * - **HTTP 200** with no image block, `status: "failed" | "incomplete"` and an `errors[]`
 *   entry whose `code` names the block (https://ai.google.dev/gemini-api/docs/api-errors,
 *   "Generation blocked"): `image_safety`, `image_prohibited_content`, `image_recitation`,
 *   `image_other`, plus the text-side `safety`, `prohibited_content`, `recitation`,
 *   `blocklist`, `spii`, `content_blocked`. `no_image` is a plain generation failure.
 *
 * Deliberately NOT a `ModelRefusalError` subclass: this subpath is bundled apart from the
 * main entry, so an `instanceof` against the main entry's class would never match. Hosts
 * check `isImageRefusalError(error)` (by name) instead. Not retryable on the same prompt.
 */
export class ImageRefusalError extends Error {
    /** The block code as the provider sent it (Gemini: an `errors[].code` (a URI or bare `snake_case`
     * name) on the HTTP 200 shape, or `http_400` on the error-body shape). */
    public code: string;
    /** The provider's human-readable message, when it sent one. */
    public reason?: string;
    public model: string;

    constructor(model: string, code: string, reason?: string) {
        super(`${model} declined to draw the image (${describeBlockCode(code)})${reason ? `: ${reason}` : ''}`);
        this.name = 'ImageRefusalError';
        this.model = model;
        this.code = code;
        this.reason = reason;
    }
}

/** Works across bundle copies and serialization boundaries (checks the name, not the class). */
export function isImageRefusalError(error: unknown): error is ImageRefusalError {
    return !!error && typeof error === 'object' && (error as { name?: unknown }).name === 'ImageRefusalError';
}
