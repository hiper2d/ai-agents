import { defineConfig } from 'tsup';

export default defineConfig({
    entry: { index: 'src/index.ts', images: 'src/images/index.ts', decisions: 'src/decisions/index.ts' },
    format: ['cjs', 'esm'],
    dts: true,
    sourcemap: true,
    clean: true,
    target: 'es2022',
    // Every provider SDK and zod stay external: consumers install them (zod is a peer on
    // purpose — ZodSchemaConverter reads `_def`, and two zod copies would break that).
    external: ['@anthropic-ai/sdk', '@google/genai', '@mistralai/mistralai', 'openai', 'ws', 'zod', 'zod-to-json-schema'],
});
