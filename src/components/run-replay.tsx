"use client";

import { useEffect, useRef, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  CircleCheck,
  ExternalLink,
  ImageOff,
  LoaderCircle,
  Maximize2,
  TriangleAlert,
} from "lucide-react";
import { ActionBadge, ErrorKindBadge, RunStatusBadge } from "@/components/badges";
import { ExportSpecDialog, SpecActions, SpecCode, SpecUsageHint } from "@/components/export-spec-dialog";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn, formatTimeAgo } from "@/lib/utils";
// Type-only: the server-only Supabase module never ships to the browser.
import type { TestRun, TestStep } from "@/lib/supabase";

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

  // Arrow keys walk the timeline, as in Playwright's trace viewer: Up/Down
  // follow the list's direction, Left/Right mirror the Prev/Next buttons.
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
      // Leave arrows alone where they already mean something: text fields,
      // the export dialog, and the inspector's tab list (Radix moves focus).
      if (event.target instanceof HTMLElement && event.target.closest("input, textarea, [role=dialog], [role=tablist]")) {
        return;
      }
      const delta =
        event.key === "ArrowUp" || event.key === "ArrowLeft" ? -1 : event.key === "ArrowDown" || event.key === "ArrowRight" ? 1 : 0;
      if (delta === 0) return;
      event.preventDefault(); // otherwise the focused pane scrolls as well
      selectIndex(selectedIndex + delta);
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
    // Desktop: a full-height workbench under the 52px header in which only
    // the two panes scroll, like a trace viewer. Below lg it stacks and the
    // page scrolls normally.
    <div className="flex flex-col lg:h-[calc(100dvh-52px)]">
      <RunMetaBar
        run={run}
        spec={spec}
        stepCount={steps.length}
        totalErrors={totalErrors}
        connectionError={connectionError}
      />

      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        {/* Left pane: step timeline */}
        <aside
          aria-label="Steps"
          className="flex shrink-0 flex-col border-b border-hairline bg-panel lg:min-h-0 lg:w-[360px] lg:border-r lg:border-b-0"
        >
          <div className="flex h-9 shrink-0 items-center gap-2 border-b border-hairline px-3.5">
            <span className="text-[11px] font-medium tracking-wider text-ink-muted uppercase">Steps</span>
            <span className="font-mono text-[11px] text-ink-muted tabular-nums">{steps.length}</span>
            <span className="ml-auto flex items-center gap-1 text-[11px] text-ink-muted">
              <Kbd aria-label="Arrow up">&uarr;</Kbd>
              <Kbd aria-label="Arrow down">&darr;</Kbd>
              <span className="ml-0.5">to step</span>
            </span>
          </div>
          {/* `relative` makes each item's offsetTop relative to this list. */}
          <ol ref={timelineRef} className="scrollbar-thin relative max-h-[45vh] overflow-y-auto lg:max-h-none lg:flex-1">
            {steps.map((step, index) => (
              <StepRow
                key={step.id}
                step={step}
                selected={index === selectedIndex}
                onSelect={() => selectIndex(index)}
              />
            ))}
            {isRunning && (
              <li className="flex items-center gap-2.5 px-3.5 py-3 text-xs text-ink-muted">
                <LoaderCircle className="size-3.5 animate-spin text-brand" />
                {steps.length === 0 ? "Launching Chromium..." : "Agent is choosing the next action..."}
              </li>
            )}
            {!isRunning && steps.length === 0 && (
              <li className="px-3.5 py-3 text-xs text-ink-muted">No steps were recorded.</li>
            )}
          </ol>
        </aside>

        {/* Right pane: screenshot + inspector. On desktop the pane is a size
            container, and the stage's max width is derived from the pane's
            height (cqh) so a 16:9 screenshot still leaves ~13rem for the
            inspector tabs and the start of the reasoning: no scrolling just to
            see why the agent acted. The min width keeps screenshots legible on
            short screens, where the pane scrolls instead. */}
        <section
          aria-label="Step detail"
          className="scrollbar-thin min-w-0 flex-1 overflow-y-auto p-4 lg:p-5 lg:[container-type:size]"
        >
          <div className="mx-auto w-full space-y-4 lg:max-w-[calc((100cqh-13rem)*16/9)] lg:min-w-[min(100%,40rem)]">
            {selected ? (
              <>
                <BrowserFrame
                  step={selected}
                  totalSteps={steps.length}
                  hasPrev={selectedIndex > 0}
                  hasNext={selectedIndex < steps.length - 1}
                  onPrev={() => selectIndex(selectedIndex - 1)}
                  onNext={() => selectIndex(selectedIndex + 1)}
                  live={isRunning && pinnedStep === null}
                  onFollowLive={isRunning && pinnedStep !== null ? () => setPinnedStep(null) : undefined}
                />
                <Inspector step={selected} run={run} spec={spec} />
              </>
            ) : (
              <EmptyFrame isRunning={isRunning} />
            )}
          </div>
        </section>
      </div>
    </div>
  );
}

function RunMetaBar(props: {
  run: TestRun;
  spec: string;
  stepCount: number;
  totalErrors: number;
  connectionError: boolean;
}) {
  const { run } = props;
  const passed = run.status === "PASSED";

  return (
    <div className="shrink-0 border-b border-hairline bg-panel px-4 py-3 sm:px-5">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="flex min-w-0 flex-1 basis-full items-center gap-2.5 sm:basis-auto">
          <Link
            href="/"
            aria-label="Back to all runs"
            className="flex size-7 shrink-0 items-center justify-center rounded-md border border-hairline text-ink-muted outline-none hover:bg-hover hover:text-ink focus-visible:ring-3 focus-visible:ring-brand/20"
          >
            <ArrowLeft className="size-4" />
          </Link>
          <RunStatusBadge status={run.status} />
          <h1 className="line-clamp-2 min-w-0 text-[15px] leading-5 font-semibold text-ink sm:line-clamp-1" title={run.goal}>
            {run.goal}
          </h1>
        </div>
        <ExportSpecDialog spec={props.spec} runId={run.id} />
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-xs text-ink-muted tabular-nums sm:pl-[2.375rem]">
        <a
          href={run.target_url}
          target="_blank"
          rel="noreferrer"
          className="flex min-w-0 items-center gap-1 rounded-sm text-ink outline-none hover:underline focus-visible:ring-2 focus-visible:ring-brand/30"
        >
          <span className="truncate">{run.target_url}</span>
          <ExternalLink className="size-3 shrink-0 text-ink-muted" />
        </a>
        <MetaDivider />
        <span>{plural(props.stepCount, "step")}</span>
        <MetaDivider />
        <span className={cn(props.totalErrors > 0 && "font-medium text-[#B91C1C]")}>
          {plural(props.totalErrors, "error")}
        </span>
        <MetaDivider />
        <time dateTime={run.created_at} title={new Date(run.created_at).toLocaleString()}>
          started {formatTimeAgo(run.created_at)}
        </time>
        {run.status === "RUNNING" && (
          <span className="flex items-center gap-1.5 text-[#B45309]">
            <span aria-hidden className="size-1.5 animate-pulse rounded-full bg-current" />
            live, polling every {POLL_MS / 1000}s
          </span>
        )}
        {props.connectionError && <span className="text-[#B91C1C]">connection problem, retrying...</span>}
      </div>

      {run.summary && (
        <p
          className={cn(
            "mt-2.5 border-l-2 pl-2.5 text-[13px] leading-5 text-ink sm:ml-[2.375rem]",
            passed ? "border-[#15803D]" : "border-[#B91C1C]",
          )}
        >
          <span className={cn("mr-1.5 font-semibold", passed ? "text-[#15803D]" : "text-[#B91C1C]")}>Verdict</span>
          {run.summary}
        </p>
      )}
    </div>
  );
}

function MetaDivider() {
  // Hidden on phones, where the row wraps and a divider could start a line.
  return <span aria-hidden className="hidden h-3 w-px bg-hairline sm:block" />;
}

function StepRow({ step, selected, onSelect }: { step: TestStep; selected: boolean; onSelect: () => void }) {
  const errorCount = step.errors.length;
  return (
    <li data-step={step.step_number} className="border-b border-[#EEEBE4] last:border-b-0">
      <button
        type="button"
        onClick={onSelect}
        aria-current={selected ? "step" : undefined}
        className={cn(
          "relative grid w-full grid-cols-[1.25rem_minmax(0,1fr)_0.5rem] items-start gap-x-2.5 py-2 pr-3.5 pl-3.5 text-left transition-colors outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-brand/40 focus-visible:ring-inset",
          // Selected: 3px teal accent bar on the left edge plus a soft teal tint.
          selected &&
            "bg-brand-tint before:absolute before:inset-y-0 before:left-0 before:w-[3px] before:bg-brand hover:bg-brand-tint",
        )}
      >
        <span
          className={cn(
            "pt-[3px] font-mono text-xs leading-4 tabular-nums",
            selected ? "font-semibold text-brand" : "text-ink-muted",
          )}
        >
          {pad2(step.step_number)}
        </span>
        <span className="min-w-0">
          <span className="flex min-w-0 items-center gap-2">
            <ActionBadge action={step.action} />
            <span className="truncate font-mono text-xs text-ink">{describeStep(step)}</span>
          </span>
          <span className="mt-1 block truncate text-xs text-ink-muted">{step.reasoning}</span>
        </span>
        <span className="flex h-5 items-center">
          {errorCount > 0 && (
            <span title={plural(errorCount, "error")} className="size-2 rounded-full bg-[#DC2626]">
              <span className="sr-only">{plural(errorCount, "error")}</span>
            </span>
          )}
        </span>
      </button>
    </li>
  );
}

function BrowserFrame(props: {
  step: TestStep;
  totalSteps: number;
  hasPrev: boolean;
  hasNext: boolean;
  onPrev: () => void;
  onNext: () => void;
  live: boolean;
  onFollowLive?: () => void;
}) {
  const { step } = props;
  const target = locatorCode(step);

  return (
    <div className="overflow-hidden rounded-md border border-chrome bg-chrome shadow-[0_1px_2px_rgba(15,23,42,0.08)]">
      <div className="flex h-10 items-center gap-3 px-3">
        <TrafficLights />
        <span className="shrink-0 font-mono text-xs text-slate-300 tabular-nums">
          Step {pad2(step.step_number)}
          <span className="text-slate-500"> / {pad2(props.totalSteps)}</span>
        </span>
        {/* Address-bar slot shows the Playwright locator the agent acted on. */}
        <code
          title={target}
          className="flex h-6 min-w-0 flex-1 items-center rounded-md border border-white/[0.06] bg-[#0F172A] px-2.5 font-mono text-xs text-slate-200"
        >
          <span className="truncate">{target}</span>
        </code>
        {props.live && (
          <span className="flex shrink-0 items-center gap-1.5 font-mono text-[11px] font-medium text-[#FCD34D]">
            <span aria-hidden className="size-1.5 animate-pulse rounded-full bg-current" />
            LIVE
          </span>
        )}
        {props.onFollowLive && <ToolbarButton onClick={props.onFollowLive}>Follow live</ToolbarButton>}
        {step.screenshot_url && (
          <a
            href={step.screenshot_url}
            target="_blank"
            rel="noreferrer"
            aria-label="Open full-size screenshot"
            title="Open full-size screenshot"
            className="flex size-6 shrink-0 items-center justify-center rounded-md text-slate-400 outline-none hover:bg-slate-700 hover:text-slate-100 focus-visible:ring-2 focus-visible:ring-[#5EEAD4]/50"
          >
            <Maximize2 className="size-3.5" />
          </a>
        )}
        <div className="flex shrink-0 items-center gap-1">
          <ToolbarButton onClick={props.onPrev} disabled={!props.hasPrev} aria-label="Previous step">
            <ChevronLeft />
            <span className="hidden sm:inline">Prev</span>
          </ToolbarButton>
          <ToolbarButton onClick={props.onNext} disabled={!props.hasNext} aria-label="Next step">
            <span className="hidden sm:inline">Next</span>
            <ChevronRight />
          </ToolbarButton>
        </div>
      </div>

      {/* Fixed 16:9 box (the agent's viewport is 1280x720) so the layout
          doesn't jump while the next screenshot loads. */}
      <div className="relative aspect-video bg-[#F1F5F9]">
        {step.screenshot_url ? (
          <Image
            key={step.id}
            src={step.screenshot_url}
            alt={`Screenshot of the page after step ${step.step_number}`}
            fill
            sizes="(min-width: 1024px) calc(100vw - 400px), 100vw"
            className="object-contain"
          />
        ) : (
          <div className="flex h-full items-center justify-center gap-2 text-sm text-ink-muted">
            <ImageOff className="size-4" /> No screenshot for this step
          </div>
        )}
      </div>
    </div>
  );
}

function ToolbarButton({ className, ...props }: React.ComponentProps<typeof Button>) {
  return (
    <Button
      variant="ghost"
      size="xs"
      className={cn(
        "h-6 border-slate-600 bg-slate-700/50 px-2 text-slate-200 hover:bg-slate-600 hover:text-white focus-visible:border-[#5EEAD4] focus-visible:ring-[#5EEAD4]/30 disabled:opacity-35",
        className,
      )}
      {...props}
    />
  );
}

function TrafficLights() {
  return (
    <span aria-hidden className="hidden shrink-0 items-center gap-1.5 sm:flex">
      <span className="size-2.5 rounded-full bg-[#FF5F57]" />
      <span className="size-2.5 rounded-full bg-[#FEBC2E]" />
      <span className="size-2.5 rounded-full bg-[#28C840]" />
    </span>
  );
}

function EmptyFrame({ isRunning }: { isRunning: boolean }) {
  return (
    <div className="overflow-hidden rounded-md border border-chrome bg-chrome">
      <div className="flex h-10 items-center gap-3 px-3">
        <TrafficLights />
        <span className="font-mono text-xs text-slate-400">{isRunning ? "waiting for step 01" : "no steps"}</span>
      </div>
      <div className="flex aspect-video flex-col items-center justify-center gap-3 bg-[#F1F5F9] px-6 text-center text-sm text-ink-muted">
        {isRunning ? (
          <>
            <LoaderCircle className="size-6 animate-spin text-brand" />
            Launching Chromium and loading the target page...
          </>
        ) : (
          <>
            <ImageOff className="size-6" />
            This run finished without recording any steps. See the verdict above.
          </>
        )}
      </div>
    </div>
  );
}

function Inspector({ step, run, spec }: { step: TestStep; run: TestRun; spec: string }) {
  const errorCount = step.errors.length;

  return (
    // Uncontrolled tabs: the chosen tab survives stepping through the timeline.
    <Tabs defaultValue="reasoning" className="rounded-md border border-hairline bg-panel">
      <div className="flex items-center border-b border-hairline px-1.5">
        <TabsList aria-label="Step inspector">
          <TabsTrigger value="reasoning">AI Reasoning</TabsTrigger>
          <TabsTrigger value="errors">
            Console &amp; Network Errors
            <span
              className={cn(
                "rounded-[4px] border px-1 font-mono text-[10.5px] leading-4 tabular-nums",
                errorCount > 0
                  ? "border-[#FECACA] bg-[#FEE2E2] text-[#B91C1C]"
                  : "border-hairline bg-canvas text-ink-muted",
              )}
            >
              {errorCount}
            </span>
          </TabsTrigger>
          <TabsTrigger value="spec">Playwright .spec.ts</TabsTrigger>
        </TabsList>
      </div>

      <TabsContent value="reasoning">
        <div className="grid gap-5 p-4 md:grid-cols-[minmax(0,1fr)_minmax(0,19rem)]">
          <div className="min-w-0">
            <SectionLabel>Step {pad2(step.step_number)} reasoning</SectionLabel>
            <p className="mt-1.5 text-sm leading-6 text-pretty text-ink">
              {step.reasoning || <span className="text-ink-muted">No reasoning was recorded.</span>}
            </p>
          </div>
          <dl className="grid min-w-0 grid-cols-[4.5rem_minmax(0,1fr)] content-start gap-x-3 gap-y-2.5 border-t border-hairline pt-4 text-xs md:border-t-0 md:border-l md:pt-0 md:pl-5">
            <dt className="pt-0.5 text-ink-muted">Action</dt>
            <dd>
              <ActionBadge action={step.action} />
            </dd>
            <dt className="text-ink-muted">Target</dt>
            <dd className="font-mono break-all text-ink">
              {step.role && step.name ? `${step.role} ${JSON.stringify(step.name)}` : <span className="text-ink-muted">none</span>}
            </dd>
            {step.input_text !== null && (
              <>
                <dt className="text-ink-muted">Typed</dt>
                <dd className="font-mono break-all text-ink">{JSON.stringify(step.input_text)}</dd>
              </>
            )}
            <dt className="text-ink-muted">Recorded</dt>
            <dd className="font-mono text-ink tabular-nums">
              <time dateTime={step.created_at}>{formatClock(step.created_at)}</time>
              <span className="text-ink-muted"> ({formatOffset(run.created_at, step.created_at)})</span>
            </dd>
            <dt className="text-ink-muted">Errors</dt>
            <dd className={cn("font-mono tabular-nums", errorCount > 0 ? "font-medium text-[#B91C1C]" : "text-ink")}>
              {errorCount}
            </dd>
          </dl>
        </div>
      </TabsContent>

      <TabsContent value="errors">
        {errorCount === 0 ? (
          <p className="flex items-center gap-2 p-4 text-sm text-[#15803D]">
            <CircleCheck className="size-4 shrink-0" />
            No console, network or action errors on step {pad2(step.step_number)}.
          </p>
        ) : (
          <>
            <p className="flex items-center gap-2 border-b border-hairline bg-[#FEF2F2] px-4 py-2.5 text-[13px] font-medium text-[#B91C1C]">
              <TriangleAlert className="size-4 shrink-0" />
              {plural(errorCount, "error")} captured on step {pad2(step.step_number)}
            </p>
            <ul className="divide-y divide-hairline">
              {step.errors.map((error, i) => (
                <li key={i} className="flex items-start gap-3 px-4 py-2.5">
                  <ErrorKindBadge kind={error.kind} className="mt-px" />
                  <code className="min-w-0 flex-1 font-mono text-xs leading-5 break-all text-ink">{error.message}</code>
                </li>
              ))}
            </ul>
          </>
        )}
      </TabsContent>

      <TabsContent value="spec" className="space-y-3 p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <SpecUsageHint runId={run.id} className="min-w-0" />
          <SpecActions spec={spec} runId={run.id} />
        </div>
        <SpecCode spec={spec} className="max-h-[28rem]" />
      </TabsContent>
    </Tabs>
  );
}

function SectionLabel({ children }: { children: React.ReactNode }) {
  return <h2 className="text-[11px] font-medium tracking-wider text-ink-muted uppercase">{children}</h2>;
}

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

/** Step numbers as fixed-width "01", "02": columns of them line up. */
function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/** 24h wall-clock time, e.g. "14:32:07". */
function formatClock(iso: string): string {
  return new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
}

/** Offset from the start of the run, e.g. "+8.4s" or "+1m05s". */
function formatOffset(startIso: string, iso: string): string {
  const ms = Math.max(0, new Date(iso).getTime() - new Date(startIso).getTime());
  if (ms < 60_000) return `+${(ms / 1000).toFixed(1)}s`;
  const seconds = Math.floor(ms / 1000);
  return `+${Math.floor(seconds / 60)}m${String(seconds % 60).padStart(2, "0")}s`;
}

/**
 * The locator as the exported .spec.ts writes it (minus page. and .first()),
 * or a plain description for steps that have no target element.
 */
function locatorCode(step: TestStep): string {
  if (step.role && step.name) return `getByRole(${JSON.stringify(step.role)}, { name: ${JSON.stringify(step.name)} })`;
  return describeStep(step);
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
    <div className="mx-auto max-w-md px-4 py-16">
      <div className="space-y-3 rounded-md border border-hairline bg-panel p-6 text-center">
        <p className="text-base font-semibold text-ink">Run not found</p>
        <p className="text-sm text-ink-muted">The link may be wrong, or the run was deleted.</p>
        <Button asChild variant="outline">
          <Link href="/">
            <ArrowLeft /> Back to all runs
          </Link>
        </Button>
      </div>
    </div>
  );
}

function ReplaySkeleton() {
  return (
    <div aria-busy="true" aria-label="Loading run" className="flex flex-col lg:h-[calc(100dvh-52px)]">
      <div className="shrink-0 space-y-2.5 border-b border-hairline bg-panel px-4 py-3.5 sm:px-5">
        <Skeleton className="h-6 w-2/3 max-w-xl" />
        <Skeleton className="h-4 w-1/2 max-w-md" />
      </div>
      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        <div className="space-y-2 border-b border-hairline bg-panel p-3 lg:w-[360px] lg:border-r lg:border-b-0">
          {Array.from({ length: 6 }, (_, i) => (
            <Skeleton key={i} className="h-11 w-full" />
          ))}
        </div>
        <div className="min-w-0 flex-1 space-y-4 p-4 lg:p-5">
          <Skeleton className="aspect-video w-full" />
          <Skeleton className="h-40 w-full" />
        </div>
      </div>
    </div>
  );
}
