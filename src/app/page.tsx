import { NewRunForm } from "@/components/new-run-form";
import { RunsTable } from "@/components/runs-table";

// A static server-rendered shell: the form and the live table are client
// components that talk to /api/runs, so the UI has exactly one data path
// (the JSON API) and nothing touches the database at build time.
export default function HomePage() {
  return (
    <div className="mx-auto w-full max-w-6xl space-y-4 px-4 py-5 sm:px-6">
      <NewRunForm />
      <RunsTable />
    </div>
  );
}
