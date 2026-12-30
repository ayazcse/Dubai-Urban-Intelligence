import os
from typing import Any

import psycopg
from fastapi import FastAPI, HTTPException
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
            "live_traffic": False,
            "traffic_simulation": False,
            "bim_ingestion": False,
        },
        "data_integrity": "No synthetic measurements are represented as live telemetry.",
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
