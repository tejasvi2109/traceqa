// Stage 2: bounded autonomous agent loop. Gemini decides the next action from
// the page's ARIA snapshot; Playwright executes it with semantic role locators.
// Stage 3: every step (screenshot + errors) is persisted to Supabase.
import type { Page } from "playwright";
import { generateText, NoObjectGeneratedError, Output } from "ai";
import { google } from "@ai-sdk/google";
import { z } from "zod";
import { insertTestStep, uploadStepScreenshot, type StepError } from "./supabase";

// Hard cap on LLM turns per run. An LLM agent has no built-in stopping point:
// if it misreads the page or the goal is impossible, it can retry the same
// thing forever, burning tokens (money) and holding a Chromium instance open.
// A fixed step budget turns that failure into a bounded "MAX_STEPS" result.
export const MAX_STEPS = 15;

// Playwright's default action timeout is 30s. When the LLM names an element
// that doesn't exist we want to learn that fast and feed the error back to the
// model, not stall the run for half a minute per mistake.
const ACTION_TIMEOUT_MS = 5_000;

// A single huge page (e.g. a long product list) must not blow up the prompt.
const MAX_SNAPSHOT_CHARS = 20_000;

// Roles the model may target. A closed enum (instead of any string) stops the
// model from inventing roles like "input" or "submit" that getByRole() would
// reject. It is enforced by Gemini's structured output and re-checked by Zod,
// and TypeScript checks every value is a real Playwright role.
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

export const AgentActionSchema = z.object({
  reasoning: z
    .string()
    .describe("One or two short sentences: why this action moves closer to the goal."),
  action: z.enum(["CLICK", "TYPE", "SCROLL", "WAIT", "DONE", "FAIL"]),
  role: z
    .enum(ARIA_ROLES)
    .optional()
    .describe("ARIA role of the target element, copied from the snapshot. Required for CLICK and TYPE."),
  name: z
    .string()
    .optional()
    .describe("Accessible name of the target element, copied exactly from the snapshot. Required for CLICK and TYPE."),
  text: z.string().optional().describe("Value to fill. Required for TYPE."),
});

export type AgentAction = z.infer<typeof AgentActionSchema>;

export interface CapturedError {
  kind: "console" | "pageerror" | "network";
  message: string;
}

export interface StepRecord {
  step: number;
  url: string;
  // null when the model's reply failed schema validation (no action was run).
  action: AgentAction | null;
  ok: boolean;
  error?: string;
  // Browser errors observed while this step's action ran and the page settled
  // (step 1 also includes errors from the initial page load). Collected at the
  // same moment as the step's screenshot, so the stored row and the image
  // describe the same page state.
  browserErrors: CapturedError[];
}

export interface AgentRunResult {
  status: "DONE" | "FAIL" | "MAX_STEPS";
  steps: StepRecord[];
}

const INSTRUCTIONS = `You are TraceQA, an autonomous QA agent controlling a real Chromium browser.
Each turn you get the testing goal, the current page as a Playwright ARIA snapshot, the steps taken so far, and any new browser errors. Reply with exactly ONE next action.

Actions:
- CLICK: click the element identified by role + name.
- TYPE: fill the element identified by role + name with text (replaces its current value).
- SCROLL: scroll the element identified by role + name into view, or scroll the page down if no target is given.
- WAIT: pause briefly while the page finishes updating.
- DONE: every part of the goal is achieved AND verified in the current snapshot.
- FAIL: the goal cannot be achieved (blocking error on the page, or every reasonable approach has failed).

Rules:
- role and name must come from an element in the CURRENT snapshot. Snapshot lines look like: - role "accessible name".
- If several elements share the same role and name, the FIRST one in the snapshot is used. To target a later one, first navigate somewhere it is unique (e.g. open the item's own page).
- Never repeat an action that already failed; choose a different element or approach.
- Do not re-fill a field whose snapshot value is already correct.
- Answer DONE only when the current snapshot shows evidence that the goal is satisfied, and cite that evidence in reasoning.`;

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
 * Runs observe -> decide -> act until the model says DONE/FAIL or the step
 * budget runs out. Bad locators and invalid model replies are recorded as
 * failed steps and shown to the model on the next turn instead of crashing.
 * Each step is saved to Supabase (row in test_steps + PNG in Storage) under
 * `runId` as soon as it finishes, so a live dashboard can follow along and a
 * crash mid-run still leaves every completed step on record.
 */
export async function runAgentLoop(
  page: Page,
  goal: string,
  errorBuffer: CapturedError[],
  runId: string,
): Promise<AgentRunResult> {
  const steps: StepRecord[] = [];

  for (let step = 1; step <= MAX_STEPS; step++) {
    const url = page.url();
    const snapshot = await captureSnapshot(page);
    // What the model should know about: errors from the previous step, or,
    // on step 1, whatever the initial page load produced (still in the buffer).
    const recentErrors = step === 1 ? [...errorBuffer] : steps[steps.length - 1].browserErrors;

    let action: AgentAction | null = null;
    let error: string | undefined;
    try {
      action = await decideNextAction({ goal, url, snapshot, steps, browserErrors: recentErrors, step });
    } catch (err) {
      // Gemini's constrained decoding makes this rare, but if a reply ever
      // fails Zod validation we spend one step on it rather than crash the run.
      // Anything else (bad API key, network down after retries) is fatal.
      if (!NoObjectGeneratedError.isInstance(err)) throw err;
      error = `Invalid model reply: ${shortError(err)}`;
    }

    if (action) {
      try {
        await executeAction(page, action);
      } catch (err) {
        error = shortError(err);
      }
    }

    const isTerminal = action?.action === "DONE" || action?.action === "FAIL";
    if (!isTerminal) await waitForPageToSettle(page);

    const record: StepRecord = {
      step,
      url,
      action,
      ok: error === undefined,
      error,
      // Drain AFTER the action has settled: splice(0) empties the shared
      // buffer, so this step owns exactly the errors its action caused.
      browserErrors: errorBuffer.splice(0),
    };
    steps.push(record);
    logStep(record);
    await persistStep(page, runId, record);

    if (action?.action === "DONE" || action?.action === "FAIL") {
      return { status: action.action, steps };
    }
  }

  return { status: "MAX_STEPS", steps };
}

/** One-line human-readable outcome, stored in test_runs.summary. */
export function summarizeRun(result: AgentRunResult): string {
  const failedSteps = result.steps.filter((s) => !s.ok).length;
  const counts = `${result.steps.length} steps (${failedSteps} failed)`;
  if (result.status === "MAX_STEPS") {
    return `Step budget of ${MAX_STEPS} exhausted without reaching the goal after ${counts}.`;
  }
  // On DONE/FAIL the model's final reasoning is the most useful explanation
  // (it is asked to cite the evidence for DONE).
  const last = result.steps[result.steps.length - 1];
  return `${result.status} after ${counts}: ${last.action?.reasoning ?? ""}`.trim();
}

/**
 * Screenshot -> Storage, then the step row -> Postgres. The screenshot is
 * taken after the page settled, so the replay shows the RESULT of the action.
 * Upload happens first so the row is written with its screenshot_url already
 * set: a step never appears in the DB pointing at a missing image.
 */
async function persistStep(page: Page, runId: string, record: StepRecord): Promise<void> {
  // Viewport-only (not fullPage): keeps each PNG small and fast to upload,
  // and matches what the agent was "looking at".
  const png = await page.screenshot();
  const screenshotUrl = await uploadStepScreenshot(runId, record.step, png);

  const errors: StepError[] = [...record.browserErrors];
  if (record.error) errors.push({ kind: "action", message: record.error });

  await insertTestStep({
    run_id: runId,
    step_number: record.step,
    // A step whose model reply failed validation has no action; we still
    // save it so the replay shows the wasted step and its error.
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
  // We use ariaSnapshot() instead of page.content() because raw HTML is huge
  // and noisy (scripts, styles, tracking attributes, wrapper divs), which wastes
  // LLM tokens and hides what matters. The ARIA tree is a compact, semantic view
  // of what a user can actually see and interact with (roles + accessible names),
  // and those same roles/names map directly to stable Playwright locators like
  // getByRole("button", { name: "Login" }) for the exported .spec.ts script.
  const snapshot = await page.locator("body").ariaSnapshot();
  if (snapshot.length <= MAX_SNAPSHOT_CHARS) return snapshot;
  return `${snapshot.slice(0, MAX_SNAPSHOT_CHARS)}\n... [snapshot truncated]`;
}

async function decideNextAction(input: {
  goal: string;
  url: string;
  snapshot: string;
  steps: StepRecord[];
  browserErrors: CapturedError[];
  step: number;
}): Promise<AgentAction> {
  const { output } = await generateText({
    model: google(process.env.GEMINI_MODEL ?? "gemini-4-hydrogen"),
    // Output.object() + Zod: without it the model answers in free text
    // ("Sure! I'll click the login button...") that we'd have to regex-parse,
    // and a hallucinated shape would reach Playwright as garbage. Here the JSON
    // schema is sent to Gemini to constrain decoding, and the reply is validated
    // by Zod: `output` is a fully typed AgentAction, or the SDK throws
    // NoObjectGeneratedError. Never a half-valid object mid-browser-run.
    output: Output.object({ schema: AgentActionSchema }),
    instructions: INSTRUCTIONS,
    prompt: buildPrompt(input),
    // A hung request must not freeze the run (and the open browser) forever.
    timeout: 60_000,
  });
  return output;
}

function buildPrompt(input: {
  goal: string;
  url: string;
  snapshot: string;
  steps: StepRecord[];
  browserErrors: CapturedError[];
  step: number;
}): string {
  // Compact one-line-per-step history: enough for the model to avoid repeating
  // failed actions, far cheaper than resending old snapshots.
  const history = input.steps.length
    ? input.steps
        .map((s) => {
          const what = s.action ? describeAction(s.action) : "(invalid reply)";
          return `${s.step}. ${what} -> ${s.ok ? "ok" : `FAILED: ${s.error}`}`;
        })
        .join("\n")
    : "(none yet)";

  const errors = input.browserErrors.length
    ? input.browserErrors.map((e) => `- [${e.kind}] ${e.message}`).join("\n")
    : "(none)";

  return [
    `GOAL: ${input.goal}`,
    `CURRENT URL: ${input.url}`,
    `STEP: ${input.step} of ${MAX_STEPS}`,
    `PREVIOUS STEPS:\n${history}`,
    `BROWSER ERRORS DURING THE PREVIOUS STEP (OR INITIAL PAGE LOAD):\n${errors}`,
    `CURRENT ARIA SNAPSHOT:\n${input.snapshot}`,
  ].join("\n\n");
}

async function executeAction(page: Page, action: AgentAction): Promise<void> {
  switch (action.action) {
    case "CLICK":
      await locateTarget(page, action).click({ timeout: ACTION_TIMEOUT_MS });
      return;
    case "TYPE":
      if (action.text === undefined) throw new Error("TYPE requires `text`.");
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
  // briefly so the next snapshot shows the result of this action.
  await page.waitForLoadState("load", { timeout: ACTION_TIMEOUT_MS }).catch(() => {});
  await page.waitForTimeout(500);
}

function describeAction(a: AgentAction): string {
  let out = a.action;
  if (a.role) out += ` ${a.role}`;
  if (a.name) out += ` "${a.name}"`;
  if (a.text !== undefined) out += ` text=${JSON.stringify(a.text)}`;
  return out;
}

// Playwright errors include a multi-line call log; the first line is enough
// for the model and keeps the prompt small.
function shortError(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  return message.split("\n")[0].slice(0, 300);
}

function logStep(s: StepRecord): void {
  const what = s.action ? describeAction(s.action) : "(invalid reply)";
  console.log(`\n[step ${s.step}/${MAX_STEPS}] ${what} ${s.ok ? "✓" : "✗"}`);
  if (s.action) console.log(`  reasoning: ${s.action.reasoning}`);
  if (s.error) console.log(`  error: ${s.error}`);
  for (const e of s.browserErrors) console.log(`  browser error during this step: [${e.kind}] ${e.message}`);
}
