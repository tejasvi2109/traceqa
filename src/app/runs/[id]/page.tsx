import { RunReplay } from "@/components/run-replay";

// Server component: only unwraps the route param (a Promise since Next 15)
// and hands it to the client-side replay, which polls /api/runs/[id].
export default async function RunPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <RunReplay runId={id} />;
}
