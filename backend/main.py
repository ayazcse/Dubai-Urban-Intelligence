import os
import hmac
from typing import Any

import psycopg
from fastapi import FastAPI, Header, HTTPException, Response
from pydantic import BaseModel, Field
from fastapi.middleware.cors import CORSMiddleware
from psycopg.rows import dict_row

app = FastAPI(
    title="Dubai Urban Intelligence API",
    version="0.1.0",
    description="Source-aware geospatial and urban operations API.",
)

origins = os.getenv("CORS_ORIGINS", "*").split(",")
app.add_middleware(
    CORSMiddleware,
    allow_origins=[origin.strip() for origin in origins],
    allow_credentials=False,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["*"],
)

class TrafficRouteRequest(BaseModel):
    origin_lat: float = Field(ge=24.0, le=26.0)
    origin_lon: float = Field(ge=53.0, le=57.0)
    destination_lat: float = Field(ge=24.0, le=26.0)
    destination_lon: float = Field(ge=53.0, le=57.0)


def database_connection():
    url = os.getenv("DATABASE_URL")
    if not url:
        raise HTTPException(status_code=503, detail="Spatial database is not configured yet.")
    try:
        return psycopg.connect(url, connect_timeout=5, row_factory=dict_row)
    except Exception as exc:
        raise HTTPException(status_code=503, detail="Spatial database is temporarily unavailable.") from exc

@app.get("/")
def root():
    return {"service": "Dubai Urban Intelligence API", "version": "0.1.0", "docs": "/docs"}

@app.get("/health")
def health():
    configured = bool(os.getenv("DATABASE_URL"))
    database = "not_configured"
    if configured:
        try:
            with database_connection() as conn:
                conn.execute("select 1")
            database = "connected"
        except HTTPException:
            database = "unavailable"
    return {"status": "ok", "api": "available", "database": database}

@app.get("/api/v1/platform")
def platform_status():
    return {
        "project": "Dubai Urban Intelligence",
        "pilot_area": "Dubai Marina and Sheikh Zayed Road corridor",
        "capabilities": {
            "geospatial_database": bool(os.getenv("DATABASE_URL")),
            "live_traffic": bool(os.getenv("TOMTOM_API_KEY")),
            "live_network_traffic_tiles": bool(os.getenv("TOMTOM_API_KEY")),
            "sumo_simulation_engine": bool(os.getenv("DATABASE_URL")),
            "traffic_aware_routing": bool(os.getenv("TOMTOM_API_KEY")),
            "browser_ifc_viewer": True,
            "server_side_bim_ingestion": False,
        },
        "operating_limits": {
            "traffic_coverage": "TomTom Orbis live-flow tiles can render provider-covered road networks by zoom; numeric PostGIS samples remain five selected major-road points per refresh.",
            "vehicle_positions": "3D road-following preview is synthetic until an authorized fleet feed is connected.",
            "bim_city_alignment": "Requires an asset IFC model and verified georeference or survey control points.",
            "emergency_shelters": "No verified shelter inventory is currently loaded.",
        },
        "data_integrity": "Synthetic vehicle motion and synthetic SUMO demand are never represented as live telemetry.",
    }

@app.get("/api/v1/summary")
def spatial_summary():
    with database_connection() as conn:
        with conn.cursor() as cur:
            cur.execute("""
                select
                  (select count(*) from public.urban_roads) as roads,
                  (select count(*) from public.urban_buildings) as buildings,
                  (select count(*) from public.urban_districts) as districts,
                  (select count(*) from public.traffic_observations) as traffic_observations,
                  (select count(*) from public.bim_assets) as bim_assets
            """)
            return cur.fetchone()

@app.get("/api/v1/analytics/traffic")
def traffic_analytics(hours: int = 24):
    """Return hourly and latest-road summaries of persisted provider observations."""
    if hours < 1 or hours > 168:
        raise HTTPException(status_code=400, detail="hours must be between 1 and 168")
    with database_connection() as conn:
        with conn.cursor() as cur:
            cur.execute("""
                with buckets as (
                    select generate_series(
                        date_trunc('hour', now() - ((%s::int - 1) * interval '1 hour')),
                        date_trunc('hour', now()),
                        interval '1 hour'
                    ) as bucket
                )
                select
                    b.bucket,
                    round(avg(o.speed_kph)::numeric, 1) as avg_speed_kph,
                    round(avg(nullif(o.properties->>'free_flow_speed_kph', '')::numeric), 1)
                        as avg_free_flow_speed_kph,
                    count(o.observed_at)::int as sample_count,
                    count(distinct o.road_id)::int as roads_observed
                from buckets b
                left join public.traffic_observations o
                    on o.observed_at >= b.bucket
                   and o.observed_at < b.bucket + interval '1 hour'
                   and o.observed_at >= now() - (%s::int * interval '1 hour')
                group by b.bucket
                order by b.bucket
            """, (hours, hours))
            series = cur.fetchall()
            cur.execute("""
                select
                    road_id::text as road_id,
                    coalesce(properties->>'road_name', 'Unnamed road') as road_name,
                    properties->>'road_class' as road_class,
                    speed_kph,
                    nullif(properties->>'free_flow_speed_kph', '')::numeric
                        as free_flow_speed_kph,
                    nullif(properties->>'confidence', '')::numeric as confidence,
                    coalesce((properties->>'road_closure')::boolean, false) as road_closure,
                    observed_at,
                    quality_status
                from (
                    select distinct on (road_id)
                        road_id, speed_kph, properties, observed_at, quality_status
                    from public.traffic_observations
                    where observed_at >= now() - (%s::int * interval '1 hour')
                    order by road_id, observed_at desc
                ) latest
                order by observed_at desc
                limit 40
            """, (hours,))
            latest_roads = cur.fetchall()
    total_observations = sum(int(row["sample_count"] or 0) for row in series)
    return {
        "hours": hours,
        "total_observations": total_observations,
        "series": series,
        "latest_roads": latest_roads,
        "coverage_note": (
            "Historical TomTom provider observations saved in PostGIS. "
            "Sampling covers selected major-road points only; it is not full-network coverage."
        ),
    }


@app.get("/api/v1/roads")
def list_roads(limit: int = 100):
    if limit < 1 or limit > 500:
        raise HTTPException(status_code=400, detail="limit must be between 1 and 500")
    with database_connection() as conn:
        with conn.cursor() as cur:
            cur.execute("""
                select id, source_feature_id, name, road_class, speed_limit_kph,
                       lanes, one_way, ST_AsGeoJSON(geom)::json as geometry
                from public.urban_roads
                order by name nulls last
                limit %s
            """, (limit,))
            return cur.fetchall()

@app.get("/api/v1/buildings")
def list_buildings(limit: int = 100):
    if limit < 1 or limit > 500:
        raise HTTPException(status_code=400, detail="limit must be between 1 and 500")
    with database_connection() as conn:
        with conn.cursor() as cur:
            cur.execute("""
                select id, source_feature_id, name, building_type, height_m, levels,
                       ST_AsGeoJSON(geom)::json as geometry
                from public.urban_buildings
                order by name nulls last
                limit %s
            """, (limit,))
            return cur.fetchall()


@app.get("/api/v1/roads/geojson")
def roads_geojson(
    west: float = 55.1200, south: float = 25.0600,
    east: float = 55.1750, north: float = 25.1050,
    limit: int = 10000,
):
    if not (-180 <= west < east <= 180 and -90 <= south < north <= 90):
        raise HTTPException(status_code=400, detail="Invalid bounding box")
    if limit < 1 or limit > 10000:
        raise HTTPException(status_code=400, detail="limit must be between 1 and 10000")
    with database_connection() as conn:
        with conn.cursor() as cur:
            cur.execute("""
                select json_build_object(
                  'type','FeatureCollection',
                  'features', coalesce(json_agg(json_build_object(
                    'type','Feature','id',id,
                    'geometry',ST_AsGeoJSON(geom)::json,
                    'properties',json_build_object(
                      'name',name,'road_class',road_class,'lanes',lanes,
                      'one_way',one_way,'speed_limit_kph',speed_limit_kph
                    )
                  )), '[]'::json)
                ) as geojson,
                count(*) over() as matched
                from (
                  select id,name,road_class,lanes,one_way,speed_limit_kph,geom
                  from public.urban_roads
                  where geom && extensions.ST_MakeEnvelope(%s,%s,%s,%s,4326)
                  order by road_class,name nulls last
                  limit %s
                ) q
            """, (west,south,east,north,limit))
            row = cur.fetchone()
            return {"type":"FeatureCollection","features":row["geojson"]["features"],"returned":len(row["geojson"]["features"]),"limit":limit}

@app.get("/api/v1/buildings/geojson")
def buildings_geojson(
    west: float = 55.1200, south: float = 25.0600,
    east: float = 55.1750, north: float = 25.1050,
    limit: int = 10000,
):
    if not (-180 <= west < east <= 180 and -90 <= south < north <= 90):
        raise HTTPException(status_code=400, detail="Invalid bounding box")
    if limit < 1 or limit > 10000:
        raise HTTPException(status_code=400, detail="limit must be between 1 and 10000")
    with database_connection() as conn:
        with conn.cursor() as cur:
            cur.execute("""
                select coalesce(json_agg(json_build_object(
                  'type','Feature','id',id,
                  'geometry',ST_AsGeoJSON(geom)::json,
                  'properties',json_build_object(
                    'name',name,'building_type',building_type,
                    'height_m',height_m,'levels',levels
                  )
                )), '[]'::json) as features
                from (
                  select id,name,building_type,height_m,levels,geom
                  from public.urban_buildings
                  where geom && extensions.ST_MakeEnvelope(%s,%s,%s,%s,4326)
                  order by height_m desc nulls last,name nulls last
                  limit %s
                ) q
            """, (west,south,east,north,limit))
            features = cur.fetchone()["features"]
            return {"type":"FeatureCollection","features":features,"returned":len(features),"limit":limit}


# One-time, source-attributed OpenStreetMap bootstrap for the pilot corridor.
# Enable with OSM_BOOTSTRAP_INGEST=true in Render. OSM data is community-mapped
# reference GIS, not live traffic telemetry. Attribution: © OpenStreetMap contributors.
import json
import urllib.parse
import urllib.request
import threading
import time
from datetime import datetime, timezone

OSM_BBOX = (25.0600, 55.1200, 25.1050, 55.1750)  # south, west, north, east
OVERPASS_URL = "https://overpass-api.de/api/interpreter"
OSM_SOURCE_NAME = "OpenStreetMap – Dubai Marina / Sheikh Zayed Road pilot"


def _overpass(query: str) -> list[dict[str, Any]]:
    payload = urllib.parse.urlencode({"data": query}).encode()
    request = urllib.request.Request(
        OVERPASS_URL,
        data=payload,
        headers={"User-Agent": "DubaiUrbanIntelligence/0.1 (GIS research prototype)"},
        method="POST",
    )
    with urllib.request.urlopen(request, timeout=150) as response:
        data = json.loads(response.read().decode("utf-8"))
    return data.get("elements", [])


def _osm_geojson(element: dict[str, Any], polygon: bool) -> dict[str, Any] | None:
    coords = [[float(p["lon"]), float(p["lat"])] for p in element.get("geometry", [])]
    if polygon:
        if len(coords) < 4 or coords[0] != coords[-1]:
            return None
        return {"type": "Polygon", "coordinates": [coords]}
    if len(coords) < 2:
        return None
    return {"type": "LineString", "coordinates": coords}


def run_osm_bootstrap() -> dict[str, int]:
    south, west, north, east = OSM_BBOX
    bbox = f"{south},{west},{north},{east}"
    with database_connection() as conn:
        with conn.cursor() as cur:
            cur.execute("select count(*) as n from public.urban_roads")
            roads_existing = cur.fetchone()["n"]
            cur.execute("select count(*) as n from public.urban_buildings")
            buildings_existing = cur.fetchone()["n"]
            if roads_existing or buildings_existing:
                return {"skipped": 1, "roads_existing": roads_existing, "buildings_existing": buildings_existing}

            cur.execute(
                """insert into public.data_sources
                   (name, source_type, provider, source_url, license_name, attribution,
                    is_authorized, metadata)
                   values (%s, 'gis', 'OpenStreetMap',
                    'https://www.openstreetmap.org/copyright', 'Open Database License (ODbL)',
                    '© OpenStreetMap contributors', true,
                    %s::jsonb)
                   returning id""",
                (OSM_SOURCE_NAME, json.dumps({"coverage": "Dubai Marina and Sheikh Zayed Road pilot corridor",
                  "bbox_south_west_north_east": OSM_BBOX, "data_kind": "community-mapped reference GIS"})),
            )
            source_id = cur.fetchone()["id"]
            cur.execute(
                """insert into public.ingestion_runs
                   (data_source_id, status, metadata)
                   values (%s, 'running', %s::jsonb) returning id""",
                (source_id, json.dumps({"provider": "Overpass API", "started_by": "Render startup bootstrap"})),
            )
            run_id = cur.fetchone()["id"]
            conn.commit()

    try:
        roads = _overpass(f'[out:json][timeout:120];way["highway"]({bbox});out body geom;')
        buildings = _overpass(f'[out:json][timeout:120];way["building"]({bbox});out body geom;')
        road_rows = []
        for el in roads:
            geo = _osm_geojson(el, False)
            if not geo:
                continue
            tags = el.get("tags", {})
            try:
                lanes = int(tags["lanes"]) if str(tags.get("lanes", "")).isdigit() else None
            except Exception:
                lanes = None
            oneway = tags.get("oneway")
            road_rows.append((source_id, str(el["id"]), tags.get("name"),
                tags.get("highway"), lanes, oneway in ("yes", "1", "true") if oneway is not None else None,
                json.dumps(geo), json.dumps(tags)))

        building_rows = []
        for el in buildings:
            geo = _osm_geojson(el, True)
            if not geo:
                continue
            tags = el.get("tags", {})
            h = tags.get("height", "")
            try:
                height = float(str(h).replace("m", "").strip()) if h else None
            except ValueError:
                height = None
            lv = tags.get("building:levels", "")
            try:
                levels = int(float(lv)) if lv else None
            except ValueError:
                levels = None
            building_rows.append((source_id, str(el["id"]), tags.get("name"),
                tags.get("building"), height, levels, json.dumps(geo), json.dumps(tags)))

        inserted_roads = 0
        inserted_buildings = 0
        with database_connection() as conn:
            with conn.cursor() as cur:
                if road_rows:
                    cur.executemany(
                        """insert into public.urban_roads
                           (source_id, source_feature_id, name, road_class, lanes, one_way, geom, properties)
                           values (%s,%s,%s,%s,%s,%s,
                             extensions.ST_Multi(extensions.ST_GeomFromGeoJSON(%s))::extensions.geometry(MultiLineString,4326),
                             %s::jsonb)
                           on conflict (source_id, source_feature_id) do update set
                             name=excluded.name, road_class=excluded.road_class, lanes=excluded.lanes,
                             one_way=excluded.one_way, geom=excluded.geom, properties=excluded.properties""",
                        road_rows,
                    )
                    inserted_roads = len(road_rows)
                if building_rows:
                    cur.executemany(
                        """insert into public.urban_buildings
                           (source_id, source_feature_id, name, building_type, height_m, levels, geom, properties)
                           values (%s,%s,%s,%s,%s,%s,
                             extensions.ST_Multi(extensions.ST_GeomFromGeoJSON(%s))::extensions.geometry(MultiPolygon,4326),
                             %s::jsonb)
                           on conflict (source_id, source_feature_id) do update set
                             name=excluded.name, building_type=excluded.building_type,
                             height_m=excluded.height_m, levels=excluded.levels,
                             geom=excluded.geom, properties=excluded.properties""",
                        building_rows,
                    )
                    inserted_buildings = len(building_rows)
                cur.execute(
                    """update public.ingestion_runs set status='succeeded', finished_at=now(),
                       records_received=%s, records_inserted=%s,
                       metadata=metadata || %s::jsonb where id=%s""",
                    (len(roads) + len(buildings), inserted_roads + inserted_buildings,
                     json.dumps({"roads_received": len(roads), "buildings_received": len(buildings),
                       "roads_loaded": inserted_roads, "buildings_loaded": inserted_buildings}), run_id),
                )
            conn.commit()
        return {"roads_loaded": inserted_roads, "buildings_loaded": inserted_buildings}
    except Exception as exc:
        with database_connection() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """update public.ingestion_runs set status='failed', finished_at=now(),
                       error_summary=%s where id=%s""",
                    (str(exc)[:1500], run_id),
                )
            conn.commit()
        raise


@app.on_event("startup")
def optional_osm_bootstrap() -> None:
    if os.getenv("OSM_BOOTSTRAP_INGEST", "").lower() != "true":
        return
    def _worker() -> None:
        try:
            result = run_osm_bootstrap()
            print("OSM_BOOTSTRAP_RESULT=" + json.dumps(result))
        except Exception as exc:
            # Keep the API available even if the public Overpass service is temporarily unavailable.
            print("OSM_BOOTSTRAP_ERROR=" + str(exc)[:1500])
    threading.Thread(target=_worker, name="osm-bootstrap", daemon=True).start()


# Traffic simulation scenario registry. Runs are queued until a SUMO worker is deployed.
@app.get("/api/v1/traffic/scenarios")
def list_traffic_scenarios():
    with database_connection() as conn:
        with conn.cursor() as cur:
            cur.execute("""
                select id, name, description, scenario_config, created_at, updated_at
                from public.traffic_scenarios
                order by updated_at desc
                limit 100
            """)
            return cur.fetchall()


def require_write_key(api_key: str | None) -> None:
    expected = os.getenv("INGEST_API_KEY")
    if not expected or not api_key or not hmac.compare_digest(expected, api_key):
        raise HTTPException(status_code=401, detail="Valid API write key required")


@app.post("/api/v1/traffic/scenarios")
def create_traffic_scenario(payload: dict[str, Any], x_api_key: str | None = Header(default=None, alias="X-API-Key")):
    require_write_key(x_api_key)
    name = str(payload.get("name", "")).strip()
    if not name or len(name) > 160:
        raise HTTPException(status_code=400, detail="name is required and must be at most 160 characters")
    description = payload.get("description")
    config = payload.get("scenario_config", {})
    if not isinstance(config, dict):
        raise HTTPException(status_code=400, detail="scenario_config must be a JSON object")
    with database_connection() as conn:
        with conn.cursor() as cur:
            cur.execute("""
                insert into public.traffic_scenarios (name, description, scenario_config)
                values (%s, %s, %s::jsonb)
                returning id, name, description, scenario_config, created_at, updated_at
            """, (name, description, json.dumps(config)))
            return cur.fetchone()


@app.post("/api/v1/traffic/scenarios/{scenario_id}/runs")
def queue_simulation_run(scenario_id: str, payload: dict[str, Any] | None = None, x_api_key: str | None = Header(default=None, alias="X-API-Key")):
    require_write_key(x_api_key)
    metadata = payload or {}
    with database_connection() as conn:
        with conn.cursor() as cur:
            cur.execute("select id from public.traffic_scenarios where id = %s", (scenario_id,))
            if not cur.fetchone():
                raise HTTPException(status_code=404, detail="Traffic scenario not found")
            cur.execute("""
                insert into public.simulation_runs (scenario_id, engine, status, input_metadata)
                values (%s, 'sumo', 'queued', %s::jsonb)
                returning id, scenario_id, engine, status, requested_at
            """, (scenario_id, json.dumps(metadata)))
            return cur.fetchone()


@app.get("/api/v1/traffic/runs")
def list_simulation_runs(limit: int = 50):
    if limit < 1 or limit > 200:
        raise HTTPException(status_code=400, detail="limit must be between 1 and 200")
    with database_connection() as conn:
        with conn.cursor() as cur:
            cur.execute("""
                select r.id, r.scenario_id, s.name as scenario_name, r.engine, r.status,
                       r.requested_at, r.started_at, r.finished_at, r.error_summary
                from public.simulation_runs r
                join public.traffic_scenarios s on s.id = r.scenario_id
                order by r.requested_at desc
                limit %s
            """, (limit,))
            return cur.fetchall()


@app.get("/api/v1/traffic/runs/{run_id}/metrics")
def get_simulation_metrics(run_id: str):
    with database_connection() as conn:
        with conn.cursor() as cur:
            cur.execute("select id, status from public.simulation_runs where id = %s", (run_id,))
            run = cur.fetchone()
            if not run:
                raise HTTPException(status_code=404, detail="Simulation run not found")
            cur.execute("""
                select metric_name, metric_value, unit, segment_ref,
                       time_step_seconds, metadata
                from public.simulation_metrics
                where run_id = %s
                order by time_step_seconds nulls first, metric_name
            """, (run_id,))
            return {"run": run, "metrics": cur.fetchall()}


# Emergency & Civil Protection registry.
# Scenario runs are queued for a future validated evacuation engine; no route or
# safety result is fabricated by this API.
@app.get("/api/v1/emergency/scenarios")
def list_emergency_scenarios():
    with database_connection() as conn:
        with conn.cursor() as cur:
            cur.execute("""
                select id, name, hazard_type, description, scenario_config,
                       is_template, created_at, updated_at
                from public.emergency_scenarios
                order by hazard_type, name
                limit 100
            """)
            return cur.fetchall()


@app.get("/api/v1/emergency/shelters")
def list_emergency_shelters(
    verified_only: bool = True,
    west: float | None = None,
    south: float | None = None,
    east: float | None = None,
    north: float | None = None,
    limit: int = 500,
):
    if limit < 1 or limit > 1000:
        raise HTTPException(status_code=400, detail="limit must be between 1 and 1000")
    bounds = (west, south, east, north)
    if any(value is not None for value in bounds):
        if any(value is None for value in bounds):
            raise HTTPException(status_code=400, detail="west, south, east and north must be supplied together")
        if not (-180 <= west < east <= 180 and -90 <= south < north <= 90):
            raise HTTPException(status_code=400, detail="Invalid bounding box")
    with database_connection() as conn:
        with conn.cursor() as cur:
            cur.execute("""
                select id, name, shelter_type, capacity_people, accessibility,
                       verified, verification_source,
                       case when geom is null then null else ST_AsGeoJSON(geom)::json end as geometry
                from public.emergency_shelters
                where (%s = false or verified = true)
                  and (%s is null or geom && extensions.ST_MakeEnvelope(%s,%s,%s,%s,4326))
                order by verified desc, name
                limit %s
            """, (not verified_only, west, west, south, east, north, limit))
            return cur.fetchall()


@app.post("/api/v1/emergency/scenarios/{scenario_id}/runs")
def queue_evacuation_run(
    scenario_id: str,
    payload: dict[str, Any] | None = None,
    x_api_key: str | None = Header(default=None, alias="X-API-Key"),
):
    require_write_key(x_api_key)
    metadata = payload or {}
    with database_connection() as conn:
        with conn.cursor() as cur:
            cur.execute("select id from public.emergency_scenarios where id = %s", (scenario_id,))
            if not cur.fetchone():
                raise HTTPException(status_code=404, detail="Emergency scenario not found")
            cur.execute("""
                insert into public.evacuation_runs (scenario_id, engine, status, input_metadata)
                values (%s, 'evacuation-planner', 'queued', %s::jsonb)
                returning id, scenario_id, engine, status, requested_at
            """, (scenario_id, json.dumps(metadata)))
            return cur.fetchone()


@app.get("/api/v1/emergency/runs")
def list_evacuation_runs(limit: int = 50):
    if limit < 1 or limit > 200:
        raise HTTPException(status_code=400, detail="limit must be between 1 and 200")
    with database_connection() as conn:
        with conn.cursor() as cur:
            cur.execute("""
                select r.id, r.scenario_id, s.name as scenario_name, s.hazard_type,
                       r.engine, r.status, r.requested_at, r.started_at,
                       r.finished_at, r.results_summary, r.error_summary
                from public.evacuation_runs r
                join public.emergency_scenarios s on s.id = r.scenario_id
                order by r.requested_at desc
                limit %s
            """, (limit,))
            return cur.fetchall()


# TomTom live traffic sampling.
# This endpoint samples a small set of major pilot-corridor roads. The values
# are provider observations, not measurements from every road in the city.
from concurrent.futures import ThreadPoolExecutor, as_completed
from urllib.error import HTTPError, URLError

_TOMTOM_TILE_CACHE: dict[tuple[int, int, int, str], tuple[float, bytes]] = {}
_TOMTOM_TILE_CACHE_LOCK = threading.Lock()
_TOMTOM_TILE_CACHE_TTL_SECONDS = 180
_TOMTOM_TILE_CACHE_MAX_ITEMS = 1200

_TOMTOM_CACHE: dict[str, Any] = {"fetched_at": None, "payload": None}
_TOMTOM_CACHE_LOCK = threading.Lock()
_TOMTOM_CACHE_TTL_SECONDS = 600
_TOMTOM_SAMPLE_LIMIT = 5


def _tomtom_flow_sample(road: dict[str, Any], api_key: str) -> dict[str, Any]:
    params = urllib.parse.urlencode({
        "key": api_key,
        "point": f"{road['lat']},{road['lon']}",
        "unit": "KMPH",
    })
    url = (
        "https://api.tomtom.com/traffic/services/4/"
        f"flowSegmentData/absolute/14/json?{params}"
    )
    request = urllib.request.Request(
        url,
        headers={"User-Agent": "DubaiUrbanIntelligence/0.2"},
    )
    with urllib.request.urlopen(request, timeout=12) as response:
        data = json.loads(response.read().decode("utf-8"))
    flow = data.get("flowSegmentData", {})
    if not flow or flow.get("currentSpeed") is None:
        raise ValueError("TomTom response did not contain flow data")
    return {
        "road_id": str(road["id"]),
        "road_name": road.get("name") or "Unnamed major road",
        "road_class": road.get("road_class"),
        "lat": float(road["lat"]),
        "lon": float(road["lon"]),
        "current_speed_kph": float(flow["currentSpeed"]),
        "free_flow_speed_kph": float(flow["freeFlowSpeed"]) if flow.get("freeFlowSpeed") is not None else None,
        "current_travel_time_seconds": float(flow["currentTravelTime"]) if flow.get("currentTravelTime") is not None else None,
        "free_flow_travel_time_seconds": float(flow["freeFlowTravelTime"]) if flow.get("freeFlowTravelTime") is not None else None,
        "confidence": float(flow["confidence"]) if flow.get("confidence") is not None else None,
        "road_closure": bool(flow.get("roadClosure", False)),
        "provider": "TomTom Traffic Flow API",
    }


def _fetch_tomtom_live_traffic() -> dict[str, Any]:
    api_key = os.getenv("TOMTOM_API_KEY")
    if not api_key:
        raise HTTPException(status_code=503, detail="TomTom traffic key is not configured.")

    with _TOMTOM_CACHE_LOCK:
        fetched_at = _TOMTOM_CACHE.get("fetched_at")
        cached = _TOMTOM_CACHE.get("payload")
        if fetched_at and cached and (datetime.now(timezone.utc) - fetched_at).total_seconds() < _TOMTOM_CACHE_TTL_SECONDS:
            return cached

    with database_connection() as conn:
        with conn.cursor() as cur:
            cur.execute("""
                with ranked_roads as (
                    select id, name, road_class,
                           ST_Y(ST_PointOnSurface(geom)) as lat,
                           ST_X(ST_PointOnSurface(geom)) as lon,
                           row_number() over (
                               partition by road_class
                               order by ST_Length(geom::extensions.geography) desc, id
                           ) as class_rank
                    from public.urban_roads
                    where road_class in ('motorway','trunk','primary','secondary','tertiary')
                )
                select id, name, road_class, lat, lon
                from ranked_roads
                where class_rank <= 2
                order by class_rank,
                    case road_class
                        when 'motorway' then 1 when 'trunk' then 2
                        when 'primary' then 3 when 'secondary' then 4 else 5 end
                limit %s
            """, (_TOMTOM_SAMPLE_LIMIT,))
            roads = cur.fetchall()

    samples: list[dict[str, Any]] = []
    errors: list[str] = []
    with ThreadPoolExecutor(max_workers=3) as pool:
        futures = {pool.submit(_tomtom_flow_sample, road, api_key): road for road in roads}
        for future in as_completed(futures):
            road = futures[future]
            try:
                samples.append(future.result())
            except HTTPError as exc:
                errors.append(f"{road.get('name') or road['id']}: provider HTTP {exc.code}")
            except (URLError, TimeoutError, ValueError, KeyError) as exc:
                errors.append(f"{road.get('name') or road['id']}: {str(exc)[:160]}")
            except Exception as exc:
                errors.append(f"{road.get('name') or road['id']}: {str(exc)[:160]}")

    observed_at = datetime.now(timezone.utc)
    if samples:
        with database_connection() as conn:
            with conn.cursor() as cur:
                for sample in samples:
                    cur.execute("""
                        insert into public.traffic_observations
                          (road_id, observed_at, speed_kph, travel_time_seconds,
                           geom, quality_status, properties)
                        values
                          (%s, %s, %s, %s,
                           extensions.ST_SetSRID(extensions.ST_MakePoint(%s,%s),4326),
                           'unverified', %s::jsonb)
                    """, (
                        sample["road_id"], observed_at, sample["current_speed_kph"],
                        sample["current_travel_time_seconds"], sample["lon"], sample["lat"],
                        json.dumps({
                            "provider": "TomTom Traffic Flow API",
                            "free_flow_speed_kph": sample["free_flow_speed_kph"],
                            "free_flow_travel_time_seconds": sample["free_flow_travel_time_seconds"],
                            "confidence": sample["confidence"],
                            "road_closure": sample["road_closure"],
                            "road_name": sample["road_name"],
                            "road_class": sample["road_class"],
                            "measurement_type": "provider_observation",
                        }),
                    ))
            conn.commit()

    features = [{
        "type": "Feature",
        "geometry": {"type": "Point", "coordinates": [sample["lon"], sample["lat"]]},
        "properties": {
            key: value for key, value in sample.items()
            if key not in ("lat", "lon")
        } | {"observed_at": observed_at.isoformat(), "quality_status": "unverified"},
    } for sample in samples]

    payload = {
        "provider": "TomTom Traffic Flow API",
        "data_mode": "provider_live_observations" if samples else "unavailable",
        "observed_at": observed_at.isoformat() if samples else None,
        "sample_count": len(samples),
        "requested_samples": len(roads),
        "failed_samples": len(errors),
        "errors": errors[:6],
        "cache_ttl_seconds": _TOMTOM_CACHE_TTL_SECONDS,
        "features": features,
        "disclaimer": "Live provider observations sampled at selected major-road points only; not full-network coverage. Confidence and freshness vary by segment.",
    }
    if samples:
        with _TOMTOM_CACHE_LOCK:
            _TOMTOM_CACHE["fetched_at"] = observed_at
            _TOMTOM_CACHE["payload"] = payload
    return payload


@app.post("/api/v1/traffic/route")
def calculate_live_traffic_route(request: TrafficRouteRequest):
    """Calculate a traffic-aware road route using TomTom, keeping the API key server-side."""
    api_key = os.getenv("TOMTOM_API_KEY")
    if not api_key:
        raise HTTPException(status_code=503, detail="TomTom routing is not configured.")
    origin = (request.origin_lat, request.origin_lon)
    destination = (request.destination_lat, request.destination_lon)
    if origin == destination:
        raise HTTPException(status_code=400, detail="Origin and destination must be different.")
    # Keep this public pilot endpoint inside the Dubai/UAE operating area.
    for lat, lon in (origin, destination):
        if not (24.5 <= lat <= 25.6 and 54.8 <= lon <= 56.0):
            raise HTTPException(status_code=400, detail="Route points must be within the Dubai pilot region.")
    locations = f"{origin[0]:.6f},{origin[1]:.6f}:{destination[0]:.6f},{destination[1]:.6f}"
    query = urllib.parse.urlencode({
        "key": api_key,
        "traffic": "true",
        "routeType": "fastest",
        "travelMode": "car",
        "maxAlternatives": 2,
        "routeRepresentation": "polyline",
        "sectionType": "traffic",
    })
    url = f"https://api.tomtom.com/routing/1/calculateRoute/{locations}/json?{query}"
    outbound = urllib.request.Request(
        url,
        headers={"Accept": "application/json", "User-Agent": "DubaiUrbanIntelligence/0.2"},
        method="GET",
    )
    try:
        with urllib.request.urlopen(outbound, timeout=20) as response:
            payload = json.loads(response.read().decode("utf-8"))
    except HTTPError as exc:
        if exc.code in (400, 404):
            raise HTTPException(status_code=422, detail="TomTom could not find a drivable route between these points.") from exc
        if exc.code in (401, 403):
            raise HTTPException(status_code=502, detail="TomTom rejected the routing request. Check the provider product entitlement.") from exc
        raise HTTPException(status_code=502, detail=f"TomTom routing provider returned HTTP {exc.code}.") from exc
    except (URLError, TimeoutError) as exc:
        raise HTTPException(status_code=504, detail="TomTom routing did not respond in time.") from exc
    except (ValueError, KeyError) as exc:
        raise HTTPException(status_code=502, detail="TomTom returned an invalid routing response.") from exc

    routes = []
    for index, item in enumerate(payload.get("routes", [])[:3]):
        summary = item.get("summary", {})
        coordinates = []
        for leg in item.get("legs", []):
            for point in leg.get("points", []):
                try:
                    coordinates.append([float(point["longitude"]), float(point["latitude"])])
                except (KeyError, TypeError, ValueError):
                    continue
        if len(coordinates) < 2:
            continue
        routes.append({
            "id": index,
            "geometry": {"type": "LineString", "coordinates": coordinates},
            "distance_km": round(float(summary.get("lengthInMeters", 0)) / 1000, 2),
            "travel_time_seconds": int(summary.get("travelTimeInSeconds", 0)),
            "traffic_delay_seconds": int(summary.get("trafficDelayInSeconds", 0)),
            "departure_time": summary.get("departureTime"),
            "arrival_time": summary.get("arrivalTime"),
        })
    if not routes:
        raise HTTPException(status_code=502, detail="TomTom did not return a usable route geometry.")
    return {
        "provider": "TomTom Routing API",
        "data_mode": "traffic_aware_route_estimate",
        "traffic_enabled": True,
        "route_count": len(routes),
        "routes": routes,
        "origin": [request.origin_lon, request.origin_lat],
        "destination": [request.destination_lon, request.destination_lat],
        "observed_at": datetime.now(timezone.utc).isoformat(),
        "coverage_note": "Provider traffic-aware routing for the selected origin and destination. ETA can change with traffic and provider coverage.",
    }


@app.get("/api/v1/traffic/tiles/flow/{z}/{x}/{y}")
def tomtom_traffic_flow_tile(z: int, x: int, y: int, style: str = "dark"):
    """Secure, short-lived cache proxy for citywide TomTom Orbis live-flow raster tiles."""
    if not 5 <= z <= 22:
        raise HTTPException(status_code=400, detail="Traffic tile zoom must be between 5 and 22.")
    max_index = (1 << z) - 1
    if not (0 <= x <= max_index and 0 <= y <= max_index):
        raise HTTPException(status_code=400, detail="Traffic tile x/y is outside the zoom grid.")
    if style not in ("light", "dark"):
        raise HTTPException(status_code=400, detail="Traffic tile style must be 'light' or 'dark'.")
    api_key = os.getenv("TOMTOM_API_KEY")
    if not api_key:
        raise HTTPException(status_code=503, detail="TomTom traffic tiles are not configured.")
    cache_key = (z, x, y, style)
    now = time.monotonic()
    with _TOMTOM_TILE_CACHE_LOCK:
        cached = _TOMTOM_TILE_CACHE.get(cache_key)
        if cached and now - cached[0] < _TOMTOM_TILE_CACHE_TTL_SECONDS:
            return Response(
                content=cached[1],
                media_type="image/png",
                headers={"Cache-Control": "public, max-age=120", "X-Traffic-Source": "TomTom Orbis v2", "X-Traffic-Cache": "HIT"},
            )

    url = (
        f"https://api.tomtom.com/maps/orbis/traffic/flow/raster/tile/"
        f"{z}/{x}/{y}?apiVersion=2&style={style}&tileSize=256"
    )
    outbound = urllib.request.Request(
        url,
        headers={
            "TomTom-Api-Key": api_key,
            "TomTom-Api-Version": "2",
            "Accept": "image/png",
            "User-Agent": "DubaiUrbanIntelligence/0.2",
        },
        method="GET",
    )
    try:
        with urllib.request.urlopen(outbound, timeout=12) as response:
            image_bytes = response.read()
            content_type = response.headers.get("Content-Type", "")
            if not content_type.startswith("image/png") or not image_bytes:
                raise HTTPException(status_code=502, detail="TomTom returned an invalid traffic tile.")
    except HTTPError as exc:
        if exc.code in (401, 403):
            raise HTTPException(status_code=502, detail="TomTom rejected the traffic-tile request; verify API product entitlement.") from exc
        if exc.code == 429:
            raise HTTPException(status_code=503, detail="TomTom traffic-tile quota or rate limit has been reached.") from exc
        raise HTTPException(status_code=502, detail=f"TomTom traffic-tile provider returned HTTP {exc.code}.") from exc
    except (URLError, TimeoutError) as exc:
        raise HTTPException(status_code=504, detail="TomTom traffic tile request timed out.") from exc

    with _TOMTOM_TILE_CACHE_LOCK:
        expired = [key for key, value in _TOMTOM_TILE_CACHE.items() if now - value[0] >= _TOMTOM_TILE_CACHE_TTL_SECONDS]
        for key in expired:
            _TOMTOM_TILE_CACHE.pop(key, None)
        if len(_TOMTOM_TILE_CACHE) >= _TOMTOM_TILE_CACHE_MAX_ITEMS:
            oldest = min(_TOMTOM_TILE_CACHE, key=lambda key: _TOMTOM_TILE_CACHE[key][0])
            _TOMTOM_TILE_CACHE.pop(oldest, None)
        _TOMTOM_TILE_CACHE[cache_key] = (time.monotonic(), image_bytes)
    return Response(
        content=image_bytes,
        media_type="image/png",
        headers={"Cache-Control": "public, max-age=120", "X-Traffic-Source": "TomTom Orbis v2", "X-Traffic-Cache": "MISS"},
    )


@app.get("/api/v1/traffic/live")
def live_traffic():
    return _fetch_tomtom_live_traffic()


@app.get("/api/v1/traffic/live/status")
def live_traffic_status():
    cached = _TOMTOM_CACHE.get("payload")
    fetched_at = _TOMTOM_CACHE.get("fetched_at")
    age_seconds = (datetime.now(timezone.utc) - fetched_at).total_seconds() if fetched_at else None
    return {
        "configured": bool(os.getenv("TOMTOM_API_KEY")),
        "has_cached_observations": bool(cached and cached.get("sample_count")),
        "last_observed_at": cached.get("observed_at") if cached else None,
        "sample_count": cached.get("sample_count", 0) if cached else 0,
        "cache_age_seconds": round(age_seconds) if age_seconds is not None else None,
        "status": "available" if cached and age_seconds is not None and age_seconds < _TOMTOM_CACHE_TTL_SECONDS else ("configured_waiting_for_first_fetch" if os.getenv("TOMTOM_API_KEY") else "not_configured"),
    }
