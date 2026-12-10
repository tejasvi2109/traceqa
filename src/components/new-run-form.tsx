"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { LoaderCircle, Play } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Kbd } from "@/components/ui/kbd";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

const PRESETS = [
  {
    label: "SauceDemo Checkout",
    url: "https://www.saucedemo.com",
    // ~12 agent steps end to end, inside the agent's 15-step budget.
    goal: "Log in using standard_user and secret_sauce, add the Sauce Labs Backpack to the cart, check out with first name Jane, last name Doe and postal code 12345, finish the order, and verify the order confirmation message appears",
  },
  {
    label: "Locked-Out User",
    url: "https://www.saucedemo.com",
    goal: "Try to log in as locked_out_user with password secret_sauce and verify that an error message explains the user is locked out",
  },
];

// The URL and goal fields are input groups: a fixed mono prefix label plus a
// borderless shadcn Input/Textarea, with the focus ring drawn on the group.
const FIELD =
  "flex min-w-0 rounded-md border border-input bg-panel transition-[border-color,box-shadow] hover:border-[#C9C4B8] focus-within:border-brand focus-within:ring-3 focus-within:ring-brand/15 focus-within:hover:border-brand";
const FIELD_LABEL =
  "flex w-14 shrink-0 cursor-text items-start rounded-l-md border-r border-hairline bg-canvas px-2.5 pt-[9px] font-mono text-[11px] leading-4 font-medium tracking-wide text-ink-muted uppercase select-none";
const FIELD_CONTROL =
  "rounded-none border-0 bg-transparent px-2.5 text-[13px] text-ink shadow-none focus-visible:ring-0 md:text-[13px] dark:bg-transparent";

export function NewRunForm() {
  const router = useRouter();
  const [targetUrl, setTargetUrl] = useState("https://www.saucedemo.com");
  const [goal, setGoal] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(event: React.SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch("/api/runs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ targetUrl: targetUrl.trim(), goal: goal.trim() }),
      });
      const body = (await res.json().catch(() => ({}))) as { runId?: string; error?: string };
      if (res.status !== 202 || !body.runId) {
        setError(body.error ?? `Could not start the run (HTTP ${res.status}).`);
        setSubmitting(false);
        return;
      }
      // Stay in the "Starting..." state while the replay page loads.
      router.push(`/runs/${body.runId}`);
    } catch {
      setError("Network error: could not reach the server.");
      setSubmitting(false);
    }
  }

  // Command-bar behaviour: Enter runs the test, Shift+Enter adds a new line.
  // isComposing skips the Enter that confirms an IME (e.g. Japanese) input.
  function handleGoalKeyDown(event: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    // requestSubmit() runs the browser's required/minLength validation first.
    if (!submitting) event.currentTarget.form?.requestSubmit();
  }

  return (
    <section aria-labelledby="new-run-title" className="rounded-md border border-hairline bg-panel">
      <div className="flex items-baseline gap-3 border-b border-hairline px-4 py-2.5">
        <h1 id="new-run-title" className="shrink-0 text-sm font-semibold text-ink">
          New test run
        </h1>
        <p className="hidden truncate text-xs text-ink-muted md:block">
          An AI agent drives headless Chromium until it can verify the goal, recording a screenshot and every
          console/network error per step.
        </p>
      </div>

      <form onSubmit={handleSubmit} className="space-y-3 px-4 py-3.5">
        <div className="grid gap-2.5 lg:grid-cols-[minmax(0,20rem)_minmax(0,1fr)_auto] lg:items-start">
          <div className={FIELD}>
            <label htmlFor="targetUrl" className={FIELD_LABEL}>
              URL
            </label>
            <Input
              id="targetUrl"
              type="url"
              required
              value={targetUrl}
              onChange={(e) => setTargetUrl(e.target.value)}
              placeholder="https://example.com"
              spellCheck={false}
              className={cn(FIELD_CONTROL, "h-[34px] font-mono tabular-nums")}
            />
          </div>

          <div className={FIELD}>
            <label htmlFor="goal" className={FIELD_LABEL}>
              Goal
            </label>
            {/* One row that grows with its content (field-sizing), so the bar
                stays compact until a long goal needs the room. */}
            <Textarea
              id="goal"
              required
              minLength={10}
              maxLength={2000}
              rows={1}
              value={goal}
              onChange={(e) => setGoal(e.target.value)}
              onKeyDown={handleGoalKeyDown}
              placeholder="e.g. Log in as standard_user and verify the cart badge shows 1"
              className={cn(FIELD_CONTROL, "max-h-40 min-h-[34px] resize-none py-[7px] leading-5")}
            />
          </div>

          <Button
            type="submit"
            disabled={submitting}
            className="h-9 w-full px-4 font-medium text-white lg:w-auto disabled:opacity-70"
          >
            {submitting ? <LoaderCircle className="animate-spin" /> : <Play className="size-3.5 fill-current" />}
            {submitting ? "Starting..." : "Run Test"}
          </Button>
        </div>

        <div className="flex flex-wrap items-center gap-x-2 gap-y-2">
          <span className="mr-0.5 text-xs text-ink-muted">Presets</span>
          {PRESETS.map((preset) => {
            const active = goal === preset.goal && targetUrl === preset.url;
            return (
              <Button
                key={preset.label}
                type="button"
                variant="outline"
                size="xs"
                aria-pressed={active}
                onClick={() => {
                  setTargetUrl(preset.url);
                  setGoal(preset.goal);
                }}
                className={cn(
                  "h-6 border-hairline bg-canvas px-2 font-medium text-[#44403C] hover:border-input hover:bg-hover hover:text-ink",
                  active && "border-[#99F6E4] bg-brand-tint text-brand hover:border-[#5EEAD4] hover:bg-brand-tint hover:text-brand",
                )}
              >
                {preset.label}
              </Button>
            );
          })}
          {/* Always mounted so screen readers announce the error when it appears. */}
          <p role="alert" className="ml-auto text-xs font-medium text-[#B91C1C]">
            {error}
          </p>
          {!error && (
            <p className="hidden items-center gap-1 text-[11px] text-ink-muted sm:flex">
              <Kbd>Enter</Kbd> to run
              <span aria-hidden className="mx-1 text-[#D6D2C8]">
                |
              </span>
              <Kbd>Shift</Kbd>+<Kbd>Enter</Kbd> new line
            </p>
          )}
        </div>
      </form>
    </section>
  );
}
