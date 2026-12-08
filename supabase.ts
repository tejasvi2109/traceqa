// Stage 3: persistence helpers. Every DB / Storage call the worker makes lives
// here, as plain functions, so the agent loop never touches the Supabase client.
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
