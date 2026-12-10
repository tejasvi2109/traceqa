\# TraceQA — Autonomous End-to-End Browser QA Agent



TraceQA is an autonomous browser QA agent and execution trace workbench built with \*\*Next.js, TypeScript, Playwright, Supabase, and Groq\*\*. Given a target URL and a natural-language goal, TraceQA drives headless Chromium using pruned ARIA accessibility trees, captures per-step screenshots and console/network errors, and compiles runs into deterministic `@playwright/test` `.spec.ts` suites.



\## Architecture \& Engineering Optimizations



\* \*\*ARIA-First Perception \& Snapshot Pruning:\*\* Sends text-only pruned ARIA accessibility snapshots to the LLM (zero vision/image tokens), stripping redundant `/url:` metadata and empty structural wrappers (`generic`, `group`, `list`, `paragraph`, `none`, `presentation`). Screenshots are captured locally by Playwright and uploaded to Supabase Storage for the split-pane trace replay UI.

\* \*\*Speculative Multi-Action Batching:\*\* Plans 1–4 sequential UI actions per LLM call on visible elements rather than paying a full round-trip per click or keystroke.

\* \*\*Mid-Batch Invalidation Guards:\*\* Re-checks `page.url()` and live DOM role/name targets (`getByRole().count()`) between batched actions, halting immediately if navigation or DOM mutations invalidate remaining steps.

\* \*\*Deterministic Post-Action Verification:\*\* Evaluates `verifyText` and `verifyUrlContains` conditions directly in Playwright once a batch settles, marking goals `PASSED` without wasting an extra LLM confirmation call and exporting real `expect(...)` assertions into `.spec.ts`.

\* \*\*Fault Tolerance \& SSRF Security:\*\* Implements `retry-after`-aware exponential backoff (`2s -> 5s -> 10s`, up to 60s), automatic fallback from `openai/gpt-oss-120b` to `openai/gpt-oss-20b`, self-healing JSON/role recovery, and private-IP/protocol SSRF blocking.



\## Verified Performance Benchmarks



| Metric | v1 Baseline (Single-Step) | v2 Optimized (Batched + Pruned ARIA) | Measured Impact |

| :--- | :--- | :--- | :--- |

| \*\*LLM Requests per Flow\*\* | 1 action/call + 1 `DONE` call (`4–6` calls/flow) | 1–4 batched actions/call + deterministic check (`MAX\_LLM\_CALLS = 6`) | \*\*50%–75% fewer LLM calls\*\* (`1` call for 1–3 step flows; `2` calls for multi-page flows) |

| \*\*End-to-End Run Latency\*\* | \~15–40s+ | \*\*2.9s – 5.4s\*\* | \*\*\~3x–5x faster\*\* execution |

| \*\*ARIA Prompt Payload\*\* | Raw tree (`9,195`–`19,954` chars) | Pruned tree (`6,289`–`11,236` chars) | \*\*32%–44% smaller prompts\*\*, fitting back-to-back calls inside Groq's \*\*8,000 TPM\*\* window |



\## Local Setup



```bash

npm install

npx playwright install chromium

cp .env.example .env

npm run dev

