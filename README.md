# @hiper2d/ai-agents

Multi-provider AI agent layer for TypeScript apps: one `AbstractAgent` interface over 12 LLM
providers, schema-validated JSON asks (zod), reasoning/thinking extraction, a model catalog
with per-model tuning defaults, and token cost accounting (cache tiers, extended context,
peak-valley pricing).

Extracted from the [AI Werewolf](https://aiwerewolf.net) game so its model layer can be
shared across apps. Voice agents (speech and transcription) are on the main entry; image
generation and decision models are the subpaths `/images` and `/decisions`.

Migrating a project that has its own agent implementations? Hand [`MIGRATION.md`](./MIGRATION.md)
to your AI coding assistant — it is written for that job.

## Install

```bash
npm i @hiper2d/ai-agents zod
```

`zod` is a peer dependency on purpose: the schema converter reads zod internals, and two
copies of zod across a package boundary would break it.

## Use

```ts
import { AgentFactory, LLM_CONSTANTS, API_KEY_CONSTANTS } from '@hiper2d/ai-agents';
import { z } from 'zod';

const agent = AgentFactory.createAgent(
    'Mira',                                     // agent name (used in logs and cache keys)
    'You are Mira, a retired cartographer.',   // system instruction
    LLM_CONSTANTS.CLAUDE_SONNET,             // catalog id
    { [API_KEY_CONSTANTS.ANTHROPIC]: process.env.ANTHROPIC_API_KEY! },
);

const [answer, thinking, usage] = await agent.askWithZodSchema(
    z.object({ reply: z.string() }),
    [{ role: 'user', content: 'What do you see?' }],
);
// answer.reply, thinking (provider reasoning, when surfaced), usage.costUSD
```

`askText(messages)` returns plain text the same way. Every agent honors per-instance
`maxOutputTokens`, `reasoningEffort` and `thinkingBudgetTokens` (catalog defaults,
overridable per call).

### Catalog and pricing

`SupportedAiModels` is the model catalog (API names, thinking dialect, reasoning-effort
pins, output ceilings, speed/cost tags); `MODEL_PRICING` the price table; `calculateModelCost`
the cost function. Consumers layer their own policy on top:

```ts
import { createCatalog } from '@hiper2d/ai-agents';
const catalog = createCatalog({ glm: { temperature: 0.9 } }); // shallow per-model overrides
```

### Voice agents

Speech and transcription behind the same factory pattern. Agents are pure — no auth or
billing — and every result reports its cost so the host decides whom to charge.

```ts
import { VoiceAgentFactory, API_KEY_CONSTANTS } from '@hiper2d/ai-agents';

const voice = VoiceAgentFactory.createAgentFromKeys('google', { [API_KEY_CONSTANTS.GOOGLE]: process.env.GOOGLE_API_KEY! });
const { audio, costUSD } = await voice.speak({ text: 'Night falls.', voice: 'Kore', voiceStyle: 'gravely' }); // WAV
const { text } = await voice.transcribe({ audio: recording, mimeType: 'audio/webm' });
```

`openai` runs gpt-4o-mini-tts + Whisper, `google` runs Gemini 3.8 Flash-Lite TTS + Gemini 3.5
Transcribe (`VOICE_MODEL_CONSTANTS`, prices in `VOICE_MODEL_PRICING`). The `voiceStyle`
direction works for both providers: OpenAI takes it as instructions, Gemini as the part's
`speechMetadata.style` (3.8 TTS reads the text verbatim, so no inline "Say X:" prefix).

### Images and portrait sheets (`@hiper2d/ai-agents/images`)

A separate entry for hosts that draw pictures. `generateImage(modelId, apiKeys, prompt,
aspectRatio, options)` is one image call that reports its cost, and the model id picks the provider
(today every image model is Gemini's; settings only Gemini has go under `options.google`); `drawPortraitSheet` draws a whole cast as one grid of bust
portraits and cuts it into one 3:4 card per character — one image call whether the cast
is three or sixteen, all in one consistent style. The divider lines the model draws are
read off the pixels (rows drift), and the kept sheet plus per-card framing let the host
re-cut any card later at a new crop. The library never imports sharp: pass your own
instance in, so text-only consumers pull in nothing native.

```ts
import { drawPortraitSheet, cutCard, DEFAULT_IMAGE_MODEL } from '@hiper2d/ai-agents/images';

const sharp = (await import('sharp')).default;
const { portraits, sheet, costUSD } = await drawPortraitSheet(DEFAULT_IMAGE_MODEL, apiKeys, sharp, {
    purpose: 'a social deduction game',
    setting: { title: 'Harbor of Glass', description: 'A rain-soaked port city of lantern-lit canals.' },
    artStyle: 'ink and watercolor',
    cells: cast.map(c => ({ key: c.id, label: c.name, prompt: `(${c.gender}) "${c.name}" — ${c.look}` })),
});
// portraits[i].jpeg is a 600x800 card, portraits[i].framing says where it sits on sheet.jpeg
```

The pure geometry (`fitFraming`, `circleFocus`, `focusToBackground`, …) is safe in a
browser bundle for reframe editors and avatar renderers.

A blocked drawing (Gemini answers HTTP 400 with an "Image generation blocked due to safety
violations" / "prohibited content guidelines" body — the usual shape — or HTTP 200 with no
image and an `errors[]` code such as `image_safety`) throws `ImageRefusalError` with the
`code` and Gemini's `reason`; it is not retryable with the same prompt. Check it with
`isImageRefusalError(error)` — by name, since this subpath is bundled apart from the main
entry's `ModelRefusalError`. Any other imageless reply is a plain `Error` naming the
interaction `status` and error code.

### Decision models (`@hiper2d/ai-agents/decisions`)

Judges, not chat models: they read some evidence plus named questions and answer each one from
the options you give, with probabilities. One sub-second call, billed on input tokens only. They
cannot write text, count or do arithmetic. Three question types: `choice` (pick one), `yesNo`
(a probability) and `score` (a level on a scale, lowest first).

```ts
import { decide, ChoiceQuestion } from '@hiper2d/ai-agents/decisions';

const questions = {
    outcome: { type: 'choice', instructions: 'What did the player do with the task?', criteria: {
        did_it: 'says it is done', refused: 'openly says no', dodged: 'stalls or changes the subject',
    } } satisfies ChoiceQuestion,
};
const { answers, costUSD } = await decide('jev', apiKeys, { reply }, questions, { timeoutMs: 3000 });
answers.outcome.choice; // 'refused', with .probabilities and .confidence
```

The model id picks the provider and its key: `'jev'` (typesafe.ai, `TYPESAFE_API_KEY`, $0.042 per
1M input tokens) or `'openai-decisions'` (`OPENAI_API_KEY`, $0.10). Questions, answers and the
one error class, `DecisionError`, are the same for both, so one can back up the other. They are
not calibrated alike: set thresholds per model. A model may decline a question when no option
fits; name it in `optionalQuestions` to lose that answer, not the call. Models, prices and key
names: `DECISION_MODELS`.

### Budget control

Per-subject spend caps (a user, a tenant, a job) over UTC day and month windows. Pure and
storage-agnostic: period keys, an O(1) rolling ledger that is overwritten when the period
rolls, a verdict function, and `BudgetExceededError` carrying the verdict (`resetsAt`,
`remainingUSD`) so the host can render "come back at …" instead of a provider failure.

```ts
import { BudgetController, InMemorySpendStore, BudgetExceededError } from '@hiper2d/ai-agents';

const budget = new BudgetController(new InMemorySpendStore(), {
  limits: [{ window: 'day', limitUSD: 5 }, { window: 'month', limitUSD: 20 }],
});
await budget.assertWithinBudget(userId);          // cheap pre-call guard, throws BudgetExceededError
const { costUSD } = await agent.ask(...);
await budget.record(userId, costUSD);              // re-checks inside the store's atomic update
```

Hosts that bill inside their own database transaction skip the controller and call the
pure pieces there: `ledgerSpend` → `evaluateBudget` → `applySpend`. Implement `SpendStore`
to back the controller with Redis, Postgres, Firestore, etc.

To guard every LLM call without touching call sites, install a process-wide pre-ask hook
once at startup. It runs before each `askText` / `askWithZodSchema` with the agent, so a
throwing hook refuses the call before anything reaches the provider:

```ts
import { setBeforeAskHook } from '@hiper2d/ai-agents';
setBeforeAskHook(async agent => { if (agent.userId) await budget.assertWithinBudget(agent.userId); });
```

### Retrying empty and malformed answers

A model sometimes answers with nothing, or with text that is not the JSON the schema asked
for. Both throw `ModelInvalidResponseError`, and the same prompt usually works on the next
try, so an agent can re-send it on its own: set `agent.invalidResponseRetries` (default 0).
Timeouts, refusals, transport errors and cap hits (`truncated`) are never retried. Each
re-send runs the before-ask hook again — it is a new paid call. To show the wait in a UI,
install a retry hook; whatever function it returns is awaited once the ask has settled:

```ts
import { setRetryHook } from '@hiper2d/ai-agents';
setRetryHook(async ({ agent, model, error, attempt }) => {
  await ui.show(agent.gameId, `${agent.name}: ${error.message}, asking again`);
  return () => ui.hide(agent.gameId);
});
```

The error finally thrown after the last allowed attempt carries `retries`.

### Logging

The library logs through an injectable sink — `setLlmLogger(fn)` — so a host app can route
agent request/response logs to its own logger. Default: console.

## Upgrading to 0.55

- `generateImage(googleKey, prompt, ratio, { model, thinkingLevel })` is now
  `generateImage(modelId, apiKeys, prompt, ratio, { google: { thinkingLevel } })`, and
  `drawPortraitSheet(googleKey, sharp, …)` is `drawPortraitSheet(modelId, apiKeys, sharp, …)`.
- `askJev` / `askOpenAiDecisions` (0.54 only) are `decide(modelId, …)`; question type `noul` is
  `yesNo` and its answer is `{ probability }`.
- `cacheTtl` and `cacheAnchor` are on every agent, so no `instanceof ClaudeAgent` is needed;
  the type `ClaudeCacheMode` is `PromptCacheMode`.

## Development

```bash
npm test          # unit suites (mocked, free)
npm run test:live # *.live.test.ts — real provider calls; needs keys in .env (see .env.example)
npm run build     # tsup → dist/ (cjs + esm + d.ts)
```

Live suites skip themselves per provider when the key is missing.

## Releasing

Bump `version` in package.json, commit, then tag and push:

```bash
git tag v0.1.1 && git push origin v0.1.1
```

The `Publish` workflow verifies the tag matches the package version, runs typecheck/tests/build,
and publishes to npm with provenance via Trusted Publishing (OIDC — no token secret; configured
once on the npm package's settings page). A tag whose version is already on npm is a no-op.

## License

MIT
