"use client";

import { useEffect, useRef, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import {
  ArrowLeft,
  Bug,
  ChevronLeft,
  ChevronRight,
  CircleCheck,
  Clock,
  Crosshair,
  ExternalLink,
  Globe,
  ImageOff,
  Keyboard,
  LoaderCircle,
  Radio,
  Sparkles,
  TriangleExclamationPoint,
} from "lucide-react";
import { ActionBadge, RunStatusBadge } from "@/components/badges";
import { ExportSpecDialog } from "@/components/export-spec-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { cn, formatTimeAgo } from "@/lib/utils";
// Type-only: the server-only Supabase module never ships to the browser.
import type { StepError, TestRun, TestStep } from "@/lib/supabase";

interface RunDetail {
  run: TestRun;
  steps: TestStep[];
  spec: string;
}

// Polling instead of WebSockets/Supabase Realtime: the worker writes each
// step to Postgres as it completes, so re-reading every 2s shows progress
// with zero extra infrastructure, and it stops as soon as the run finishes.
const POLL_MS = 2_000;

export function RunReplay({ runId }: { runId: string }) {
  const [data, setData] = useState<RunDetail | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [connectionError, setConnectionError] = useState(false);
  // null = live mode: always show the newest step. A number = the step the
  // user picked, which stays put while new steps keep arriving.
  const [pinnedStep, setPinnedStep] = useState<number | null>(null);
  const timelineRef = useRef<HTMLOListElement>(null);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    async function poll() {
      let keepPolling = true;
      try {
        const res = await fetch(`/api/runs/${runId}`, { cache: "no-store" });
        if (res.status === 404) {
          if (!cancelled) setNotFound(true);
          return;
        }
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const body = (await res.json()) as RunDetail;
        if (cancelled) return;
        setData(body);
        setConnectionError(false);
        keepPolling = body.run.status === "RUNNING";
      } catch {
        if (!cancelled) setConnectionError(true); // transient: keep retrying
      }
      if (!cancelled && keepPolling) timer = setTimeout(poll, POLL_MS);
    }

    poll();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [runId]);

  const steps = data?.steps ?? [];
  const selectedIndex =
    pinnedStep === null ? steps.length - 1 : Math.max(0, steps.findIndex((s) => s.step_number === pinnedStep));
  const selected: TestStep | undefined = steps[selectedIndex];

  function selectIndex(index: number) {
    if (index < 0 || index >= steps.length) return;
    // Picking the newest step resumes live mode.
    setPinnedStep(index === steps.length - 1 ? null : steps[index].step_number);
  }

  // Left/right arrow keys step through the replay.
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.target instanceof HTMLElement && event.target.closest("input, textarea, [role=dialog]")) return;
      if (event.key === "ArrowLeft") selectIndex(selectedIndex - 1);
      if (event.key === "ArrowRight") selectIndex(selectedIndex + 1);
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  // Keep the selected step visible in the timeline. Scrolls only the list
  // (not the window), so live updates never yank the page around.
  const selectedStepNumber = selected?.step_number;
  useEffect(() => {
    const list = timelineRef.current;
    const item = list?.querySelector<HTMLElement>(`[data-step="${selectedStepNumber}"]`);
    if (!list || !item) return;
    if (item.offsetTop < list.scrollTop) {
      list.scrollTo({ top: item.offsetTop, behavior: "smooth" });
    } else if (item.offsetTop + item.offsetHeight > list.scrollTop + list.clientHeight) {
      list.scrollTo({ top: item.offsetTop + item.offsetHeight - list.clientHeight, behavior: "smooth" });
    }
  }, [selectedStepNumber]);

  if (notFound) return <RunNotFound />;
  if (!data) return <ReplaySkeleton />;

  const { run, spec } = data;
  const isRunning = run.status === "RUNNING";
  const totalErrors = steps.reduce((sum, step) => sum + step.errors.length, 0);

  return (
    <div className="space-y-6">
      <Link href="/" className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="size-4" />
        All runs
      </Link>

      {/* Run header */}
      <Card>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="min-w-0 flex-1 space-y-2">
              <div className="flex flex-wrap items-center gap-3">
                <RunStatusBadge status={run.status} />
                {isRunning && (
                  <span className="flex items-center gap-1.5 text-xs text-sky-300">
                    <Radio className="size-3.5 animate-pulse" />
                    Live: updating every {POLL_MS / 1000}s
                  </span>
                )}
                {connectionError && <span className="text-xs text-red-400">Connection problem, retrying...</span>}
              </div>
              <h1 className="text-xl leading-snug font-semibold text-balance">{run.goal}</h1>
              <div className="flex flex-wrap gap-x-5 gap-y-1 text-sm text-muted-foreground">
                <a
                  href={run.target_url}
                  target="_blank"
                  rel="noreferrer"
                  className="flex min-w-0 items-center gap-1.5 font-mono hover:text-foreground"
                >
                  <Globe className="size-3.5 shrink-0" />
                  <span className="truncate">{run.target_url}</span>
                  <ExternalLink className="size-3 shrink-0" />
                </a>
                <span className="flex items-center gap-1.5">
                  <Clock className="size-3.5" />
                  Started{" "}
                  <time dateTime={run.created_at} title={new Date(run.created_at).toLocaleString()}>
                    {formatTimeAgo(run.created_at)}
                  </time>
                </span>
                <span className="tabular-nums">{plural(steps.length, "step")}</span>
                <span className={cn("flex items-center gap-1.5 tabular-nums", totalErrors > 0 && "text-red-300")}>
                  <Bug className="size-3.5" />
                  {plural(totalErrors, "error")} captured
                </span>
              </div>
            </div>
            <ExportSpecDialog spec={spec} runId={run.id} />
          </div>

          {run.summary && (
            <p
              className={cn(
                "rounded-lg border px-4 py-3 text-sm",
                run.status === "PASSED"
                  ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-200"
                  : "border-red-500/30 bg-red-500/10 text-red-200",
              )}
            >
              {run.summary}
            </p>
          )}
        </CardContent>
      </Card>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,340px)_minmax(0,1fr)]">
        {/* Timeline */}
        <Card className="lg:sticky lg:top-20 lg:self-start">
          <CardHeader>
            <CardTitle>Timeline</CardTitle>
            <CardAction className="flex items-center gap-1 text-xs text-muted-foreground">
              <Keyboard className="size-3.5" />
              &larr; &rarr;
            </CardAction>
          </CardHeader>
          <CardContent>
            {/* `relative` makes each item's offsetTop relative to this list. */}
            <ol ref={timelineRef} className="relative max-h-[50vh] space-y-1 overflow-y-auto lg:max-h-[calc(100vh-15rem)]">
              {steps.map((step, index) => (
                <li key={step.id} data-step={step.step_number}>
                  <button
                    type="button"
                    onClick={() => selectIndex(index)}
                    aria-current={index === selectedIndex ? "step" : undefined}
                    className={cn(
                      "flex w-full items-start gap-3 rounded-lg px-3 py-2 text-left transition-colors hover:bg-muted/60",
                      index === selectedIndex && "bg-muted ring-1 ring-border",
                    )}
                  >
                    <span className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full bg-background text-xs tabular-nums ring-1 ring-border">
                      {step.step_number}
                    </span>
                    <span className="min-w-0 flex-1 space-y-1">
                      <span className="flex items-center gap-2">
                        <ActionBadge action={step.action} />
                        {step.errors.length > 0 && (
                          <Badge className="gap-1 bg-red-500/15 text-red-300 ring-1 ring-red-500/30">
                            <Bug />
                            {step.errors.length}
                          </Badge>
                        )}
                      </span>
                      <span className="block truncate font-mono text-xs text-muted-foreground">
                        {describeStep(step)}
                      </span>
                    </span>
                  </button>
                </li>
              ))}
              {isRunning && (
                <li className="flex items-center gap-3 px-3 py-2 text-sm text-muted-foreground">
                  <LoaderCircle className="size-4 animate-spin text-sky-400" />
                  {steps.length === 0 ? "Launching Chromium..." : "Agent is choosing the next action..."}
                </li>
              )}
              {!isRunning && steps.length === 0 && (
                <li className="px-3 py-2 text-sm text-muted-foreground">No steps were recorded.</li>
              )}
            </ol>
          </CardContent>
        </Card>

        {/* Selected step */}
        {selected ? (
          <StepDetail
            step={selected}
            hasPrev={selectedIndex > 0}
            hasNext={selectedIndex < steps.length - 1}
            onPrev={() => selectIndex(selectedIndex - 1)}
            onNext={() => selectIndex(selectedIndex + 1)}
            live={isRunning && pinnedStep === null}
            onFollowLive={isRunning && pinnedStep !== null ? () => setPinnedStep(null) : undefined}
          />
        ) : (
          <Card>
            <CardContent className="flex aspect-video flex-col items-center justify-center gap-3 text-muted-foreground">
              {isRunning ? (
                <>
                  <LoaderCircle className="size-8 animate-spin text-sky-400" />
                  <p>Launching Chromium and loading the target page...</p>
                </>
              ) : (
                <>
                  <ImageOff className="size-8" />
                  <p>This run finished without recording any steps. See the summary above.</p>
                </>
              )}
            </CardContent>
          </Card>
        )}
      </div>
    </div>
  );
}

function StepDetail(props: {
  step: TestStep;
  hasPrev: boolean;
  hasNext: boolean;
  onPrev: () => void;
  onNext: () => void;
  live: boolean;
  onFollowLive?: () => void;
}) {
  const { step } = props;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          Step {step.step_number}
          <ActionBadge action={step.action} />
          {props.live && (
            <span className="flex items-center gap-1 text-xs font-normal text-sky-300">
              <Radio className="size-3.5 animate-pulse" /> live
            </span>
          )}
        </CardTitle>
        <CardAction className="flex items-center gap-1">
          {props.onFollowLive && (
            <Button variant="ghost" size="sm" onClick={props.onFollowLive} className="text-sky-300">
              <Radio /> Follow live
            </Button>
          )}
          <Button variant="outline" size="icon-sm" onClick={props.onPrev} disabled={!props.hasPrev} aria-label="Previous step">
            <ChevronLeft />
          </Button>
          <Button variant="outline" size="icon-sm" onClick={props.onNext} disabled={!props.hasNext} aria-label="Next step">
            <ChevronRight />
          </Button>
        </CardAction>
      </CardHeader>

      <CardContent className="space-y-5">
        {/* Screenshot, framed like a browser window */}
        <div className="overflow-hidden rounded-lg bg-black/40 ring-1 ring-white/10">
          <div className="flex items-center gap-1.5 border-b border-white/10 bg-white/5 px-3 py-2">
            <span className="size-2.5 rounded-full bg-red-400/70" />
            <span className="size-2.5 rounded-full bg-amber-400/70" />
            <span className="size-2.5 rounded-full bg-emerald-400/70" />
            <span className="ml-2 truncate text-xs text-muted-foreground">Page after step {step.step_number}</span>
            {step.screenshot_url && (
              <a
                href={step.screenshot_url}
                target="_blank"
                rel="noreferrer"
                className="ml-auto flex shrink-0 items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
              >
                Full size <ExternalLink className="size-3" />
              </a>
            )}
          </div>
          {/* Fixed 16:9 box (the agent's viewport is 1280x720) so the layout
              doesn't jump while the next screenshot loads. */}
          <div className="relative aspect-video bg-muted/20">
            {step.screenshot_url ? (
              <Image
                key={step.id}
                src={step.screenshot_url}
                alt={`Screenshot of the page after step ${step.step_number}`}
                fill
                sizes="(min-width: 1024px) 66vw, 100vw"
                className="object-contain"
              />
            ) : (
              <div className="flex h-full items-center justify-center gap-2 text-sm text-muted-foreground">
                <ImageOff className="size-4" /> No screenshot
              </div>
            )}
          </div>
        </div>

        <div className="grid gap-4 md:grid-cols-2">
          <DetailField icon={Crosshair} label="ARIA target">
            {step.role && step.name ? (
              <code className="font-mono text-xs break-all">
                getByRole({JSON.stringify(step.role)}, {"{"} name: {JSON.stringify(step.name)} {"}"})
              </code>
            ) : (
              <span className="text-muted-foreground">No target element for this action.</span>
            )}
          </DetailField>
          {step.input_text !== null && (
            <DetailField icon={Keyboard} label="Typed text">
              <code className="font-mono text-xs break-all">{JSON.stringify(step.input_text)}</code>
            </DetailField>
          )}
        </div>

        <DetailField icon={Sparkles} label="AI reasoning">
          <p className="leading-relaxed">{step.reasoning || <span className="text-muted-foreground">None given.</span>}</p>
        </DetailField>

        <StepErrors errors={step.errors} />
      </CardContent>
    </Card>
  );
}

function DetailField({
  icon: Icon,
  label,
  children,
}: {
  icon: React.ComponentType<{ className?: string }>;
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-1.5 text-xs font-medium tracking-wide text-muted-foreground uppercase">
        <Icon className="size-3.5" />
        {label}
      </div>
      <div className="text-sm">{children}</div>
    </div>
  );
}

const ERROR_KIND_STYLES: Record<StepError["kind"], string> = {
  console: "bg-amber-500/15 text-amber-300",
  pageerror: "bg-red-500/15 text-red-300",
  network: "bg-orange-500/15 text-orange-300",
  action: "bg-violet-500/15 text-violet-300",
};

function StepErrors({ errors }: { errors: StepError[] }) {
  if (errors.length === 0) {
    return (
      <p className="flex items-center gap-2 text-sm text-emerald-300/80">
        <CircleCheck className="size-4" /> No console, network or action errors on this step.
      </p>
    );
  }
  return (
    <div className="overflow-hidden rounded-lg border border-red-500/30 bg-red-500/5">
      <div className="flex items-center gap-2 border-b border-red-500/20 px-4 py-2.5 text-sm font-medium text-red-300">
        <TriangleExclamationPoint className="size-4" />
        {plural(errors.length, "error")} captured on this step
      </div>
      <ul className="max-h-64 divide-y divide-red-500/10 overflow-y-auto">
        {errors.map((error, i) => (
          <li key={i} className="flex items-start gap-3 px-4 py-2.5">
            <Badge className={cn("w-20 shrink-0 font-mono", ERROR_KIND_STYLES[error.kind])}>{error.kind}</Badge>
            <code className="min-w-0 flex-1 font-mono text-xs break-all text-red-100/90">{error.message}</code>
          </li>
        ))}
      </ul>
    </div>
  );
}

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

/** One-line summary of a step for the timeline. */
function describeStep(step: TestStep): string {
  const target = step.role && step.name ? `${step.role} "${step.name}"` : null;
  switch (step.action) {
    case "CLICK":
      return target ?? "click";
    case "TYPE":
      return `${target ?? "?"} = ${JSON.stringify(step.input_text ?? "")}`;
    case "SCROLL":
      return target ? `scroll to ${target}` : "scroll page down";
    case "WAIT":
      return "wait 1.5s";
    case "DONE":
      return target ? `verified via ${target}` : "goal verified";
    case "FAIL":
      return "agent gave up";
    default:
      return "invalid model reply";
  }
}

function RunNotFound() {
  return (
    <Card className="mx-auto max-w-md text-center">
      <CardContent className="space-y-3 py-6">
        <p className="text-lg font-medium">Run not found</p>
        <p className="text-sm text-muted-foreground">The link may be wrong, or the run was deleted.</p>
        <Button asChild variant="outline">
          <Link href="/">
            <ArrowLeft /> Back to all runs
          </Link>
        </Button>
      </CardContent>
    </Card>
  );
}

function ReplaySkeleton() {
  return (
    <div className="space-y-6">
      <Skeleton className="h-5 w-24" />
      <Skeleton className="h-36 w-full rounded-xl" />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,340px)_minmax(0,1fr)]">
        <Skeleton className="h-96 rounded-xl" />
        <Skeleton className="h-96 rounded-xl" />
      </div>
    </div>
  );
}
