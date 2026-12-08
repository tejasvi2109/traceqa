// Stage 4: executes one test run inside the Next.js server process, after the
// API route has already answered the browser (see POST /api/runs).
import { chromium, type Browser, type Page } from "playwright";
import { collectBrowserErrors, runAgentLoop, summarizeRun, type CapturedError } from "./agent-loop";
import { finishTestRun } from "./supabase";
import { isPublicHostname } from "./url-guard";

// Every run owns a whole Chromium process (roughly 150-300 MB of RAM, more on
// heavy pages). Without a cap, a burst of submissions launches N browsers at
// once and the container gets OOM-killed, taking every in-flight run with it.
// The project deliberately has no Redis/BullMQ queue, so this is a plain
// counter in this single Node process: requests over the limit get HTTP 429
// right away instead of waiting in an invisible queue.
export const MAX_CONCURRENT_RUNS = 2;
let activeRuns = 0;

/** Claims a browser slot; false means the server is at capacity. */
export function tryReserveRunSlot(): boolean {
  if (activeRuns >= MAX_CONCURRENT_RUNS) return false;
  // Check-and-increment runs synchronously (no await in between), so two
  // simultaneous requests can never both take the last slot.
  activeRuns++;
  return true;
}

export function releaseRunSlot(): void {
  activeRuns = Math.max(0, activeRuns - 1);
}

/**
 * Launches headless Chromium, runs the agent loop, and records the final
 * status. Never throws: any crash marks the run FAILED, because nobody is
 * awaiting this promise and an unhandled error would leave the run stuck at
 * RUNNING in the dashboard forever.
 */
export async function executeTestRun(runId: string, targetUrl: string, goal: string): Promise<void> {
  let browser: Browser | undefined;
  try {
    // One browser per run (rather than one shared browser) means a page that
    // crashes or leaks memory can only take down its own run.
    browser = await chromium.launch({ headless: true });
    // page.route() cannot see requests a service worker makes, so service
    // workers are blocked to keep every request behind the SSRF guard below.
    const context = await browser.newContext({ serviceWorkers: "block" });
    const page = await context.newPage();
    const errors = collectBrowserErrors(page); // before goto(), see agent-loop.ts
    await blockPrivateNetworkRequests(page, errors);
    await page.goto(targetUrl, { waitUntil: "load" });

    const result = await runAgentLoop(page, goal, errors, runId);
    // Only an explicit DONE counts as a pass; FAIL and an exhausted step
    // budget both mean the goal was not verified.
    await finishTestRun(runId, result.status === "DONE" ? "PASSED" : "FAILED", summarizeRun(result));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`Run ${runId} crashed:`, err);
    await finishTestRun(runId, "FAILED", `Run crashed: ${message.split("\n")[0]}`).catch((dbErr) =>
      console.error(`Could not mark run ${runId} as FAILED:`, dbErr),
    );
  } finally {
    // Always close, even on failure, so no orphaned Chromium keeps its RAM.
    await browser?.close().catch(() => {});
  }
}

/**
 * Second SSRF layer. The API checks the submitted URL, but the agent is an
 * LLM reading untrusted pages: a malicious site can embed an <iframe> of
 * http://169.254.169.254/ or trick the agent into clicking an internal link,
 * and the screenshot would capture the response. So every request the page
 * makes is checked too, and private destinations are aborted.
 *
 * Known gaps, to be closed by network egress rules at deployment: Playwright
 * only routes the FIRST hop of an HTTP redirect, WebSockets are not routed,
 * and a DNS answer can change between our lookup and Chromium's (rebinding).
 */
async function blockPrivateNetworkRequests(page: Page, errorBuffer: CapturedError[]): Promise<void> {
  // One DNS check per hostname per run, not one per request.
  const verdicts = new Map<string, Promise<boolean>>();

  await page.route("**/*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    // Only http(s) requests leave the browser; data:/blob: are in-memory.
    if (url.protocol !== "http:" && url.protocol !== "https:") return route.continue();

    let verdict = verdicts.get(url.hostname);
    if (!verdict) {
      verdict = isPublicHostname(url.hostname);
      verdicts.set(url.hostname, verdict);
    }
    if (await verdict) return route.continue();

    // Recorded on the current step like any network error, so the replay
    // (and the agent's next prompt) shows exactly what was blocked.
    errorBuffer.push({ kind: "network", message: `Blocked private-network request: ${request.method()} ${url.href}` });
    return route.abort("blockedbyclient");
  });
}
