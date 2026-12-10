"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { RunStatusBadge } from "@/components/badges";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { cn, formatTimeAgo } from "@/lib/utils";
// Type-only import: erased at compile time, so the server-only Supabase
// client (and its service role key) never reaches the browser bundle.
import type { TestRunListItem } from "@/lib/supabase";

// Poll fast while something is running so status flips show up quickly,
// slowly otherwise just to pick up runs started from other tabs.
const ACTIVE_POLL_MS = 2_000;
const IDLE_POLL_MS = 10_000;

export function RunsTable() {
  const [runs, setRuns] = useState<TestRunListItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    // setTimeout chain instead of setInterval: the next request is only
    // scheduled after the previous one finished, so slow responses can never
    // pile up overlapping requests.
    async function poll() {
      let anyRunning = false;
      try {
        const res = await fetch("/api/runs", { cache: "no-store" });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const body = (await res.json()) as { runs: TestRunListItem[] };
        if (cancelled) return;
        setRuns(body.runs);
        setError(null);
        anyRunning = body.runs.some((run) => run.status === "RUNNING");
      } catch {
        if (!cancelled) setError("Could not load test runs. Retrying...");
      }
      if (!cancelled) timer = setTimeout(poll, anyRunning ? ACTIVE_POLL_MS : IDLE_POLL_MS);
    }

    poll();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, []);

  const anyRunning = runs?.some((run) => run.status === "RUNNING") ?? false;

  return (
    <section aria-labelledby="runs-title" className="overflow-hidden rounded-md border border-hairline bg-panel">
      <div className="flex items-center gap-2 border-b border-hairline px-4 py-2.5">
        <h2 id="runs-title" className="text-sm font-semibold text-ink">
          Runs
        </h2>
        {runs && (
          <span className="rounded-md border border-hairline bg-canvas px-1.5 font-mono text-[11px] leading-4 text-ink-muted tabular-nums">
            {runs.length}
          </span>
        )}
        <span className="ml-auto flex items-center gap-1.5 text-xs text-ink-muted">
          <span
            aria-hidden
            className={cn("size-1.5 rounded-full", anyRunning ? "animate-pulse bg-[#D97706]" : "bg-[#A8A29E]")}
          />
          {anyRunning ? `Live: refreshing every ${ACTIVE_POLL_MS / 1000}s` : "Auto-refresh"}
        </span>
      </div>

      {error && (
        <p role="alert" className="border-b border-hairline bg-[#FEF2F2] px-4 py-2 text-xs font-medium text-[#B91C1C]">
          {error}
        </p>
      )}

      <Table className="text-[13px]">
        <TableHeader>
          <TableRow className="border-hairline bg-[#FAF9F6] hover:bg-[#FAF9F6]">
            <TableHead className={cn(TH, "w-[7.5rem] pl-4")}>Status</TableHead>
            <TableHead className={TH}>Goal</TableHead>
            <TableHead className={cn(TH, "hidden md:table-cell")}>Target</TableHead>
            <TableHead className={cn(TH, "hidden w-16 text-right sm:table-cell")}>Steps</TableHead>
            <TableHead className={cn(TH, "w-24 text-right sm:w-28")}>Started</TableHead>
            <TableHead className={cn(TH, "w-10 pr-4")}>
              <span className="sr-only">Open</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {runs === null &&
            Array.from({ length: 4 }, (_, i) => (
              <TableRow key={i} className="border-hairline hover:bg-transparent">
                <TableCell colSpan={6} className="px-4 py-3">
                  <Skeleton className="h-5 w-full" />
                </TableCell>
              </TableRow>
            ))}

          {runs?.length === 0 && (
            <TableRow className="hover:bg-transparent">
              <TableCell colSpan={6} className="px-4 py-12 text-center text-ink-muted">
                No test runs yet. Enter a URL and a goal above, then press Run Test.
              </TableCell>
            </TableRow>
          )}

          {runs?.map((run) => (
            // `relative` + the link's after:inset-0 overlay makes the whole
            // row clickable while keeping a real <a> (middle-click, new tab).
            <TableRow
              key={run.id}
              className="group relative h-11 cursor-pointer border-hairline hover:bg-hover has-[a:focus-visible]:bg-brand-tint"
            >
              <TableCell className="pl-4">
                <RunStatusBadge status={run.status} />
              </TableCell>
              <TableCell className="w-full max-w-0">
                <Link
                  href={`/runs/${run.id}`}
                  className="block truncate font-medium text-ink outline-none after:absolute after:inset-0 after:content-[''] focus-visible:after:ring-2 focus-visible:after:ring-brand focus-visible:after:ring-inset"
                  title={run.goal}
                >
                  {run.goal}
                </Link>
              </TableCell>
              <TableCell className="hidden max-w-56 truncate font-mono text-xs text-ink-muted md:table-cell">
                <span title={run.target_url}>{hostOf(run.target_url)}</span>
              </TableCell>
              <TableCell className="hidden text-right font-mono text-xs text-ink tabular-nums sm:table-cell">
                {run.step_count}
              </TableCell>
              <TableCell className="text-right font-mono text-xs text-ink-muted tabular-nums">
                <time dateTime={run.created_at} title={new Date(run.created_at).toLocaleString()}>
                  {formatTimeAgo(run.created_at)}
                </time>
              </TableCell>
              <TableCell className="pr-4">
                <ChevronRight className="size-4 text-[#A8A29E] transition-transform group-hover:translate-x-0.5 group-hover:text-ink-muted" />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </section>
  );
}

// Dense, quiet column headers: small caps-style labels in the secondary ink.
const TH = "h-8 px-3 text-[11px] font-medium tracking-wider text-ink-muted uppercase";

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}
