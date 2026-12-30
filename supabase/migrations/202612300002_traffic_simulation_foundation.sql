create table if not exists public.traffic_scenarios (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  description text,
  scenario_config jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.simulation_runs (
  id uuid primary key default gen_random_uuid(),
  scenario_id uuid not null references public.traffic_scenarios(id) on delete restrict,
  engine text not null default 'sumo',
  status text not null default 'queued'
    check (status in ('queued','running','succeeded','failed','cancelled')),
  requested_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz,
  input_metadata jsonb not null default '{}'::jsonb,
  error_summary text
);

create index if not exists simulation_runs_scenario_requested_idx
  on public.simulation_runs (scenario_id, requested_at desc);
create index if not exists simulation_runs_status_requested_idx
  on public.simulation_runs (status, requested_at);

create table if not exists public.simulation_metrics (
  id bigserial primary key,
  run_id uuid not null references public.simulation_runs(id) on delete cascade,
  metric_name text not null,
  metric_value double precision not null,
  unit text,
  segment_ref text,
  time_step_seconds integer,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists simulation_metrics_run_metric_idx
  on public.simulation_metrics (run_id, metric_name);
create index if not exists simulation_metrics_segment_idx
  on public.simulation_metrics (segment_ref) where segment_ref is not null;

alter table public.traffic_scenarios enable row level security;
alter table public.simulation_runs enable row level security;
alter table public.simulation_metrics enable row level security;