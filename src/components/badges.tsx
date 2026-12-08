import { CircleCheck, CircleX, LoaderCircle } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import type { RunStatus } from "@/lib/supabase";

const STATUS_STYLES: Record<RunStatus, string> = {
  RUNNING: "bg-sky-500/15 text-sky-300 ring-1 ring-sky-500/30",
  PASSED: "bg-emerald-500/15 text-emerald-300 ring-1 ring-emerald-500/30",
  FAILED: "bg-red-500/15 text-red-300 ring-1 ring-red-500/30",
};

export function RunStatusBadge({ status, className }: { status: RunStatus; className?: string }) {
  const Icon = status === "RUNNING" ? LoaderCircle : status === "PASSED" ? CircleCheck : CircleX;
  return (
    <Badge className={cn("gap-1 font-mono tracking-wide", STATUS_STYLES[status], className)}>
      <Icon className={cn(status === "RUNNING" && "animate-spin")} />
      {status}
    </Badge>
  );
}

const ACTION_STYLES: Record<string, string> = {
  CLICK: "bg-violet-500/15 text-violet-300 ring-violet-500/30",
  TYPE: "bg-sky-500/15 text-sky-300 ring-sky-500/30",
  SCROLL: "bg-amber-500/15 text-amber-300 ring-amber-500/30",
  WAIT: "bg-zinc-500/15 text-zinc-300 ring-zinc-500/30",
  DONE: "bg-emerald-500/15 text-emerald-300 ring-emerald-500/30",
  FAIL: "bg-red-500/15 text-red-300 ring-red-500/30",
  INVALID_REPLY: "bg-orange-500/15 text-orange-300 ring-orange-500/30",
};

export function ActionBadge({ action, className }: { action: string; className?: string }) {
  return (
    <Badge className={cn("font-mono ring-1", ACTION_STYLES[action] ?? ACTION_STYLES.WAIT, className)}>
      {action === "INVALID_REPLY" ? "INVALID" : action}
    </Badge>
  );
}
