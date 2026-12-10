import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import type { RunStatus, StepError } from "@/lib/supabase";

// Every pill pairs a pale fill with a dark text of the same hue (all at least
// ~4.5:1) plus a slightly deeper border, so even the stone pill stays visible
// on a white panel. Uppercase mono keeps statuses scannable down a column.
const PILL = "h-5 rounded-md border px-1.5 font-mono text-[10.5px] font-semibold tracking-wide";

const STATUS_STYLES: Record<RunStatus, string> = {
  PASSED: "border-[#BBF7D0] bg-[#DCFCE7] text-[#15803D]",
  FAILED: "border-[#FECACA] bg-[#FEE2E2] text-[#B91C1C]",
  RUNNING: "border-[#FDE68A] bg-[#FEF3C7] text-[#B45309]",
};

export function RunStatusBadge({ status, className }: { status: RunStatus; className?: string }) {
  return (
    <Badge className={cn(PILL, "gap-1.5", STATUS_STYLES[status], className)}>
      <span aria-hidden className={cn("size-1.5 rounded-full bg-current", status === "RUNNING" && "animate-pulse")} />
      {status}
    </Badge>
  );
}

const STONE = "border-[#E7E5E4] bg-[#F5F5F4] text-[#44403C]";

const ACTION_STYLES: Record<string, string> = {
  CLICK: "border-[#BFDBFE] bg-[#DBEAFE] text-[#1D4ED8]",
  TYPE: "border-[#FDE68A] bg-[#FEF3C7] text-[#B45309]",
  SCROLL: STONE,
  WAIT: STONE,
  DONE: "border-[#BBF7D0] bg-[#DCFCE7] text-[#15803D]",
  FAIL: "border-[#FECACA] bg-[#FEE2E2] text-[#B91C1C]",
  INVALID_REPLY: "border-[#FED7AA] bg-[#FFEDD5] text-[#C2410C]",
};

export function ActionBadge({ action, className }: { action: string; className?: string }) {
  return (
    // Fixed minimum width so the locators after it line up down the timeline.
    <Badge className={cn(PILL, "min-w-14", ACTION_STYLES[action] ?? STONE, className)}>
      {action === "INVALID_REPLY" ? "INVALID" : action}
    </Badge>
  );
}

const ERROR_KIND_STYLES: Record<StepError["kind"], string> = {
  console: "border-[#FDE68A] bg-[#FEF3C7] text-[#B45309]",
  pageerror: "border-[#FECACA] bg-[#FEE2E2] text-[#B91C1C]",
  network: "border-[#FED7AA] bg-[#FFEDD5] text-[#C2410C]",
  action: "border-[#DDD6FE] bg-[#EDE9FE] text-[#6D28D9]",
};

export function ErrorKindBadge({ kind, className }: { kind: StepError["kind"]; className?: string }) {
  return <Badge className={cn(PILL, "min-w-[5.5rem]", ERROR_KIND_STYLES[kind], className)}>{kind}</Badge>;
}
