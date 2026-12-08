import { NewRunForm } from "@/components/new-run-form";
import { RunsTable } from "@/components/runs-table";

// A static server-rendered shell: the form and the live table are client
// components that talk to /api/runs, so the UI has exactly one data path
// (the JSON API) and nothing touches the database at build time.
export default function HomePage() {
  return (
    <div className="space-y-8">
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">Autonomous QA runs</h1>
        <p className="text-sm text-muted-foreground">
          Point the agent at a URL, describe what should work, and watch it test the site live. Every run exports
          a deterministic Playwright script.
        </p>
      </div>
      <NewRunForm />
      <RunsTable />
    </div>
  );
}
