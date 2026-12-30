-- Dubai Urban Intelligence: geospatial foundation
-- Apply only after the Supabase project is ACTIVE_HEALTHY.
create schema if not exists extensions;
create extension if not exists postgis with schema extensions;

create table if not exists public.data_sources (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  source_type text not null check (source_type in ('gis','traffic','bim','environment','simulation')),
  provider text,
  source_url text,
  license_name text,
  attribution text,
  coverage geometry(Geometry, 4326),
  refresh_interval_minutes integer,
  is_authorized boolean not null default false,
  created_at timestamptz not null default now(),
  metadata jsonb not null default '{}'::jsonb
);

create table if not exists public.ingestion_runs (
  id uuid primary key default gen_random_uuid(),
  data_source_id uuid references public.data_sources(id) on delete set null,
  status text not null check (status in ('queued','running','succeeded','failed','partial')),
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  records_received integer not null default 0,
  records_inserted integer not null default 0,
  error_summary text,
  metadata jsonb not null default '{}'::jsonb
);

create table if not exists public.urban_roads (
  id uuid primary key default gen_random_uuid(),
  source_id uuid references public.data_sources(id) on delete set null,
  source_feature_id text,
  name text,
  road_class text,
  speed_limit_kph numeric(6,2),
  lanes integer,
  one_way boolean,
  geom geometry(MultiLineString, 4326) not null,
  observed_at timestamptz,
  properties jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  unique (source_id, source_feature_id)
);

create table if not exists public.urban_buildings (
  id uuid primary key default gen_random_uuid(),
  source_id uuid references public.data_sources(id) on delete set null,
  source_feature_id text,
  name text,
  building_type text,
  height_m numeric(8,2),
  levels integer,
  geom geometry(MultiPolygon, 4326) not null,
  observed_at timestamptz,
  properties jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  unique (source_id, source_feature_id)
);

create table if not exists public.urban_districts (
  id uuid primary key default gen_random_uuid(),
  source_id uuid references public.data_sources(id) on delete set null,
  source_feature_id text,
  name text not null,
  district_type text,
  geom geometry(MultiPolygon, 4326) not null,
  properties jsonb not null default '{}'::jsonb,
  unique (source_id, source_feature_id)
);

create table if not exists public.traffic_observations (
  id uuid primary key default gen_random_uuid(),
  source_id uuid references public.data_sources(id) on delete set null,
  road_id uuid references public.urban_roads(id) on delete set null,
  observed_at timestamptz not null,
  speed_kph numeric(6,2),
  volume_vehicles_per_hour integer,
  occupancy_pct numeric(5,2),
  travel_time_seconds numeric(10,2),
  geom geometry(Point, 4326),
  quality_status text not null default 'unverified'
    check (quality_status in ('unverified','validated','rejected','simulated')),
  properties jsonb not null default '{}'::jsonb
);

create table if not exists public.bim_assets (
  id uuid primary key default gen_random_uuid(),
  source_id uuid references public.data_sources(id) on delete set null,
  external_asset_id text,
  name text not null,
  asset_type text,
  ifc_class text,
  geom geometry(Geometry, 4326),
  attributes jsonb not null default '{}'::jsonb,
  model_version text,
  created_at timestamptz not null default now()
);

create index if not exists urban_roads_geom_gix on public.urban_roads using gist (geom);
create index if not exists urban_buildings_geom_gix on public.urban_buildings using gist (geom);
create index if not exists urban_districts_geom_gix on public.urban_districts using gist (geom);
create index if not exists traffic_observations_geom_gix on public.traffic_observations using gist (geom);
create index if not exists traffic_observations_time_idx on public.traffic_observations (observed_at desc);
create index if not exists bim_assets_geom_gix on public.bim_assets using gist (geom);
create index if not exists ingestion_runs_source_time_idx on public.ingestion_runs (data_source_id, started_at desc);

alter table public.data_sources enable row level security;
alter table public.ingestion_runs enable row level security;
alter table public.urban_roads enable row level security;
alter table public.urban_buildings enable row level security;
alter table public.urban_districts enable row level security;
alter table public.traffic_observations enable row level security;
alter table public.bim_assets enable row level security;

comment on table public.traffic_observations is 'Measured observations and simulations are distinguished by quality_status; never label simulated rows as live.';
