-- Emergency & Civil Protection foundation.
-- Shelters remain empty until verified official locations/capacities are sourced.
create table if not exists public.emergency_shelters (
  id uuid primary key default gen_random_uuid(),
  source_id uuid references public.data_sources(id) on delete set null,
  external_ref text,
  name text not null,
  shelter_type text not null default 'designated_shelter',
  capacity_people integer check (capacity_people is null or capacity_people >= 0),
  accessibility jsonb not null default '{}'::jsonb,
  verified boolean not null default false,
  verification_source text,
  geom extensions.geometry(Point, 4326),
  attributes jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists emergency_shelters_source_ref_idx
  on public.emergency_shelters(source_id, external_ref)
  where external_ref is not null;
create index if not exists emergency_shelters_geom_gix
  on public.emergency_shelters using gist (geom);

create table if not exists public.emergency_scenarios (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  hazard_type text not null check (hazard_type in ('fire','flood','air_raid_warning','infrastructure_failure','general_evacuation')),
  description text,
  scenario_config jsonb not null default '{}'::jsonb,
  is_template boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists emergency_scenarios_hazard_idx
  on public.emergency_scenarios(hazard_type, updated_at desc);

create table if not exists public.evacuation_runs (
  id uuid primary key default gen_random_uuid(),
  scenario_id uuid not null references public.emergency_scenarios(id) on delete restrict,
  engine text not null default 'evacuation-planner',
  status text not null default 'queued'
    check (status in ('queued','running','succeeded','failed','cancelled')),
  requested_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz,
  input_metadata jsonb not null default '{}'::jsonb,
  results_summary jsonb not null default '{}'::jsonb,
  error_summary text
);
create index if not exists evacuation_runs_status_requested_idx
  on public.evacuation_runs(status, requested_at desc);

create table if not exists public.evacuation_metrics (
  id bigserial primary key,
  run_id uuid not null references public.evacuation_runs(id) on delete cascade,
  metric_name text not null,
  metric_value double precision not null,
  unit text,
  area_ref text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists evacuation_metrics_run_idx
  on public.evacuation_metrics(run_id, metric_name);

alter table public.emergency_shelters enable row level security;
alter table public.emergency_scenarios enable row level security;
alter table public.evacuation_runs enable row level security;
alter table public.evacuation_metrics enable row level security;

insert into public.emergency_scenarios(name, hazard_type, description, scenario_config)
select v.name, v.hazard_type, v.description, v.scenario_config::jsonb
from (values
 ('Building fire evacuation','fire','Template only. Requires verified building floor plans, exit widths and occupant counts before modelling.','{"data_boundary":"planning_template_only","requires_verified_bim":true,"requires_occupancy_data":true}'),
 ('Severe flood evacuation','flood','Template only. Requires authoritative flood extent, elevation and road-closure inputs.','{"data_boundary":"planning_template_only","requires_hazard_model":true,"requires_verified_road_closures":true}'),
 ('Air-raid warning civilian sheltering','air_raid_warning','Civilian-protection template. Requires official warning zones and verified designated shelters; no strike prediction or attack modelling.','{"data_boundary":"planning_template_only","requires_official_warning_feed":true,"requires_verified_shelters":true}'),
 ('Infrastructure disruption evacuation','infrastructure_failure','Template only. Tests safe civilian movement when selected roads or exits are unavailable.','{"data_boundary":"planning_template_only","requires_verified_network_closures":true}')
) as v(name,hazard_type,description,scenario_config)
where not exists (select 1 from public.emergency_scenarios s where s.name=v.name);
