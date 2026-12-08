# TraceQA

TraceQA is an autonomous AI-powered website QA agent. The rules below are architectural constraints for all sessions.

## 1. Product Scope

A web dashboard where a user submits a target URL and a plain-English testing goal, triggering a headless Chromium browser worker that navigates the site autonomously using an LLM, captures screenshots and console/network errors at every step, displays a live replay, and exports a deterministic Playwright `.spec.ts` script.

## 2. Strict Tech Stack (No Substitutions)

- **Framework:** Next.js (App Router) with TypeScript
- **Styling & UI:** Tailwind CSS and ShadCN/UI
- **Browser Automation:** Playwright (use `ariaSnapshot()` for page inspection, never raw HTML dumps)
- **AI Orchestration:** Vercel AI SDK (`ai` + `@ai-sdk/google` using Gemini) with `zod` for strict structured JSON outputs
- **Database & Storage:** Supabase (Postgres for `test_runs` and `test_steps`, Supabase Storage for step PNG screenshots)
- **Deployment:** Docker (official Playwright Ubuntu base image)

## 3. Strict Anti-Bloat Rules

- Do NOT add Redis, BullMQ, Prisma, Drizzle, Zustand, Redux, or user authentication.
- Write simple, flat, procedural TypeScript functions and interfaces—no custom OOP classes or deep folder abstractions.
- Include brief inline comments explaining *why* non-obvious architectural choices are made (e.g., ARIA tree vs. raw HTML, concurrency limits to prevent Chromium OOM crashes, SSRF URL checks) so the codebase is easy to study and explain in technical interviews.
- Never advance past a checkpoint until the current code compiles and runs cleanly.
