import type { Metadata } from "next";
import Link from "next/link";
import { Geist, Geist_Mono } from "next/font/google";
import { ScanSearch } from "lucide-react";
import { cn } from "@/lib/utils";
import "./globals.css";

const geist = Geist({ subsets: ["latin"], variable: "--font-sans" });
const geistMono = Geist_Mono({ subsets: ["latin"], variable: "--font-mono" });

export const metadata: Metadata = {
  title: "TraceQA",
  description: "Autonomous AI-powered website QA agent",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    // Dark-only dashboard: the shadcn `.dark` token set is always active.
    <html lang="en" className={cn("dark", "font-sans antialiased", geist.variable, geistMono.variable)}>
      <body className="min-h-screen bg-[radial-gradient(ellipse_at_top,rgb(14_165_233/0.10),transparent_60%)] bg-no-repeat">
        <header className="sticky top-0 z-40 border-b border-border/60 bg-background/70 backdrop-blur">
          <div className="mx-auto flex h-14 max-w-7xl items-center justify-between px-4 sm:px-6">
            <Link href="/" className="flex items-center gap-2 font-semibold tracking-tight">
              <span className="flex size-7 items-center justify-center rounded-md bg-sky-500/15 text-sky-300 ring-1 ring-sky-500/30">
                <ScanSearch className="size-4" />
              </span>
              TraceQA
            </Link>
            <span className="hidden text-xs text-muted-foreground sm:block">Autonomous AI website QA</span>
          </div>
        </header>
        <main className="mx-auto max-w-7xl px-4 py-8 sm:px-6">{children}</main>
      </body>
    </html>
  );
}
