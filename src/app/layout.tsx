import type { Metadata } from "next";
import Link from "next/link";
import { Geist, Geist_Mono } from "next/font/google";
import { cn } from "@/lib/utils";
import "./globals.css";

const geistSans = Geist({ subsets: ["latin"], variable: "--font-geist-sans" });
const geistMono = Geist_Mono({ subsets: ["latin"], variable: "--font-geist-mono" });

export const metadata: Metadata = {
  title: "TraceQA",
  description: "Autonomous AI-powered website QA agent",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={cn(geistSans.variable, geistMono.variable, "font-sans antialiased")}>
      <body className="min-h-screen bg-canvas text-ink">
        {/* 52px total (2px teal top rule + 1px bottom hairline included):
            the trace viewer sizes its full-height workbench against it. */}
        <header className="sticky top-0 z-40 h-[52px] border-t-2 border-b border-t-brand border-b-hairline bg-panel">
          <div className="flex h-full items-center gap-5 px-4 sm:px-5">
            <Link
              href="/"
              className="-mx-1 flex items-center gap-2 rounded-md px-1 py-1 outline-none focus-visible:ring-3 focus-visible:ring-brand/20"
            >
              <TraceNodeIcon />
              <span className="text-[15px] font-semibold tracking-tight text-ink">TraceQA</span>
              <span className="rounded-md border border-[#99F6E4] bg-brand-tint px-1.5 py-px font-mono text-[10px] leading-4 font-medium text-brand">
                beta
              </span>
            </Link>
            <nav aria-label="Main" className="flex items-center gap-1 border-l border-hairline pl-4">
              <Link
                href="/"
                className="rounded-md px-2 py-1 text-[13px] font-medium text-ink-muted outline-none hover:bg-hover hover:text-ink focus-visible:ring-3 focus-visible:ring-brand/20"
              >
                Runs
              </Link>
            </nav>
            <span className="ml-auto hidden text-xs text-ink-muted sm:block">Autonomous browser QA</span>
          </div>
        </header>
        <main>{children}</main>
      </body>
    </html>
  );
}

/** Logo mark: three recorded steps joined by a trace path; the filled node is the latest step. */
function TraceNodeIcon() {
  return (
    <svg width="22" height="22" viewBox="0 0 22 22" fill="none" aria-hidden="true">
      <path d="M5 16.5 10.5 6l6 9" stroke="#0F766E" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="5" cy="16.5" r="2.5" fill="#FFFFFF" stroke="#0F766E" strokeWidth="1.75" />
      <circle cx="10.5" cy="6" r="2.5" fill="#FFFFFF" stroke="#0F766E" strokeWidth="1.75" />
      <rect x="13.75" y="12.25" width="5.5" height="5.5" rx="1.25" fill="#0F766E" />
    </svg>
  );
}
