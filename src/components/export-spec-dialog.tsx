"use client";

import { Fragment, useState } from "react";
import { Check, Copy, Download, FileCode } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

export function specFileName(runId: string): string {
  return `traceqa-${runId.slice(0, 8)}.spec.ts`;
}

/** "Save as tests/... and run npx playwright test", shared by the dialog and the inspector tab. */
// Spreads its props so <DialogDescription asChild> can attach the id that
// the dialog's aria-describedby points at.
export function SpecUsageHint({ runId, className, ...props }: React.ComponentProps<"p"> & { runId: string }) {
  return (
    <p {...props} className={cn("text-xs text-ink-muted", className)}>
      Deterministic replay, no AI at test time. Save as{" "}
      <code className="font-mono text-ink">tests/{specFileName(runId)}</code> and run{" "}
      <code className="font-mono text-ink">npx playwright test</code>.
    </p>
  );
}

/** Copy and Download buttons for the generated spec. */
export function SpecActions({ spec, runId, className }: { spec: string; runId: string; className?: string }) {
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");
  const fileName = specFileName(runId);

  async function copy() {
    try {
      // The Clipboard API only exists in secure contexts (https or localhost).
      await navigator.clipboard.writeText(spec);
      setCopyState("copied");
    } catch {
      setCopyState("failed");
    }
    setTimeout(() => setCopyState("idle"), 2_000);
  }

  function download() {
    // Build the file in the browser: the code is already here, so no extra
    // download endpoint is needed.
    const url = URL.createObjectURL(new Blob([spec], { type: "text/typescript" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = fileName;
    link.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className={cn("flex items-center gap-1.5", className)}>
      <Button variant="outline" size="sm" onClick={copy} aria-live="polite">
        {copyState === "copied" ? <Check className="text-[#15803D]" /> : <Copy />}
        {copyState === "copied" ? "Copied" : copyState === "failed" ? "Copy failed: select the code" : "Copy"}
      </Button>
      <Button size="sm" onClick={download} title={`Download ${fileName}`}>
        <Download />
        Download
      </Button>
    </div>
  );
}

/** Read-only code view with a line-number gutter and minimal highlighting. */
export function SpecCode({ spec, className }: { spec: string; className?: string }) {
  // The generator ends the file with a newline; don't number an empty last line.
  const lines = spec.replace(/\n$/, "").split("\n");
  return (
    <div
      className={cn(
        "scrollbar-thin flex overflow-auto rounded-md border border-hairline bg-[#FBFAF7] font-mono text-[12px] leading-5",
        className,
      )}
    >
      {/* Separate aria-hidden, unselectable gutter: selecting the code never
          picks up the line numbers. Sticky so it stays put on horizontal scroll. */}
      <div
        aria-hidden
        className="sticky left-0 shrink-0 border-r border-hairline bg-[#F4F2EC] py-3 pr-3 pl-4 text-right whitespace-pre text-[#A8A29E] tabular-nums select-none"
      >
        {lines.map((_, i) => i + 1).join("\n")}
      </div>
      <pre className="flex-1 py-3 pr-6 pl-4 text-ink">
        <code>
          {/* Real "\n" characters (not block spans) so a manual text
              selection copies with the line breaks intact. */}
          {lines.map((line, i) => (
            <Fragment key={i}>
              {highlight(line)}
              {"\n"}
            </Fragment>
          ))}
        </code>
      </pre>
    </div>
  );
}

// Just enough highlighting to scan the file: comments, string literals and a
// handful of keywords. The generated code is simple and predictable, so a
// regex beats shipping a full syntax highlighter to the browser.
const TOKEN = /("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\b(?:import|from|await|async|test|expect)\b)/;

function highlight(line: string): React.ReactNode {
  if (line.trimStart().startsWith("//")) return <span className="text-[#78716C] italic">{line}</span>;
  // split() with one capturing group alternates [text, token, text, token, ...].
  return line.split(TOKEN).map((part, i) =>
    i % 2 === 0 ? (
      <Fragment key={i}>{part}</Fragment>
    ) : (
      <span key={i} className={/^["']/.test(part) ? "text-[#0F766E]" : "text-[#1D4ED8]"}>
        {part}
      </span>
    ),
  );
}

export function ExportSpecDialog({ spec, runId, disabled }: { spec: string; runId: string; disabled?: boolean }) {
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button variant="outline" disabled={disabled}>
          <FileCode />
          Export .spec.ts
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <FileCode className="size-4 text-brand" />
            Playwright test export
          </DialogTitle>
          <DialogDescription asChild>
            <SpecUsageHint runId={runId} className="text-[13px]" />
          </DialogDescription>
        </DialogHeader>

        <SpecCode spec={spec} className="max-h-[60vh]" />

        <DialogFooter>
          <SpecActions spec={spec} runId={runId} />
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
