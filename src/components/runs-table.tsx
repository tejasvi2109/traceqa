"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ChevronRight, ListOrdered } from "lucide-react";
import { RunStatusBadge } from "@/components/badges";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatTimeAgo } from "@/lib/utils";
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

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-lg">
          <ListOrdered className="size-4 text-muted-foreground" />
          Test Runs
        </CardTitle>
        <CardDescription>Live-updating. Click a run to open its step-by-step replay.</CardDescription>
      </CardHeader>
      <CardContent>
        {error && <p className="mb-3 text-sm text-red-400">{error}</p>}
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead className="w-28">Status</TableHead>
              <TableHead>Goal</TableHead>
              <TableHead className="hidden md:table-cell">Target</TableHead>
              <TableHead className="w-16 text-right">Steps</TableHead>
              <TableHead className="w-28 text-right">Started</TableHead>
              <TableHead className="w-8" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {runs === null &&
              Array.from({ length: 3 }, (_, i) => (
                <TableRow key={i}>
                  <TableCell colSpan={6}>
                    <Skeleton className="h-6 w-full" />
                  </TableCell>
                </TableRow>
              ))}

            {runs?.length === 0 && (
              <TableRow className="hover:bg-transparent">
                <TableCell colSpan={6} className="py-10 text-center text-muted-foreground">
                  No test runs yet. Launch your first one above.
                </TableCell>
              </TableRow>
            )}

            {runs?.map((run) => (
              // `relative` + the link's after:inset-0 overlay makes the whole
              // row clickable while keeping a real <a> (middle-click, new tab).
              <TableRow key={run.id} className="relative cursor-pointer">
                <TableCell>
                  <RunStatusBadge status={run.status} />
                </TableCell>
                <TableCell className="max-w-0 w-full">
                  <Link
                    href={`/runs/${run.id}`}
                    className="block truncate font-medium after:absolute after:inset-0 after:content-['']"
                    title={run.goal}
                  >
                    {run.goal}
                  </Link>
                </TableCell>
                <TableCell className="hidden max-w-56 truncate font-mono text-xs text-muted-foreground md:table-cell">
                  <span title={run.target_url}>{hostOf(run.target_url)}</span>
                </TableCell>
                <TableCell className="text-right tabular-nums">{run.step_count}</TableCell>
                <TableCell className="text-right text-muted-foreground">
                  <time dateTime={run.created_at} title={new Date(run.created_at).toLocaleString()}>
                    {formatTimeAgo(run.created_at)}
                  </time>
                </TableCell>
                <TableCell>
                  <ChevronRight className="size-4 text-muted-foreground" />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}
