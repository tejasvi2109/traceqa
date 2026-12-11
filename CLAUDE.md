# TraceQA — Architecture & Engineering Constraints

TraceQA is an autonomous end-to-end browser QA agent and execution trace workbench. Given a target URL and a natural-language goal, it drives headless Chromium via pruned ARIA accessibility trees, captures per-step screenshots and console/network telemetry, and compiles verified runs into deterministic `@playwright/test` `.spec.ts` suites.

## 1. Production Stack

* **Framework:** Next.js 16 (App Router) & TypeScript
* **UI & Styling:** Tailwind CSS & ShadCN/UI
* **Browser Runtime:** Playwright (`v1.65.2`, headless Chromium)
* **AI Orchestration:** Groq (`openai/gpt-oss-120b` primary, `openai/gpt-oss-20b` automatic fallback) with strict structured JSON outputs
* **Persistence & Media:** Supabase (Postgres for `test_runs` and `test_steps`; Storage for per-step PNG screenshots)
* **Deployment:** Docker (`mcr.microsoft.com/playwright` Ubuntu base image)

## 2. Core Architectural Invariants

* **Text-Only Pruned ARIA Perception:** Never pass raw HTML or screenshots to the LLM. Extract `ariaSnapshot()` trees and strip redundant `/url:` metadata and empty structural wrappers (`generic`, `group`, `list`, `paragraph`, `none`, `presentation`) to keep prompts compact and stay within Groq's 8,000 TPM budget.
* **Speculative Multi-Action Batching:** Plan 1–4 sequential UI actions per LLM round-trip on currently visible targets rather than paying a full inference call per click or keystroke.
* **Mid-Batch Invalidation Guards:** Re-verify `page.url()` and live DOM target availability (`getByRole().count()`) between batched actions; abort the remaining batch immediately if navigation or DOM mutations invalidate subsequent steps.
* **Deterministic Post-Action Verification:** Evaluate `verifyText` and `verifyUrlContains` assertions directly in Playwright once a batch settles, marking runs `PASSED` without an extra LLM confirmation call and emitting real `expect(...)` assertions in `.spec.ts` exports.
* **Fault Tolerance & Security:** Enforce private-IP/protocol SSRF blocking on all target URLs, `retry-after`-aware exponential backoff (`2s -> 5s -> 10s`, capped at `60s`), and self-healing JSON/role recovery.
* **Flat Procedural Design:** Keep orchestration logic in flat, typed procedural modules (`src/lib/`) without external state managers, ORMs, or deep class hierarchies.