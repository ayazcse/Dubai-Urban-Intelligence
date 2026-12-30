# Dubai Urban Intelligence

A cloud-first urban intelligence platform for geospatial analysis, BIM/GIS asset context, traffic simulation, and operational decision support.

## Current milestone
- React + TypeScript + Vite application shell
- Interactive Dubai map using MapLibre GL JS and OpenFreeMap vector tiles
- 3D building extrusion layer where source tiles provide building attributes
- Explicit distinction between verified geographic context and simulated/placeholder operational metrics

## Planned architecture
- Frontend: React, TypeScript, MapLibre GL JS (3D geospatial view)
- Geospatial services: Python, FastAPI, PostgreSQL + PostGIS
- Traffic simulation: Eclipse SUMO, executed by cloud workers
- BIM: IFC model ingestion and asset metadata; detailed authoring models only where verified source files are available
- Analytics: Python, SQL, statistical analysis and validated forecasting models
- Deployment: Vercel frontend, Render API/workers, Supabase/PostgreSQL

## Data integrity
This project must not present synthetic traffic as live traffic. Every operational feed must record source, timestamp, geographic coverage, and freshness. BIM/GIS geometry must carry provenance and accuracy metadata. No official Dubai traffic feed is assumed to be available until access is verified.

## Development
```bash
npm install
npm run dev
npm run build
```

## Current status
Foundation implementation in progress. The map uses public OpenFreeMap vector tiles; availability and terms are subject to the provider's policies. No live traffic feed, operational BIM dataset, or calibrated SUMO network is claimed at this stage.
