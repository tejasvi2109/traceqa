// Stage 3: persistence helpers. Every DB / Storage call the worker makes lives
// here, as plain functions, so the agent loop never touches the Supabase client.
// Stage 4: read helpers for the dashboard API routes.
//
// SERVER-ONLY: this module holds the service role key. Client components may
// only `import type` from it (types are erased at compile time). We don't use
// the `server-only` package here because the plain-Node CLI (agent-test.ts)
// also imports this file, and that package throws outside a React Server
// Components build.
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

const SCREENSHOT_BUCKET = "step-artifacts";

export type RunStatus = "RUNNING" | "PASSED" | "FAILED";

// What we store in test_steps.errors: browser errors plus, if the action
// itself threw (e.g. locator timeout), that Playwright error as kind "action".
export interface StepError {
  kind: "console" | "pageerror" | "network" | "action";
  message: string;
}

export interface TestStepInsert {
  run_id: string;
  step_number: number;
  action: string;
  role: string | null;
  name: string | null;
  input_text: string | null;
  reasoning: string;
  screenshot_url: string | null;
  errors: StepError[];
}

// Row shapes as read back from Postgres (see supabase/schema.sql).
export interface TestRun {
  id: string;
  target_url: string;
  goal: string;
  status: RunStatus;
  summary: string | null;
  created_at: string;
}

export interface TestRunListItem extends TestRun {
  step_count: number;
}

export interface TestStep extends TestStepInsert {
  id: string;
  created_at: string;
}

const RUN_COLUMNS = "id, target_url, goal, status, summary, created_at";

let client: SupabaseClient | null = null;

// Created lazily (on first use, not at import time) so that dotenv has already
// loaded .env, and so a missing variable fails with a clear message.
function getSupabase(): SupabaseClient {
  if (client) return client;

  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    throw new Error("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set. Add them to .env.");
  }

  // The service role key bypasses Row Level Security, which is why the tables
  // can have RLS on with no policies. It must only ever be used server-side
  // (this worker, later Next.js server code), never shipped to the browser.
  client = createClient(url, key, {
    // This is a backend worker with no logged-in user: don't try to persist
    // or refresh an auth session.
    auth: { persistSession: false, autoRefreshToken: false },
  });
  return client;
}

/** Inserts a test_runs row with status RUNNING and returns its id. */
export async function createTestRun(targetUrl: string, goal: string): Promise<string> {
  const { data, error } = await getSupabase()
    .from("test_runs")
    .insert({ target_url: targetUrl, goal, status: "RUNNING" })
    .select("id")
    .single();
  // supabase-js returns errors instead of throwing them; we throw so a failed
  // write can never be silently ignored.
  if (error) throw new Error(`Failed to create test run: ${error.message}`);
  return data.id as string;
}

/**
 * Uploads a step's PNG to step-artifacts/{runId}/step-{n}.png and returns its
 * public URL. Screenshots go to Storage, not Postgres: binary blobs in table
 * rows bloat the database and every query; a URL in the row is enough.
 */
export async function uploadStepScreenshot(runId: string, stepNumber: number, png: Buffer): Promise<string> {
  const path = `${runId}/step-${stepNumber}.png`;
  const bucket = getSupabase().storage.from(SCREENSHOT_BUCKET);

  const { error } = await bucket.upload(path, png, {
    contentType: "image/png",
    // Overwrite rather than fail if this exact path already exists.
    upsert: true,
  });
  if (error) throw new Error(`Failed to upload screenshot ${path}: ${error.message}`);

  // getPublicUrl only builds the URL string (no network call); it works
  // because the bucket is public.
  return bucket.getPublicUrl(path).data.publicUrl;
}

export async function insertTestStep(step: TestStepInsert): Promise<void> {
  const { error } = await getSupabase().from("test_steps").insert(step);
  if (error) throw new Error(`Failed to save step ${step.step_number}: ${error.message}`);
}

export async function finishTestRun(runId: string, status: RunStatus, summary: string): Promise<void> {
  const { error } = await getSupabase().from("test_runs").update({ status, summary }).eq("id", runId);
  if (error) throw new Error(`Failed to finish test run ${runId}: ${error.message}`);
}

/** Most recent runs first, each with its number of recorded steps. */
export async function listTestRuns(limit = 50): Promise<TestRunListItem[]> {
  // `test_steps(count)` asks PostgREST to count the related rows inside the
  // same query (via the run_id foreign key), so the list needs one round trip
  // instead of one extra count query per run (the classic N+1 problem).
  const { data, error } = await getSupabase()
    .from("test_runs")
    .select(`${RUN_COLUMNS}, test_steps(count)`)
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) throw new Error(`Failed to list test runs: ${error.message}`);

  return data.map(({ test_steps, ...run }) => ({
    ...(run as TestRun),
    step_count: (test_steps as unknown as { count: number }[])[0]?.count ?? 0,
  }));
}

/** One run plus its steps in execution order, or null if the id is unknown. */
export async function getTestRunWithSteps(
  runId: string,
): Promise<{ run: TestRun; steps: TestStep[] } | null> {
  const supabase = getSupabase();
  // Two independent queries in parallel: one round trip of latency, and each
  // stays a simple, readable query.
  const [runResult, stepsResult] = await Promise.all([
    supabase.from("test_runs").select(RUN_COLUMNS).eq("id", runId).maybeSingle(),
    supabase.from("test_steps").select("*").eq("run_id", runId).order("step_number", { ascending: true }),
  ]);
  if (runResult.error) throw new Error(`Failed to load test run ${runId}: ${runResult.error.message}`);
  if (stepsResult.error) throw new Error(`Failed to load steps of run ${runId}: ${stepsResult.error.message}`);
  if (!runResult.data) return null;

  return { run: runResult.data as TestRun, steps: stepsResult.data as TestStep[] };
}
