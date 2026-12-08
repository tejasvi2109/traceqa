"use client";

import { useState } from "react";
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

export function ExportSpecDialog({ spec, runId, disabled }: { spec: string; runId: string; disabled?: boolean }) {
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");
  const fileName = `traceqa-${runId.slice(0, 8)}.spec.ts`;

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
            <FileCode className="size-4 text-sky-400" />
            Playwright test export
          </DialogTitle>
          <DialogDescription>
            A deterministic replay of this run: no AI at test time. Save it as{" "}
            <code className="font-mono text-foreground">tests/{fileName}</code> and run{" "}
            <code className="font-mono text-foreground">npx playwright test</code>.
          </DialogDescription>
        </DialogHeader>

        <pre className="max-h-[60vh] overflow-auto rounded-lg bg-black/50 p-4 font-mono text-xs leading-relaxed ring-1 ring-white/10">
          <code>
            {/* Real "\n" characters (not block spans) so a manual text
                selection copies with the line breaks intact. */}
            {spec.split("\n").map((line, i) => (
              <span key={i} className={cn(line.trimStart().startsWith("//") && "text-muted-foreground")}>
                {line}
                {"\n"}
              </span>
            ))}
          </code>
        </pre>

        <DialogFooter>
          <Button variant="outline" onClick={copy}>
            {copyState === "copied" ? <Check className="text-emerald-400" /> : <Copy />}
            {copyState === "copied" ? "Copied" : copyState === "failed" ? "Copy failed: select the code" : "Copy"}
          </Button>
          <Button onClick={download}>
            <Download />
            Download {fileName}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
