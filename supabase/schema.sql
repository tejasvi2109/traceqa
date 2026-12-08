-- TraceQA Stage 3 schema. Paste into the Supabase SQL Editor and run once.
-- Safe to re-run: every statement is idempotent.

-- gen_random_uuid() is built into Postgres 13+, which all Supabase projects use.

-- One row per agent run (one URL + goal submitted from the dashboard).
create table if not exists public.test_runs (
  id          uuid primary key default gen_random_uuid(),
  target_url  text not null,
  goal        text not null,
  -- 'RUNNING' -> 'PASSED' (agent said DONE) or 'FAILED' (FAIL, step budget
  -- exhausted, or the worker crashed).
  status      text not null default 'RUNNING',
  summary     text,
  created_at  timestamptz default now()
);

-- One row per observe -> decide -> act step of a run.
create table if not exists public.test_steps (
  id              uuid primary key default gen_random_uuid(),
  -- on delete cascade: deleting a run removes its steps too, so there are
  -- never orphan steps. (Screenshots in Storage are NOT cascaded.)
  run_id          uuid not null references public.test_runs(id) on delete cascade,
  step_number     int not null,
  action          text not null,
  role            text,
  name            text,
  input_text      text,
  reasoning       text not null,
  screenshot_url  text,
  -- Console, page and network errors captured during this step, plus the
  -- Playwright error if the action itself failed. jsonb because the shape is
  -- a variable-length list we always read together with the step.
  errors          jsonb default '[]'::jsonb,
  created_at      timestamptz default now(),
  -- A step number appears once per run. The constraint's index also makes
  -- "load all steps of run X in order" (the replay view) an index scan.
  unique (run_id, step_number)
);

-- Row Level Security with no policies: the public anon key (the one that
-- would ship to a browser) cannot read or write these tables at all. The
-- worker uses the service role key, which bypasses RLS, so it is unaffected.
-- Without this, Supabase's auto-generated REST API would expose both tables
-- to anyone holding the anon key.
alter table public.test_runs  enable row level security;
alter table public.test_steps enable row level security;

-- Table privileges are checked BEFORE RLS. Newer Supabase projects no longer
-- auto-grant new public tables to the API roles, so without this even the
-- service role key gets "permission denied for table" (Postgres 42501).
-- Granted to service_role only: anon/authenticated get nothing, which keeps
-- the tables private to the server-side worker.
grant usage on schema public to service_role;
grant select, insert, update, delete on public.test_runs, public.test_steps to service_role;

-- Public bucket: the dashboard can show screenshots with a plain <img src>,
-- no signed URLs. Acceptable because screenshots are of public websites the
-- user chose to test. Uploads still need the service role key.
insert into storage.buckets (id, name, public)
values ('step-artifacts', 'step-artifacts', true)
on conflict do nothing;
