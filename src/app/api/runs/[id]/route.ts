import { NextResponse } from "next/server";
import { z } from "zod";
import { generateSpec } from "@/lib/export-spec";
import { getTestRunWithSteps } from "@/lib/supabase";

export const runtime = "nodejs";
// Polled every 2s by the replay page while a run is live: never cache.
export const dynamic = "force-dynamic";

/** GET /api/runs/[id]: the run, its ordered steps, and the exported .spec.ts. */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  // Reject non-UUIDs here: Postgres would otherwise fail the query with
  // "invalid input syntax for type uuid", which reads as a server error
  // rather than the 404 it really is.
  if (!z.uuid().safeParse(id).success) {
    return NextResponse.json({ error: "Test run not found." }, { status: 404 });
  }

  try {
    const result = await getTestRunWithSteps(id);
    if (!result) return NextResponse.json({ error: "Test run not found." }, { status: 404 });

    // Generated on read rather than stored: the steps are the source of
    // truth, and the generator is deterministic, so this is always in sync.
    const spec = generateSpec(result.run, result.steps);
    return NextResponse.json({ ...result, spec }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    console.error(`GET /api/runs/${id} failed:`, err);
    return NextResponse.json({ error: "Could not load the test run." }, { status: 500 });
  }
}
