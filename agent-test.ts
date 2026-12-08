// Stage 3: autonomous agent smoke test (Gemini decides, Playwright acts),
// persisted to Supabase: a test_runs row, one test_steps row + PNG per step.
// Run with: npx tsx agent-test.ts [url] [goal]

// Must be the first import so GOOGLE_GENERATIVE_AI_API_KEY and the SUPABASE_*
// variables from .env are in process.env before anything reads them.
import "dotenv/config";
import { chromium } from "playwright";
import { collectBrowserErrors, runAgentLoop, summarizeRun } from "./src/lib/agent-loop";
import { createTestRun, finishTestRun } from "./src/lib/supabase";

const TARGET_URL = process.argv[2] ?? "https://www.saucedemo.com";
const GOAL =
  process.argv[3] ??
  "Log in using standard_user and secret_sauce, add the Sauce Labs Backpack to the cart, and verify the cart badge shows 1";

async function main(): Promise<void> {
  // Fail before launching Chromium rather than on the first LLM call.
  if (!process.env.GOOGLE_GENERATIVE_AI_API_KEY) {
    throw new Error("GOOGLE_GENERATIVE_AI_API_KEY is not set. Add it to .env.");
  }

  // Create the run row before the browser starts, so even a failed page load
  // is recorded as a FAILED run instead of leaving no trace at all. This also
  // checks the Supabase credentials before we spend anything on Chromium/LLM.
  const runId = await createTestRun(TARGET_URL, GOAL);
  console.log(`Run:    ${runId}\nTarget: ${TARGET_URL}\nGoal:   ${GOAL}`);

  // headless: false so we can watch the agent drive the browser locally.
  const browser = await chromium.launch({ headless: false });

  try {
    const page = await browser.newPage();
    const errors = collectBrowserErrors(page); // before goto(), see agent-loop.ts
    await page.goto(TARGET_URL, { waitUntil: "load" });

    const result = await runAgentLoop(page, GOAL, errors, runId);
    const summary = summarizeRun(result);
    // Only an explicit DONE counts as a pass; FAIL and an exhausted step
    // budget both mean the goal was not verified.
    await finishTestRun(runId, result.status === "DONE" ? "PASSED" : "FAILED", summary);
    console.log(`\n=== ${result.status === "DONE" ? "PASSED" : "FAILED"}: ${summary} ===`);

    // Hold the final state on screen for a moment before closing the window.
    await page.waitForTimeout(3_000);
    process.exitCode = result.status === "DONE" ? 0 : 1;
  } catch (err) {
    // Any crash (navigation failure, LLM API error, DB write error) must not
    // leave the run stuck at RUNNING forever in the dashboard.
    const message = err instanceof Error ? err.message : String(err);
    await finishTestRun(runId, "FAILED", `Run crashed: ${message.split("\n")[0]}`).catch((dbErr) =>
      console.error("Could not mark run as FAILED:", dbErr),
    );
    throw err;
  } finally {
    // Always close the browser, even on failure, so no orphaned Chromium
    // processes are left behind consuming memory.
    await browser.close();
  }
}

main().catch((err) => {
  console.error("agent-test failed:", err);
  process.exit(1);
});
