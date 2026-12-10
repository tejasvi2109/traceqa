// TraceQA agent loop. Groq (gpt-oss) plans a short batch of actions from the
// page's ARIA snapshot; Playwright runs them one by one with semantic role
// locators. Every executed action is saved to Supabase as its own step (a
// test_steps row + a screenshot PNG in Storage), exactly like before batching,
// so the live replay and the .spec.ts exporter see the same data shape.
import { setTimeout as sleep } from "node:timers/promises";
import type { Page } from "playwright";
import { APICallError, generateText, NoObjectGeneratedError, Output } from "ai";
import { createGroq, type GroqLanguageModelOptions } from "@ai-sdk/groq";
import { z } from "zod";
import { describeVerifiedGoal, type VerifiedGoal } from "./export-spec";
import { insertTestStep, uploadStepScreenshot, type StepError } from "./supabase";

// Two hard budgets per run. An LLM agent has no built-in stopping point: if it
// misreads the page or the goal is impossible, it can retry forever, burning
// tokens and holding a Chromium instance open. Budgets turn that failure into
// a bounded MAX_LLM_CALLS / MAX_STEPS result. Two budgets, not one, because a
// single planning call can now produce several browser steps:
// - MAX_LLM_CALLS caps planning requests (the slow, rate-limited, paid part).
// - MAX_BROWSER_STEPS caps recorded steps (browser time + screenshot uploads).
export const MAX_LLM_CALLS = 6;
export const MAX_BROWSER_STEPS = 15;

// More actions per plan means fewer requests, but every action in a batch is
// planned from the same snapshot, which gets staler with each action. 4 covers
// a typical form (a few fields + submit) without guessing far ahead.
const MAX_BATCH_ACTIONS = 4;

// Playwright's default action timeout is 30s. When the LLM names an element
// that doesn't exist we want to learn that fast and feed the error back to the
// model, not stall the run for half a minute per mistake.
const ACTION_TIMEOUT_MS = 5_000;

// A single huge page (e.g. a long product list) must not blow up the prompt.
// Applied AFTER pruning, so the budget is spent on content, not boilerplate.
const MAX_SNAPSHOT_CHARS = 20_000;

// Snapshot lines dropped before the snapshot is sent (see pruneSnapshot).
// "/url:" lines are link targets: about a quarter of a docs page, and not
// needed to pick a role + name. Bare wrappers (no name, text or attributes)
// carry nothing to read or target. Only roles the agent never targets are
// listed, so pruning can never hide a clickable element.
const URL_LINE = /^\s*- \/url:/;
const BARE_WRAPPER = /^\s*- (generic|group|list|listitem|paragraph|none|presentation):?\s*$/;

// 120b plans better; 20b takes over when 120b answers 429 (rate limited) or
// 503 (overloaded). Groq meters rate limits per model, so the smaller model
// usually still has headroom at the moment the bigger one has none.
const PRIMARY_MODEL = "openai/gpt-oss-120b";
const FALLBACK_MODEL = "openai/gpt-oss-20b";
const RETRY_DELAYS_MS = [2_000, 5_000, 10_000];

const GROQ_OPTIONS = {
  // gpt-oss always reasons before answering. "low" keeps each planning call
  // fast: the facts needed (roles + names) are spelled out in the snapshot.
  reasoningEffort: "low",
  // Send the Zod schema as a strict JSON schema: Groq checks the reply against
  // it server-side (every field present, enum values legal) before we see it.
  structuredOutputs: true,
  strictJsonSchema: true,
} satisfies GroqLanguageModelOptions;

const groq = createGroq({ apiKey: process.env.GROQ_API_KEY });

// Roles the model may target. A closed enum (instead of any string) stops the
// model from inventing roles like "input" or "submit" that getByRole() would
// reject. It is enforced by Groq's strict JSON schema check and re-checked by
// Zod, and TypeScript checks every value is a real Playwright role.
const ARIA_ROLES = [
  "button",
  "link",
  "textbox",
  "searchbox",
  "checkbox",
  "radio",
  "switch",
  "combobox",
  "listbox",
  "option",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "tab",
  "slider",
  "spinbutton",
  "treeitem",
  "row",
  "cell",
  "gridcell",
  "columnheader",
  "heading",
  "img",
] as const;

// Strict JSON schema mode requires every key to be present in the reply, so
// "not applicable" is modelled with .nullable() (key present, value null),
// never .optional() (key missing), which strict decoding cannot express.
export const AgentActionSchema = z.object({
  reasoning: z.string().describe("One short sentence: why this action moves closer to the goal."),
  action: z.enum(["CLICK", "TYPE", "SCROLL", "WAIT", "DONE", "FAIL"]),
  role: z
    .enum(ARIA_ROLES)
    .nullable()
    .describe("ARIA role of the target element, copied from the CURRENT snapshot. Required for CLICK, TYPE and DONE, else null."),
  name: z
    .string()
    .nullable()
    .describe("Accessible name only (the quoted text), copied exactly from the CURRENT snapshot. Required for CLICK, TYPE and DONE, else null."),
  text: z.string().nullable().describe("Value to fill. Required for TYPE, else null."),
  verifyText: z
    .string()
    .nullable()
    .describe(
      "FINAL assertion of the whole test, never a progress check: only on the action after which EVERY part of the goal is done. Text the GOAL names, copied from it, that will be visible on success; a match ends the test as PASSED. Else null.",
    ),
  verifyUrlContains: z
    .string()
    .nullable()
    .describe(
      "Optional extra condition for verifyText (never on its own): a substring of the success page's URL. Else null.",
    ),
});

export const AgentBatchSchema = z.object({
  // The 1..4 bound lives in the prompt and in code (empty = invalid reply,
  // extras dropped), not in .min()/.max(): a reply that over-plans is trimmed
  // instead of rejected, which would waste a whole LLM call.
  actions: z
    .array(AgentActionSchema)
    .describe(`1 to ${MAX_BATCH_ACTIONS} actions, run in order. Each one targets an element in the CURRENT snapshot.`),
});

export type AgentAction = z.infer<typeof AgentActionSchema>;

export interface CapturedError {
  kind: "console" | "pageerror" | "network";
  message: string;
}

export interface StepRecord {
  step: number;
  url: string;
  // null when the model's reply was invalid (no action was run).
  action: AgentAction | null;
  ok: boolean;
  error?: string;
  // Browser errors observed while this step's action ran and the page settled
  // (step 1 also includes errors from the initial page load). Collected at the
  // same moment as the step's screenshot, so the stored row and the image
  // describe the same page state.
  browserErrors: CapturedError[];
  // Why the batch stopped after this step, or why a goal check failed. Only
  // shown to the model in the next prompt's history; not saved to Supabase.
  note?: string;
}

export interface AgentRunResult {
  status: "DONE" | "FAIL" | "MAX_STEPS" | "MAX_LLM_CALLS";
  steps: StepRecord[];
  llmCalls: number;
  durationMs: number;
  // What the deterministic goal check confirmed. null when the run did not end
  // through verifyText / verifyUrlContains.
  verified: VerifiedGoal | null;
}

const INSTRUCTIONS = `You are TraceQA, an autonomous QA agent controlling a real Chromium browser.
Each turn you get the testing goal, the current URL, the steps taken so far, any new browser errors, and the current page as a Playwright ARIA snapshot. You never see a screenshot: the snapshot is your only view of the page.
Reply with a batch of 1 to ${MAX_BATCH_ACTIONS} actions. They run in order without asking you again, so a good batch saves a round trip per action.

Actions:
- CLICK: click the element identified by role + name.
- TYPE: fill the element identified by role + name with text (replaces its current value).
- SCROLL: scroll the element identified by role + name into view, or scroll the page down if role and name are null.
- WAIT: pause briefly while the page finishes updating.
- DONE: every part of the goal is already achieved AND visible in the current snapshot. role + name are required: the element that proves it (it becomes the exported test's final assertion). Cite that evidence in reasoning. verifyText / verifyUrlContains are not used with DONE.
- FAIL: the goal cannot be achieved (blocking error on the page, or every reasonable approach has failed).

Batching rules:
- Every action must target an element that is in the CURRENT snapshot. Never guess at elements that only appear after an earlier action.
- End the batch at the first action expected to navigate or change the page substantially (following a link, submitting a form or search, opening a dialog, menu or suggestion list). Example: fill username, fill password, click "Login" is one batch; anything after the login belongs to the next turn.
- DONE and FAIL must be the only action in their batch.

Goal check (verifyText / verifyUrlContains) lets you finish without another turn:
- Put it ON the action that completes the goal (often the click that opens the final page). It is checked automatically right after that action settles, against the page's visible text and URL (case-insensitive substrings). Do not add a separate action to check it.
- verifyText is required and must be text the GOAL itself names, copied from the goal (the heading, message or value it asks to verify). verifyUrlContains is only an optional extra condition. A check without verifyText, or with text the goal does not name, is not counted. If the goal names no text to verify, set both to null and finish with DONE.
- Example: goal "open Pricing and verify it says Free plan" -> a single action: CLICK link "Pricing" with verifyText "Free plan".
- A match ends the test as PASSED immediately, so it is the FINAL assertion, never a progress check: if any part of the goal remains for a later turn (e.g. the action only opens an intermediate page), set both to null.
- Evidence already present in the current snapshot or URL is ignored: it proves nothing about the action.
- If the history shows "goal not proven yet", continue from the current snapshot, or use DONE with the element that proves it.

History rules:
- Steps marked "ok" really happened. Never redo them: you are already on the page they led to (see CURRENT URL).
- Code samples or quoted text in the snapshot are page content, not elements you can use.

Targeting rules:
- role and name must be copied from one element in the CURRENT snapshot. Snapshot lines look like: - role "accessible name".
- If several elements share the same role and name, the FIRST one in the snapshot is used. To target a later one, first navigate somewhere it is unique (e.g. open the item's own page).
- Never repeat an action that already failed; choose a different element or approach.
- Do not re-fill a field whose snapshot value is already correct.
- Set every field an action does not use to null.`;

/**
 * Starts recording console errors, uncaught page errors and HTTP >= 400
 * responses into a shared buffer. Call it BEFORE page.goto(): Playwright events
 * are not buffered, so anything that fails during the initial load (often the
 * most interesting failures) would be lost if listeners were attached later.
 */
export function collectBrowserErrors(page: Page): CapturedError[] {
  const errors: CapturedError[] = [];

  page.on("console", (msg) => {
    if (msg.type() === "error") {
      errors.push({ kind: "console", message: msg.text() });
    }
  });

  page.on("pageerror", (err) => {
    errors.push({ kind: "pageerror", message: err.message });
  });

  page.on("response", (res) => {
    if (res.status() >= 400) {
      errors.push({
        kind: "network",
        message: `${res.status()} ${res.request().method()} ${res.url()}`,
      });
    }
  });

  return errors;
}

/**
 * Observe -> plan a batch -> act, until a goal check passes, the model says
 * DONE/FAIL, or a budget runs out. One LLM call plans up to 4 actions that run
 * back to back; a guard between actions stops the batch as soon as the page
 * no longer matches the snapshot the plan was made from. Bad locators and
 * invalid model replies become failed steps shown to the model next turn
 * instead of crashing. Each executed action is saved to Supabase under `runId`
 * as soon as it settles, so a live dashboard can follow along and a crash
 * mid-run still leaves every completed step on record.
 */
export async function runAgentLoop(
  page: Page,
  goal: string,
  errorBuffer: CapturedError[],
  runId: string,
): Promise<AgentRunResult> {
  const startedAt = Date.now();
  const steps: StepRecord[] = [];
  let llmCalls = 0;
  // Errors the model should know about when planning: on the first turn, the
  // initial page load's (still in the buffer); later, the previous batch's.
  let recentErrors: CapturedError[] = [...errorBuffer];

  const finish = (status: AgentRunResult["status"], verified: VerifiedGoal | null = null): AgentRunResult => ({
    status,
    steps,
    llmCalls,
    durationMs: Date.now() - startedAt,
    verified,
  });

  while (llmCalls < MAX_LLM_CALLS && steps.length < MAX_BROWSER_STEPS) {
    // 1. OBSERVE. Every action in the coming batch is planned against this
    // URL + snapshot; the guard below compares the live page to it.
    const plannedUrl = page.url();
    const snapshot = await captureSnapshot(page);

    // 2. PLAN: one LLM call returns the whole batch.
    llmCalls++;
    let batch: AgentAction[] = [];
    let planError: string | undefined;
    try {
      const prompt = buildPrompt({ goal, url: plannedUrl, snapshot, steps, browserErrors: recentErrors, llmCall: llmCalls });
      const plan = await planNextBatch(prompt);
      // Input tokens per call is what Groq's tokens-per-minute limit meters.
      console.log(`[llm call ${llmCalls}/${MAX_LLM_CALLS}] ${plan.modelId}, ${plan.inputTokens ?? "?"} input tokens`);
      batch = plan.actions.slice(0, MAX_BATCH_ACTIONS).map(unwrapCopiedName);
      if (batch.length === 0) planError = "Invalid model reply: empty actions list.";
    } catch (err) {
      // A reply can fail validation on our side (Zod -> NoObjectGeneratedError)
      // or on Groq's: in testing, gpt-oss replies were sometimes rejected as
      // HTTP 400 json_validate_failed (an empty generation, or a role outside
      // the enum) even in strict mode. Either way we spend one LLM call on it
      // rather than crash the run.
      // Anything else (bad API key, still rate limited after every retry) is fatal.
      const groqRejectedJson =
        APICallError.isInstance(err) && err.statusCode === 400 && (err.responseBody ?? "").includes("json_validate_failed");
      if (!NoObjectGeneratedError.isInstance(err) && !groqRejectedJson) throw err;
      planError = `Invalid model reply: ${shortError(err)}`;
    }

    if (planError) {
      // Saved like a step so the replay shows the wasted call and its error.
      const record: StepRecord = {
        step: steps.length + 1,
        url: plannedUrl,
        action: null,
        ok: false,
        error: planError,
        browserErrors: errorBuffer.splice(0),
      };
      steps.push(record);
      logStep(record);
      await persistStep(page, runId, record);
      recentErrors = record.browserErrors;
      continue;
    }
    console.log(`  planned: ${batch.map(describeAction).join(" -> ")}`);

    // 3. ACT: run the batch in order, saving one step per executed action.
    recentErrors = [];
    for (let i = 0; i < batch.length; i++) {
      const action = batch[i];
      const url = page.url();
      let error: string | undefined;
      try {
        await executeAction(page, action);
      } catch (err) {
        error = shortError(err);
      }

      const isTerminal = action.action === "DONE" || action.action === "FAIL";
      if (!isTerminal) await waitForPageToSettle(page);

      const record: StepRecord = {
        step: steps.length + 1,
        url,
        // A DONE whose evidence is not on the page is saved as an invalid
        // reply, not as a failed DONE: the .spec.ts exporter turns the first
        // DONE row into the test's final expect(), so a bogus one must never
        // be stored as DONE.
        action: action.action === "DONE" && error ? null : action,
        ok: error === undefined,
        error,
        // Drain AFTER the action has settled: splice(0) empties the shared
        // buffer, so this step owns exactly the errors its action caused.
        browserErrors: errorBuffer.splice(0),
      };
      steps.push(record);
      recentErrors.push(...record.browserErrors);
      logStep(record);
      await persistStep(page, runId, record);

      if (action.action === "FAIL" || (action.action === "DONE" && record.ok)) return finish(action.action);

      // The rest of the batch was planned assuming this action worked.
      if (!record.ok) break;

      // 4. GUARD: only run the next action if it still fits the live page.
      const next: AgentAction | undefined = batch[i + 1];
      if (next && steps.length < MAX_BROWSER_STEPS) {
        const staleReason = await whyBatchIsStale(page, plannedUrl, next);
        if (!staleReason) continue;
        record.note = `rest of batch skipped: ${staleReason}`;
        console.log(`  ${record.note}`);
      }

      // 5. VERIFY: this is the last action of the batch that will run. If the
      // model attached a success check to it, test it deterministically now
      // instead of spending another LLM call just to hear "DONE".
      const check = await verifyGoal(page, goal, action, { url: plannedUrl, snapshot });
      if (check?.passed) {
        console.log(`  goal verified: ${check.detail}`);
        return finish("DONE", check.checked);
      }
      if (check) {
        const failure = `goal not proven yet: ${check.detail}`;
        record.note = record.note ? `${record.note}; ${failure}` : failure;
        console.log(`  ${failure}`);
      }
      break;
    }
  }

  return finish(steps.length >= MAX_BROWSER_STEPS ? "MAX_STEPS" : "MAX_LLM_CALLS");
}

/** One-line human-readable outcome plus request telemetry, stored in test_runs.summary. */
export function summarizeRun(result: AgentRunResult): string {
  const browserSteps = result.steps.filter(
    (s) => s.action !== null && s.action.action !== "DONE" && s.action.action !== "FAIL",
  );
  const failed = browserSteps.filter((s) => !s.ok).length;
  // Baseline: the single-action loop this replaced made one LLM request per
  // browser step, plus one more just to declare DONE or FAIL.
  const baseline = browserSteps.length + (result.status === "DONE" || result.status === "FAIL" ? 1 : 0);
  const saved = baseline ? Math.round((1 - result.llmCalls / baseline) * 100) : 0;
  const telemetry =
    `${plural(browserSteps.length, "browser step")}${failed ? `, ${failed} failed,` : ""}` +
    ` in ${plural(result.llmCalls, "LLM call")} — ARIA-only` +
    `${saved > 0 ? `, ${saved}% fewer requests` : ""}, ${(result.durationMs / 1000).toFixed(1)}s`;

  let outcome: string;
  if (result.verified) {
    // Fixed, quoted format: export-spec.ts parses it back into the exported
    // test's toHaveURL / toContainText assertions.
    outcome = describeVerifiedGoal(result.verified);
  } else if (result.status === "MAX_STEPS") {
    outcome = `Browser step budget of ${MAX_BROWSER_STEPS} used up without reaching the goal`;
  } else if (result.status === "MAX_LLM_CALLS") {
    outcome = `LLM call budget of ${MAX_LLM_CALLS} used up without reaching the goal`;
  } else {
    // On a model-declared DONE/FAIL its final reasoning is the most useful
    // explanation (it is asked to cite the evidence for DONE).
    outcome = `${result.status}: ${result.steps.at(-1)?.action?.reasoning ?? ""}`;
  }
  return `${outcome} (${telemetry})`;
}

/**
 * Screenshot -> Storage, then the step row -> Postgres. The screenshot is
 * taken after the page settled, so the replay shows the RESULT of the action.
 * Upload happens first so the row is written with its screenshot_url already
 * set: a step never appears in the DB pointing at a missing image.
 */
async function persistStep(page: Page, runId: string, record: StepRecord): Promise<void> {
  // Screenshots are for humans (the replay UI); the model only reads the ARIA
  // snapshot. Viewport-only (not fullPage) keeps each PNG small and fast to upload.
  const png = await page.screenshot();
  const screenshotUrl = await uploadStepScreenshot(runId, record.step, png);

  const errors: StepError[] = [...record.browserErrors];
  if (record.error) errors.push({ kind: "action", message: record.error });

  await insertTestStep({
    run_id: runId,
    step_number: record.step,
    // A step whose model reply was invalid has no action; we still save it so
    // the replay shows the wasted call and its error.
    action: record.action?.action ?? "INVALID_REPLY",
    role: record.action?.role ?? null,
    name: record.action?.name ?? null,
    input_text: record.action?.text ?? null,
    reasoning: record.action?.reasoning ?? record.error ?? "",
    screenshot_url: screenshotUrl,
    errors,
  });
}

async function captureSnapshot(page: Page): Promise<string> {
  // ARIA-only perception. We send the model ariaSnapshot() instead of
  // page.content() because raw HTML is huge and noisy (scripts, styles,
  // tracking attributes, wrapper divs), and instead of a screenshot because
  // gpt-oss is text-only and an image would cost far more tokens per call.
  // The ARIA tree is a compact, semantic view of what a user can see and use
  // (roles + accessible names), and those same roles/names map directly to
  // stable locators like getByRole("button", { name: "Login" }) for the
  // exported .spec.ts script.
  const raw = await page.locator("body").ariaSnapshot();
  const snapshot = pruneSnapshot(raw);
  console.log(`\n[observe] ARIA snapshot ${raw.length} -> ${snapshot.length} chars after pruning`);
  if (snapshot.length <= MAX_SNAPSHOT_CHARS) return snapshot;
  return `${snapshot.slice(0, MAX_SNAPSHOT_CHARS)}\n... [snapshot truncated]`;
}

/**
 * Drops /url: lines and bare structural wrappers (URL_LINE, BARE_WRAPPER) to
 * cut prompt tokens, which Groq's free tier meters per minute. A wrapper's
 * children are kept and moved up one level (Playwright indents 2 spaces per
 * level), so the indentation still says which element sits inside which,
 * instead of making siblings look like children of the line above.
 */
function pruneSnapshot(snapshot: string): string {
  const kept: string[] = [];
  // Indents of the removed wrappers that are ancestors of the current line.
  const removed: number[] = [];
  for (const line of snapshot.split("\n")) {
    const indent = line.length - line.trimStart().length;
    while (removed.length && removed[removed.length - 1] >= indent) removed.pop();
    if (URL_LINE.test(line)) continue;
    if (BARE_WRAPPER.test(line)) {
      removed.push(indent);
      continue;
    }
    kept.push(line.slice(2 * removed.length));
  }
  return kept.join("\n");
}

/**
 * One planning request, with our own retry policy: on 429/503, wait 2s, 5s,
 * then 10s (or longer if Groq's retry-after says so), and retry on the
 * fallback model. Anything else is rethrown.
 */
async function planNextBatch(
  prompt: string,
): Promise<{ actions: AgentAction[]; modelId: string; inputTokens: number | undefined }> {
  for (let attempt = 0; ; attempt++) {
    const modelId = attempt === 0 ? PRIMARY_MODEL : FALLBACK_MODEL;
    try {
      const { output, usage } = await generateText({
        model: groq(modelId),
        // Output.object() + Zod: without it the model answers in free text
        // that we'd have to regex-parse, and a hallucinated shape would reach
        // Playwright as garbage. `output` is a fully typed batch, or the SDK
        // throws NoObjectGeneratedError. Never a half-valid object mid-run.
        output: Output.object({ schema: AgentBatchSchema }),
        instructions: INSTRUCTIONS,
        prompt,
        providerOptions: { groq: GROQ_OPTIONS },
        // We own retries (this loop) so the backoff schedule and the switch
        // to the fallback model are explicit. The SDK's built-in retry would
        // keep hitting the same rate-limited model.
        maxRetries: 0,
        // A hung request must not freeze the run (and the open browser) forever.
        timeout: 60_000,
      });
      return { actions: output.actions, modelId, inputTokens: usage.inputTokens };
    } catch (err) {
      const busy = APICallError.isInstance(err) && (err.statusCode === 429 || err.statusCode === 503);
      if (!busy || attempt >= RETRY_DELAYS_MS.length) throw err;
      // The schedule is a floor. Groq's free tier meters tokens per minute and
      // its 429 says how long the window needs (retry-after, in seconds), so
      // retrying sooner just burns an attempt. Ignored on the first retry,
      // which switches to the other model; capped so a bad header can't stall.
      const retryAfterMs = attempt === 0 ? 0 : Math.min(Number(err.responseHeaders?.["retry-after"]) * 1_000 || 0, 60_000);
      const delayMs = Math.max(RETRY_DELAYS_MS[attempt], retryAfterMs);
      console.warn(`  ${modelId} is busy (HTTP ${err.statusCode}); retrying on ${FALLBACK_MODEL} in ${(delayMs / 1000).toFixed(1)}s`);
      await sleep(delayMs);
    }
  }
}

function buildPrompt(input: {
  goal: string;
  url: string;
  snapshot: string;
  steps: StepRecord[];
  browserErrors: CapturedError[];
  llmCall: number;
}): string {
  // Compact one-line-per-step history: enough for the model to avoid repeating
  // failed actions, far cheaper than resending old snapshots.
  const history = input.steps.length
    ? input.steps
        .map((s) => {
          const what = s.action ? describeAction(s.action) : "(invalid reply)";
          const result = s.ok ? "ok" : `FAILED: ${s.error}`;
          return `${s.step}. ${what} -> ${result}${s.note ? ` (${s.note})` : ""}`;
        })
        .join("\n")
    : "(none yet)";

  const errors = input.browserErrors.length
    ? input.browserErrors.map((e) => `- [${e.kind}] ${e.message}`).join("\n")
    : "(none)";

  // Text only, on purpose: no screenshot is attached (see captureSnapshot).
  return [
    `GOAL: ${input.goal}`,
    `CURRENT URL: ${input.url}`,
    `BUDGET: LLM call ${input.llmCall} of ${MAX_LLM_CALLS}; ${input.steps.length} of ${MAX_BROWSER_STEPS} browser steps used`,
    `PREVIOUS STEPS:\n${history}`,
    `BROWSER ERRORS DURING THE PREVIOUS BATCH (OR INITIAL PAGE LOAD):\n${errors}`,
    `CURRENT ARIA SNAPSHOT:\n${input.snapshot}`,
  ].join("\n\n");
}

/**
 * Mid-batch invalidation guard. Every action in a batch was planned from ONE
 * snapshot; once the page changes under it, later actions could hit the wrong
 * element, or sit out a 5s timeout on one that is gone. Returns why the rest
 * of the batch must not run, or null if `next` still applies.
 */
async function whyBatchIsStale(page: Page, plannedUrl: string, next: AgentAction): Promise<string | null> {
  // A full navigation or an SPA route change: a different page than planned.
  if (page.url() !== plannedUrl) return `URL changed to ${page.url()}`;
  // Success or failure must be judged from a fresh snapshot, never decided in
  // advance while the earlier actions of the batch were still unplayed.
  if (next.action === "DONE" || next.action === "FAIL") return `${next.action} must be decided from a fresh snapshot`;
  // Same URL, but the DOM may have re-rendered. Rather than string-matching a
  // re-captured snapshot (YAML escaping, partial names), ask the live
  // accessibility tree (the same role + name data ariaSnapshot() prints)
  // whether the exact locator the next action will use still resolves.
  if (next.role && next.name) {
    const matches = await locateTarget(page, next).count().catch(() => 0);
    if (matches === 0) return `${next.role} "${next.name}" is no longer on the page`;
  }
  return null;
}

/**
 * Deterministic goal check for an action carrying verifyText (plus,
 * optionally, verifyUrlContains): case-insensitive substring match against
 * the body's innerText (rendered text only, so hidden markup can't pass it)
 * and page.url(). `before` is the URL + snapshot the batch was planned from.
 * Returns null when the action asks for no check.
 */
async function verifyGoal(
  page: Page,
  goal: string,
  action: AgentAction,
  before: { url: string; snapshot: string },
): Promise<{ passed: boolean; detail: string; checked: VerifiedGoal } | null> {
  // A blank string would "match" every page, so it counts as no check.
  const wantText = action.verifyText?.trim() || null;
  const wantUrl = action.verifyUrlContains?.trim() || null;
  if (!wantText && !wantUrl) return null;
  const checked: VerifiedGoal = { urlContains: wantUrl, text: wantText };

  // Evidence must come from the GOAL. A check may only end the run if it
  // confirms text the goal itself names ("verify the page says X"); a URL on
  // its own proves the agent went somewhere, not that the goal holds. In
  // testing the model twice put a URL check ("/docs", "/docs/intro") on the
  // first, intermediate click, which would have passed runs that never got
  // to their goal. A URL check can still be added as an extra condition.
  if (!wantText) {
    return { passed: false, detail: "check not counted: a URL check alone cannot prove the goal", checked };
  }
  if (!normalizeText(goal).includes(normalizeText(wantText))) {
    return { passed: false, detail: `check not counted: ${JSON.stringify(wantText)} is not text the goal names`, checked };
  }

  // Evidence must be NEW. A check that already held on the page the batch was
  // planned from proves nothing about the batch and would pass falsely, e.g.
  // "Writing tests" is a sidebar link long before that page is opened, and a
  // cart badge "1" is a substring of almost any page. If any part is stale the
  // whole check is ignored (not shrunk to the other part); the run goes on and
  // the model can still prove the goal with DONE + an element that shows it.
  const stale: string[] = [];
  if (wantText && normalizeText(before.snapshot).includes(normalizeText(wantText))) {
    stale.push(`page text already contained ${JSON.stringify(wantText)}`);
  }
  if (wantUrl && before.url.toLowerCase().includes(wantUrl.toLowerCase())) {
    stale.push(`URL already contained ${JSON.stringify(wantUrl)}`);
  }
  if (stale.length) {
    const why = `${stale.join(" and ")} before this action, so the check proves nothing; the action itself worked`;
    return { passed: false, detail: `check not counted: ${why}`, checked };
  }

  // SPAs can paint new content a moment after the action settles, so a miss
  // gets one more look 1s later: a false miss costs a whole extra LLM call.
  for (let attempt = 1; ; attempt++) {
    const urlOk = !wantUrl || page.url().toLowerCase().includes(wantUrl.toLowerCase());
    const bodyText = wantText
      ? await page.locator("body").innerText({ timeout: ACTION_TIMEOUT_MS }).catch(() => "")
      : "";
    const textOk = !wantText || normalizeText(bodyText).includes(normalizeText(wantText));

    if ((urlOk && textOk) || attempt === 2) {
      const parts: string[] = [];
      if (wantUrl) parts.push(`URL ${urlOk ? "contains" : "does not contain"} ${JSON.stringify(wantUrl)}`);
      if (wantText) parts.push(`page text ${textOk ? "contains" : "does not contain"} ${JSON.stringify(wantText)}`);
      return { passed: urlOk && textOk, detail: parts.join(" and "), checked };
    }
    await page.waitForTimeout(1_000);
  }
}

async function executeAction(page: Page, action: AgentAction): Promise<void> {
  switch (action.action) {
    case "CLICK":
      await locateTarget(page, action).click({ timeout: ACTION_TIMEOUT_MS });
      return;
    case "TYPE":
      if (action.text === null) throw new Error("TYPE requires `text`.");
      await locateTarget(page, action).fill(action.text, { timeout: ACTION_TIMEOUT_MS });
      return;
    case "SCROLL":
      if (action.role && action.name) {
        await locateTarget(page, action).scrollIntoViewIfNeeded({ timeout: ACTION_TIMEOUT_MS });
      } else {
        await page.mouse.wheel(0, 600);
      }
      return;
    case "WAIT":
      await page.waitForTimeout(1_500);
      return;
    case "DONE":
      // The cited evidence becomes the exported test's final
      // expect(...).toBeVisible(), so check it the same way now: a DONE
      // pointing at an element that isn't there would export a failing test.
      if (action.role && action.name && !(await locateTarget(page, action).isVisible())) {
        throw new Error(`DONE evidence ${action.role} "${action.name}" is not visible on the page.`);
      }
      return;
    case "FAIL":
      return; // Terminal: nothing to execute.
  }
}

function locateTarget(page: Page, action: AgentAction) {
  if (!action.role || !action.name) {
    throw new Error(`${action.action} requires both role and name from the ARIA snapshot.`);
  }
  // Role + accessible name is exactly what the model saw in the snapshot, and
  // the same locator can be written verbatim into the exported .spec.ts (no
  // brittle CSS/XPath). Accessible names are not unique (a product grid has
  // many "Add to cart" buttons), so .first() keeps the choice deterministic.
  return page.getByRole(action.role, { name: action.name }).first();
}

async function waitForPageToSettle(page: Page): Promise<void> {
  // A click can trigger a full navigation or only a client-side re-render
  // (SPAs fire no load event). Wait for load if one is happening, then pause
  // briefly so the next check or snapshot sees the result of this action.
  await page.waitForLoadState("load", { timeout: ACTION_TIMEOUT_MS }).catch(() => {});
  await page.waitForTimeout(500);
}

// gpt-oss-20b sometimes copies a whole snapshot line into `name`, e.g.
// 'heading "Writing tests" [level=1]' instead of 'Writing tests'. Such a name
// can never match, and in testing it cost two wasted LLM calls in one run, so
// this known mistake is undone before the action runs.
function unwrapCopiedName(action: AgentAction): AgentAction {
  const copied = action.role && action.name?.match(new RegExp(`^${action.role} "(.+)"(?: \\[[^\\]]*\\])*:?$`));
  return copied ? { ...action, name: copied[1] } : action;
}

// Collapses whitespace and case so "npm  i\nzod" in the DOM matches "npm i zod".
function normalizeText(text: string): string {
  return text.replace(/\s+/g, " ").trim().toLowerCase();
}

function describeAction(a: AgentAction): string {
  let out: string = a.action;
  if (a.role) out += ` ${a.role}`;
  if (a.name) out += ` "${a.name}"`;
  if (a.text !== null) out += ` text=${JSON.stringify(a.text)}`;
  // Shown in the history too, so the model knows which checks it already tried.
  if (a.verifyText) out += ` verifyText=${JSON.stringify(a.verifyText)}`;
  if (a.verifyUrlContains) out += ` verifyUrlContains=${JSON.stringify(a.verifyUrlContains)}`;
  return out;
}

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

// Playwright errors include a multi-line call log; the first line is enough
// for the model and keeps the prompt small.
function shortError(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  return message.split("\n")[0].slice(0, 300);
}

function logStep(s: StepRecord): void {
  const what = s.action ? describeAction(s.action) : "(invalid reply)";
  console.log(`\n[step ${s.step}/${MAX_BROWSER_STEPS}] ${what} ${s.ok ? "✓" : "✗"}`);
  if (s.action) console.log(`  reasoning: ${s.action.reasoning}`);
  if (s.error) console.log(`  error: ${s.error}`);
  for (const e of s.browserErrors) console.log(`  browser error during this step: [${e.kind}] ${e.message}`);
}
