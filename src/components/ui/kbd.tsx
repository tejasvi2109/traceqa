import * as React from "react"
import { cn } from "cn"

function Kbd({ className, ...props }: React.ComponentProps<"kbd">) {
  return (
    <kbd
      data-slot="kbd"
      className={cn(
        "inline-flex h-4 min-w-4 items-center justify-center rounded-[4px] border border-hairline bg-canvas px-1 font-mono text-[10px] leading-none font-medium text-ink-muted",
        className
      )}
      {...props}
    />
  )
}

export { Kbd }
