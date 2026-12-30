# Dubai Urban Intelligence API

FastAPI service for the Dubai Urban Intelligence platform.

## Endpoints
- `GET /health` — API and database connectivity
- `GET /api/v1/platform` — capability and data-integrity status
- `GET /api/v1/summary` — spatial dataset counts
- `GET /api/v1/roads?limit=100` — road features with GeoJSON geometry
- `GET /api/v1/buildings?limit=100` — building features with GeoJSON geometry

Set `DATABASE_URL` to the Supabase Postgres connection string after the database is active and the PostGIS migration has been applied. Never commit database credentials. Until configured, spatial endpoints return HTTP 503 rather than fabricated data.

Run: `uvicorn main:app --host 0.0.0.0 --port 10000`
