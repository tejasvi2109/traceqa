import { after, NextResponse } from "next/server";
import { z } from "zod";
import { createTestRun, listTestRuns } from "@/lib/supabase";
import { checkTargetUrl } from "@/lib/url-guard";
import { executeTestRun, MAX_CONCURRENT_RUNS, releaseRunSlot, tryReserveRunSlot } from "@/lib/run-worker";

// Playwright spawns a Chromium child process: it needs the full Node.js
// runtime, not the Edge runtime (no child processes, no file system).
export const runtime = "nodejs";
// Never prerender or cache: the run list changes constantly, and a build-time
// render would query Supabase during `next build`.
export const dynamic = "force-dynamic";

const CreateRunSchema = z.object({
  targetUrl: z.url({ protocol: /^https?$/, error: "Target URL must be a valid http:// or https:// URL." }),
  goal: z
    .string({ error: "Goal is required." })
    .trim()
    .min(10, "Describe the goal in at least 10 characters.")
    // The goal is pasted into every LLM prompt of the run, so cap its size.
    .max(2000, "Keep the goal under 2000 characters."),
});

/** GET /api/runs: most recent runs first, with step counts. */
export async function GET() {
  try {
    const runs = await listTestRuns();
    return NextResponse.json({ runs }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    console.error("GET /api/runs failed:", err);
    return NextResponse.json({ error: "Could not load test runs." }, { status: 500 });
  }
}

/**
 * POST /api/runs: validates { targetUrl, goal }, records a RUNNING run, and
 * answers 202 { runId } immediately. The browser work happens after the
 * response, so the dashboard can redirect to the live replay at once.
 */
export async function POST(request: Request) {
  const body: unknown = await request.json().catch(() => null);
  if (typeof body !== "object" || body === null) {
    return NextResponse.json({ error: 'Send a JSON body: { "targetUrl": "...", "goal": "..." }.' }, { status: 400 });
  }
  const parsed = CreateRunSchema.safeParse(body);
  if (!parsed.success) {
    const message = parsed.error.issues.map((issue) => issue.message).join(" ");
    return NextResponse.json({ error: message }, { status: 400 });
  }
  const { targetUrl, goal } = parsed.data;

  // SSRF check: resolve the hostname and refuse private/internal addresses
  // before a server-side browser is ever pointed at it (see url-guard.ts).
  const urlProblem = await checkTargetUrl(targetUrl);
  if (urlProblem) return NextResponse.json({ error: urlProblem }, { status: 400 });

  // Fail fast with a clear message instead of creating a run that crashes
  // on its first LLM call.
  if (!process.env.GOOGLE_GENERATIVE_AI_API_KEY) {
    return NextResponse.json({ error: "Server is missing GOOGLE_GENERATIVE_AI_API_KEY." }, { status: 500 });
  }

  // Reserve the browser slot BEFORE inserting the row, so a rejected request
  // never leaves a run stuck at RUNNING that nothing will ever execute.
  if (!tryReserveRunSlot()) {
    return NextResponse.json(
      { error: `${MAX_CONCURRENT_RUNS} runs are already in progress. Try again when one finishes.` },
      { status: 429, headers: { "Retry-After": "30" } },
    );
  }

  let runId: string;
  try {
    runId = await createTestRun(targetUrl, goal);
  } catch (err) {
    releaseRunSlot();
    console.error("POST /api/runs could not create the run:", err);
    return NextResponse.json({ error: "Could not create the test run." }, { status: 500 });
  }

  // after() runs the callback once the response has been sent. A run takes
  // minutes; holding the HTTP request open that long would hit proxy/browser
  // timeouts, and the replay page streams progress from Supabase anyway. This
  // relies on a long-lived Node server (our Docker deployment), where the
  // process keeps running after the response; executeTestRun never throws.
  after(async () => {
    try {
      await executeTestRun(runId, targetUrl, goal);
    } finally {
      releaseRunSlot();
    }
  });

  // 202 Accepted: the request is valid and the work has started, not finished.
  return NextResponse.json({ runId }, { status: 202, headers: { Location: `/api/runs/${runId}` } });
}
