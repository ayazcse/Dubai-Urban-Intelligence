import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from "react";
import maplibregl, { Map as MapLibreMap } from "maplibre-gl";
const IfcBimViewer = lazy(() => import("./components/IfcBimViewer"));
import type CityVehiclesLayer from "./components/CityVehiclesLayer";
import { Activity, BarChart3, Building2, ChevronDown, Compass, Layers3, LocateFixed, MapPinned, Menu, Minus, Navigation, Plus, Radio, Route, Search, Settings2, ShieldAlert, ShieldCheck, Timer, Waves, X } from "lucide-react";

const DUBAI: [number, number] = [55.1396, 25.0800];
const API_BASE = "https://dubai-urban-intelligence-api.onrender.com";

type TrafficRoutePoint = { lat: number; lon: number };
type TrafficRoute = { id: number; geometry: { type: "LineString"; coordinates: [number, number][] }; distance_km: number; travel_time_seconds: number; traffic_delay_seconds: number; arrival_time?: string | null };
type TrafficRouteResponse = { provider: string; data_mode: string; route_count: number; routes: TrafficRoute[]; origin: [number, number]; destination: [number, number]; observed_at: string; coverage_note: string };

type TrafficAnalytics = {
  total_observations: number;
  hours: number;
  series: Array<{ bucket: string; avg_speed_kph: number | null; sample_count: number; roads_observed: number }>;
  latest_roads: Array<{ road_id: string; road_name: string; road_class: string | null; speed_kph: number; free_flow_speed_kph: number | null; confidence: number | null; road_closure: boolean; observed_at: string; quality_status: string }>;
  coverage_note: string;
};

export default function App() {
  const mapContainer = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const vehicleLayerRef = useRef<CityVehiclesLayer | null>(null);
  const [mapReady, setMapReady] = useState(false);
  const [showBuildings, setShowBuildings] = useState(true);
  const [showBim3D, setShowBim3D] = useState(true);
  const [showRoads, setShowRoads] = useState(true);
  const [showVehicles, setShowVehicles] = useState(true);
  const [showTraffic, setShowTraffic] = useState(true);
  const [showNetworkTraffic, setShowNetworkTraffic] = useState(false);
  const [layersOpen, setLayersOpen] = useState(false);
  const [showBimWorkspace, setShowBimWorkspace] = useState(false);
  const [camera3D, setCamera3D] = useState(true);
  const [selectedAsset, setSelectedAsset] = useState<Record<string, unknown> | null>(null);
  const [panelOpen, setPanelOpen] = useState(true);
  const [gisStats, setGisStats] = useState<{roads:number;buildings:number} | null>(null);
  const [gisLoaded, setGisLoaded] = useState(false);
  const [gisError, setGisError] = useState("");
  const [liveTraffic, setLiveTraffic] = useState<{provider:string;data_mode:string;observed_at:string|null;sample_count:number;requested_samples:number;failed_samples:number;features:any[];disclaimer:string}|null>(null);
  const [liveTrafficError, setLiveTrafficError] = useState("");
  const [trafficScenarios, setTrafficScenarios] = useState<Array<{id:string;name:string;description:string|null;scenario_config:Record<string,unknown>}>>([]);
  const [trafficScenarioError, setTrafficScenarioError] = useState("");
  const [trafficRuns, setTrafficRuns] = useState<Array<{id:string;scenario_id:string;scenario_name:string;status:string;requested_at:string;metrics?:Array<{metric_name:string;metric_value:number;unit:string}>}>>([]);
  const [trafficRunsError, setTrafficRunsError] = useState("");
  const [trafficAnalytics, setTrafficAnalytics] = useState<TrafficAnalytics | null>(null);
  const [trafficAnalyticsError, setTrafficAnalyticsError] = useState("");
  const [routeMode, setRouteMode] = useState(false);
  const [routeOrigin, setRouteOrigin] = useState<TrafficRoutePoint | null>(null);
  const [routeData, setRouteData] = useState<TrafficRouteResponse | null>(null);
  const [routeStatus, setRouteStatus] = useState("");
  const [routeError, setRouteError] = useState("");
  const [selectedRouteIndex, setSelectedRouteIndex] = useState(0);
  const [emergencyScenarios, setEmergencyScenarios] = useState<Array<{id:string;name:string;hazard_type:string;description:string|null;scenario_config:Record<string,unknown>}>>([]);
  const [emergencyError, setEmergencyError] = useState("");

  useEffect(() => {
    fetch(`${API_BASE}/api/v1/traffic/scenarios`)
      .then((response) => {
        if (!response.ok) throw new Error("Scenario API unavailable");
        return response.json();
      })
      .then((data) => setTrafficScenarios(Array.isArray(data) ? data : []))
      .catch((error) => setTrafficScenarioError(error instanceof Error ? error.message : "Scenario list unavailable"));
  }, []);

  useEffect(() => {
    let active = true;
    const loadLiveTraffic = async () => {
      try {
        const response = await fetch(`${API_BASE}/api/v1/traffic/live`);
        if (!response.ok) {
          const body = await response.json().catch(() => ({}));
          throw new Error(body.detail || `Traffic API error (${response.status})`);
        }
        const data = await response.json();
        if (active) { setLiveTraffic(data); setLiveTrafficError(""); }
      } catch (error) {
        if (active) setLiveTrafficError(error instanceof Error ? error.message : "Live traffic unavailable");
      }
    };
    void loadLiveTraffic();
    const interval = window.setInterval(loadLiveTraffic, 15 * 60 * 1000);
    return () => { active = false; window.clearInterval(interval); };
  }, []);

  useEffect(() => {
    const loadTrafficRuns = async () => {
      try {
        const response = await fetch(`${API_BASE}/api/v1/traffic/runs?limit=20`);
        if (!response.ok) throw new Error("Simulation run history unavailable");
        const runs = await response.json();
        const enriched = await Promise.all((Array.isArray(runs) ? runs : []).map(async (run: {id:string;scenario_id:string;scenario_name:string;status:string;requested_at:string}) => {
          try {
            const resultResponse = await fetch(`${API_BASE}/api/v1/traffic/runs/${run.id}/metrics`);
            if (!resultResponse.ok) return run;
            const result = await resultResponse.json();
            return { ...run, metrics: Array.isArray(result.metrics) ? result.metrics : [] };
          } catch { return run; }
        }));
        setTrafficRuns(enriched);
      } catch (error) {
        setTrafficRunsError(error instanceof Error ? error.message : "Simulation results unavailable");
      }
    };
    void loadTrafficRuns();
  }, []);

  useEffect(() => {
    let active = true;
    const loadTrafficAnalytics = async () => {
      try {
        const response = await fetch(`${API_BASE}/api/v1/analytics/traffic?hours=24`);
        if (!response.ok) throw new Error(`Analytics API error (${response.status})`);
        const data = await response.json();
        if (active) { setTrafficAnalytics(data); setTrafficAnalyticsError(""); }
      } catch (error) {
        if (active) setTrafficAnalyticsError(error instanceof Error ? error.message : "Traffic analytics unavailable");
      }
    };
    void loadTrafficAnalytics();
    const interval = window.setInterval(loadTrafficAnalytics, 5 * 60 * 1000);
    return () => { active = false; window.clearInterval(interval); };
  }, []);

  useEffect(() => {
    fetch(`${API_BASE}/api/v1/emergency/scenarios`)
      .then((response) => { if (!response.ok) throw new Error("Emergency API unavailable"); return response.json(); })
      .then((data) => setEmergencyScenarios(Array.isArray(data) ? data : []))
      .catch((error) => setEmergencyError(error instanceof Error ? error.message : "Emergency scenarios unavailable"));
  }, []);

  useEffect(() => {
    if (!mapContainer.current || mapRef.current) return;
    const map = new maplibregl.Map({
      container: mapContainer.current,
      style: "https://tiles.openfreemap.org/styles/liberty",
      center: DUBAI,
      zoom: 13.1,
      pitch: 58,
      bearing: -18,
      canvasContextAttributes: { antialias: true },
      attributionControl: false,
    });
    mapRef.current = map;
    map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), "bottom-right");
    map.addControl(new maplibregl.ScaleControl({ unit: "metric" }), "bottom-left");
    map.on("load", () => {
      const layers = map.getStyle().layers ?? [];
      const labelLayer = layers.find((layer) => layer.type === "symbol" && layer.layout?.["text-field"]);
      const labelId = labelLayer?.id;
      const buildingLayer = layers.find((layer) => layer.type === "fill-extrusion");
      if (buildingLayer) {
        map.setPaintProperty(buildingLayer.id, "fill-extrusion-opacity", 0.88);
      } else {
        const sourceId = Object.keys(map.getStyle().sources).find((id) => {
          const source = map.getStyle().sources[id] as { type?: string };
          return source.type === "vector";
        });
        if (sourceId) {
          const sourceLayer = "building";
          try {
            map.addLayer({
              id: "dui-3d-buildings",
              source: sourceId,
              "source-layer": sourceLayer,
              type: "fill-extrusion",
              minzoom: 12,
              paint: {
                "fill-extrusion-color": ["interpolate", ["linear"], ["coalesce", ["get", "render_height"], ["get", "height"], 12], 0, "#52677e", 80, "#1d91a6", 220, "#45c7d4"],
                "fill-extrusion-height": ["coalesce", ["get", "render_height"], ["get", "height"], 8],
                "fill-extrusion-base": ["coalesce", ["get", "render_min_height"], ["get", "min_height"], 0],
                "fill-extrusion-opacity": 0.88,
              },
            }, labelId);
          } catch { /* Style may already include a provider-specific building layer. */ }
        }
      }
      const loadGIS = async () => {
        try {
          const [summaryResponse, roadsResponse, buildingsResponse] = await Promise.all([
            fetch(`${API_BASE}/api/v1/summary`),
            fetch(`${API_BASE}/api/v1/roads/geojson?limit=10000`),
            fetch(`${API_BASE}/api/v1/buildings/geojson?limit=10000`),
          ]);
          if (!summaryResponse.ok || !roadsResponse.ok || !buildingsResponse.ok) {
            throw new Error("GIS API returned an unsuccessful response");
          }
          const summary = await summaryResponse.json();
          const roads = await roadsResponse.json();
          const buildings = await buildingsResponse.json();
          const roadFeatures = roads.features ?? [];
          const buildingFeatures = buildings.features ?? [];
          map.addSource("dui-osm-roads-source", {
            type: "geojson",
            data: { type: "FeatureCollection", features: roadFeatures } as any,
          });
          map.addSource("dui-osm-buildings-source", {
            type: "geojson",
            data: { type: "FeatureCollection", features: buildingFeatures } as any,
          });
          map.addLayer({
            id: "dui-osm-building-footprints",
            type: "fill",
            source: "dui-osm-buildings-source",
            paint: { "fill-color": "#38aeb7", "fill-opacity": 0.24, "fill-outline-color": "#65d5d5" },
          }, labelId);
          const inspectBuilding = (event: maplibregl.MapMouseEvent) => {
            const feature = map.queryRenderedFeatures(event.point, { layers: ["dui-osm-building-footprints"] })[0];
            if (!feature) return;
            const props = feature.properties ?? {};
            setSelectedAsset(props as Record<string, unknown>);
            const card = document.createElement("div");
            card.style.cssText = "font:12px/1.55 system-ui;min-width:190px;color:#102033";
            const heading = document.createElement("strong");
            heading.textContent = String(props.name || props.building || "Mapped building");
            card.appendChild(heading);
            const details = document.createElement("div");
            details.textContent = "Height: " + String(props.height_m || props.height || "not mapped") + " · Levels: " + String(props.levels || "not mapped");
            card.appendChild(details);
            const source = document.createElement("small");
            source.textContent = "OpenStreetMap GIS attributes · not an IFC/BIM model";
            card.appendChild(source);
            new maplibregl.Popup({ maxWidth: "280px" }).setLngLat(event.lngLat).setDOMContent(card).addTo(map);
          };
          map.on("click", "dui-osm-building-footprints", inspectBuilding);
          map.on("mouseenter", "dui-osm-building-footprints", () => { map.getCanvas().style.cursor = "pointer"; });
          map.on("mouseleave", "dui-osm-building-footprints", () => { map.getCanvas().style.cursor = ""; });
          map.addLayer({
            id: "dui-osm-building-extrusions",
            type: "fill-extrusion",
            source: "dui-osm-buildings-source",
            minzoom: 13,
            filter: ["any", [">", ["coalesce", ["get", "height_m"], 0], 0], [">", ["coalesce", ["get", "levels"], 0], 0]],
            paint: {
              "fill-extrusion-color": ["interpolate", ["linear"], ["coalesce", ["get", "height_m"], ["*", ["to-number", ["get", "levels"]], 3], 0], 0, "#277f91", 60, "#1c9ead", 180, "#55d5d4"],
              "fill-extrusion-height": ["coalesce", ["get", "height_m"], ["*", ["to-number", ["get", "levels"]], 3], 0],
              "fill-extrusion-base": 0,
              "fill-extrusion-opacity": 0.82,
            },
          }, labelId);
          map.addLayer({
            id: "dui-osm-roads",
            type: "line",
            source: "dui-osm-roads-source",
            paint: {
              "line-color": ["match", ["get", "road_class"], "motorway", "#f0b86c", "trunk", "#e4a96b", "primary", "#f2d08a", "#61bfc6"],
              "line-width": ["interpolate", ["linear"], ["zoom"], 11, 1, 15, 3.2],
              "line-opacity": 0.9,
            },
          }, labelId);

          // Georeferenced 3D vehicle meshes render directly in this MapLibre scene.
          // Routes follow imported OSM road geometries; motion is synthetic, not telemetry.
          const { default: CityVehiclesLayerClass } = await import("./components/CityVehiclesLayer");
          const cityVehicles = new CityVehiclesLayerClass();
          vehicleLayerRef.current = cityVehicles;
          map.addLayer(cityVehicles);
          cityVehicles.setRoadFeatures(roadFeatures);
          cityVehicles.setVisible(showVehicles);
          setGisStats(summary);
          setGisLoaded(true);
        } catch (error) {
          setGisError(error instanceof Error ? error.message : "GIS data could not be loaded");
        }
      };
      setMapReady(true);
      void loadGIS();
    });
    return () => { vehicleLayerRef.current = null; map.remove(); mapRef.current = null; };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || !routeMode) return;
    const chooseRoutePoint = async (event: maplibregl.MapMouseEvent) => {
      const point = { lat: Number(event.lngLat.lat.toFixed(6)), lon: Number(event.lngLat.lng.toFixed(6)) };
      if (!routeOrigin) {
        setRouteOrigin(point);
        setRouteStatus("Origin selected. Click a destination on the map.");
        return;
      }
      const origin = routeOrigin;
      setRouteStatus("Requesting traffic-aware route from TomTom…");
      setRouteError("");
      try {
        const response = await fetch(`${API_BASE}/api/v1/traffic/route`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            origin_lat: origin.lat, origin_lon: origin.lon,
            destination_lat: point.lat, destination_lon: point.lon,
          }),
        });
        const result = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(result.detail || `Route API error (${response.status})`);
        setRouteData(result as TrafficRouteResponse);
        setSelectedRouteIndex(0);
        setRouteStatus(`${result.route_count || 1} route option(s) received from TomTom`);
        setRouteMode(false);
        setRouteOrigin(null);
      } catch (error) {
        setRouteError(error instanceof Error ? error.message : "Route calculation failed");
        setRouteStatus("Route calculation failed. Select the destination again.");
        setRouteOrigin(origin);
      }
    };
    map.getCanvas().style.cursor = "crosshair";
    map.on("click", chooseRoutePoint);
    return () => {
      map.off("click", chooseRoutePoint);
      map.getCanvas().style.cursor = "";
    };
  }, [mapReady, routeMode, routeOrigin]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    if (!routeData) {
      if (map.getLayer("dui-live-route-stop-circles")) map.removeLayer("dui-live-route-stop-circles");
      if (map.getLayer("dui-live-route-line")) map.removeLayer("dui-live-route-line");
      if (map.getLayer("dui-live-route-casing")) map.removeLayer("dui-live-route-casing");
      if (map.getSource("dui-live-route-stops")) map.removeSource("dui-live-route-stops");
      if (map.getSource("dui-live-route-source")) map.removeSource("dui-live-route-source");
      return;
    }
    const routeFeatures = routeData.routes.map((route) => ({
      type: "Feature",
      geometry: route.geometry,
      properties: { route_id: route.id },
    }));
    const routeCollection = { type: "FeatureCollection", features: routeFeatures } as any;
    const routeSource = map.getSource("dui-live-route-source") as maplibregl.GeoJSONSource | undefined;
    const stopCollection = { type: "FeatureCollection", features: [
      { type: "Feature", geometry: { type: "Point", coordinates: routeData.origin }, properties: { label: "START" } },
      { type: "Feature", geometry: { type: "Point", coordinates: routeData.destination }, properties: { label: "DESTINATION" } },
    ] } as any;
    if (routeSource) {
      routeSource.setData(routeCollection);
      const stopSource = map.getSource("dui-live-route-stops") as maplibregl.GeoJSONSource | undefined;
      stopSource?.setData(stopCollection);
    } else {
      map.addSource("dui-live-route-source", { type: "geojson", data: routeCollection });
      map.addLayer({
        id: "dui-live-route-casing", type: "line", source: "dui-live-route-source",
        paint: { "line-color": "#07131f", "line-width": ["case", ["==", ["get", "route_id"], selectedRouteIndex], 11, 7], "line-opacity": 0.88 },
      });
      map.addLayer({
        id: "dui-live-route-line", type: "line", source: "dui-live-route-source",
        paint: {
          "line-color": ["case", ["==", ["get", "route_id"], selectedRouteIndex], "#39d7d0", "#e1aa65"],
          "line-width": ["case", ["==", ["get", "route_id"], selectedRouteIndex], 6, 3],
          "line-opacity": 0.98,
        },
      });
      map.addSource("dui-live-route-stops", { type: "geojson", data: stopCollection });
      map.addLayer({
        id: "dui-live-route-stop-circles", type: "circle", source: "dui-live-route-stops",
        paint: { "circle-radius": 7, "circle-color": ["match", ["get", "label"], "START", "#39d7d0", "#efb866"], "circle-stroke-color": "#07131f", "circle-stroke-width": 2 },
      });
    }
    if (routeData.routes[0]?.geometry.coordinates.length) {
      const coordinates = routeData.routes[0].geometry.coordinates;
      const bounds = coordinates.reduce(
        (box, coordinate) => box.extend(coordinate as [number, number]),
        new maplibregl.LngLatBounds(coordinates[0] as [number, number], coordinates[0] as [number, number]),
      );
      map.fitBounds(bounds, { padding: 95, maxZoom: 16, duration: 900 });
    }
  }, [mapReady, routeData]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !routeData || !map.getLayer("dui-live-route-line")) return;
    map.setPaintProperty("dui-live-route-line", "line-color", ["case", ["==", ["get", "route_id"], selectedRouteIndex], "#39d7d0", "#e1aa65"]);
    map.setPaintProperty("dui-live-route-line", "line-width", ["case", ["==", ["get", "route_id"], selectedRouteIndex], 6, 3]);
    map.setPaintProperty("dui-live-route-casing", "line-width", ["case", ["==", ["get", "route_id"], selectedRouteIndex], 11, 7]);
  }, [selectedRouteIndex, routeData]);

  useEffect(() => {
    if (!liveTraffic || !gisLoaded) return;
    vehicleLayerRef.current?.setTrafficFeatures(liveTraffic.features ?? []);
  }, [liveTraffic, gisLoaded]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || !liveTraffic) return;
    const data = { type: "FeatureCollection", features: liveTraffic.features ?? [] } as any;
    const source = map.getSource("dui-tomtom-live-traffic") as maplibregl.GeoJSONSource | undefined;
    if (source) source.setData(data);
    else {
      map.addSource("dui-tomtom-live-traffic", { type: "geojson", data });
      map.addLayer({
        id: "dui-tomtom-live-traffic-points", type: "circle", source: "dui-tomtom-live-traffic",
        paint: {
          "circle-radius": ["interpolate", ["linear"], ["zoom"], 11, 5, 16, 9],
          "circle-color": ["case", ["==", ["get", "road_closure"], true], "#ef4444", ["<", ["coalesce", ["get", "current_speed_kph"], 0], ["*", ["coalesce", ["get", "free_flow_speed_kph"], 1], 0.35]], "#ef4444", ["<", ["coalesce", ["get", "current_speed_kph"], 0], ["*", ["coalesce", ["get", "free_flow_speed_kph"], 1], 0.65]], "#f59e0b", "#22c55e"],
          "circle-stroke-color": "#081522", "circle-stroke-width": 1.8, "circle-opacity": 0.95,
        },
      });
    }
    const showTrafficDetails = (event: maplibregl.MapMouseEvent) => {
      const feature = map.queryRenderedFeatures(event.point, { layers: ["dui-tomtom-live-traffic-points"] })[0];
      if (!feature) return;
      const p = feature.properties ?? {};
      const card = document.createElement("div");
      card.style.cssText = "font:12px/1.5 system-ui;min-width:190px;color:#102033";
      const heading = document.createElement("strong");
      heading.textContent = String(p.road_name || "Road traffic");
      card.appendChild(heading);
      const details = document.createElement("div");
      details.textContent = `Current: ${p.current_speed_kph ?? "—"} km/h · Free-flow: ${p.free_flow_speed_kph ?? "—"} km/h`;
      card.appendChild(details);
      const closure = document.createElement("div");
      closure.textContent = p.road_closure === true || p.road_closure === "true" ? "Provider reports road closure" : "No closure reported by provider";
      card.appendChild(closure);
      const timestamp = document.createElement("small");
      timestamp.textContent = `Observed: ${p.observed_at || "timestamp unavailable"}`;
      card.appendChild(timestamp);
      new maplibregl.Popup({ closeButton: true, maxWidth: "280px" })
        .setLngLat(event.lngLat).setDOMContent(card).addTo(map);
    };
    const setPointer = () => { map.getCanvas().style.cursor = "pointer"; };
    const clearPointer = () => { map.getCanvas().style.cursor = ""; };
    map.on("click", "dui-tomtom-live-traffic-points", showTrafficDetails);
    map.on("mouseenter", "dui-tomtom-live-traffic-points", setPointer);
    map.on("mouseleave", "dui-tomtom-live-traffic-points", clearPointer);
    return () => {
      map.off("click", "dui-tomtom-live-traffic-points", showTrafficDetails);
      map.off("mouseenter", "dui-tomtom-live-traffic-points", setPointer);
      map.off("mouseleave", "dui-tomtom-live-traffic-points", clearPointer);
    };
  }, [liveTraffic, mapReady]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || !gisLoaded) return;
    const sourceId = "dui-tomtom-network-flow-source";
    const layerId = "dui-tomtom-network-flow";
    if (!map.getSource(sourceId)) {
      map.addSource(sourceId, {
        type: "raster",
        tiles: [`${API_BASE}/api/v1/traffic/tiles/flow/{z}/{x}/{y}?style=dark`],
        tileSize: 256,
        minzoom: 5,
        maxzoom: 22,
        attribution: "Traffic © TomTom",
      });
    }
    if (!map.getLayer(layerId)) {
      map.addLayer({
        id: layerId,
        type: "raster",
        source: sourceId,
        paint: { "raster-opacity": 0.88, "raster-fade-duration": 180 },
        layout: { visibility: showNetworkTraffic ? "visible" : "none" },
      }, map.getLayer("dui-3d-road-vehicles") ? "dui-3d-road-vehicles" : undefined);
    } else {
      map.setLayoutProperty(layerId, "visibility", showNetworkTraffic ? "visible" : "none");
    }
  }, [mapReady, gisLoaded, showNetworkTraffic]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    const visibility: Array<[string, boolean]> = [
      ["dui-osm-building-footprints", showBuildings],
      ["dui-osm-building-extrusions", showBim3D],
      ["dui-osm-roads", showRoads],
      ["dui-tomtom-live-traffic-points", showTraffic],
    ];
    visibility.forEach(([id, visible]) => {
      if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", visible ? "visible" : "none");
    });
    vehicleLayerRef.current?.setVisible(showVehicles);
  }, [showBuildings, showBim3D, showRoads, showVehicles, showTraffic, mapReady, gisLoaded, liveTraffic]);

  const flyTo = (center: [number, number], zoom = 14.5) => mapRef.current?.flyTo({ center, zoom, pitch: camera3D ? 62 : 0, bearing: camera3D ? -20 : 0, duration: 1200 });
  const toggleCamera = () => {
    const next = !camera3D;
    setCamera3D(next);
    mapRef.current?.easeTo({ pitch: next ? 58 : 0, bearing: next ? -18 : 0, duration: 900 });
  };
  const analyticsSeries = trafficAnalytics?.series ?? [];
  const maxHourlySpeed = Math.max(40, ...analyticsSeries.map((item) => Number(item.avg_speed_kph ?? 0)));
  const observedHours = analyticsSeries.filter((item) => item.sample_count > 0);
  const weightedAverageSpeed = observedHours.length
    ? observedHours.reduce((total, item) => total + Number(item.avg_speed_kph ?? 0) * item.sample_count, 0) /
      observedHours.reduce((total, item) => total + item.sample_count, 0)
    : null;

  return <main className="app-shell">
    <aside className="sidebar">
      <div className="brand"><div className="brand-mark"><Layers3 size={21}/></div><div><strong>DUBAI<span> / </span>UI</strong><small>URBAN INTELLIGENCE</small></div><button className="icon-btn mobile-menu" onClick={() => setPanelOpen(!panelOpen)} aria-label="Toggle menu">{panelOpen ? <X/> : <Menu/>}</button></div>
      <div className="workspace-tag"><span className="live-dot"/> CITY OPERATIONS WORKSPACE</div>
      <div className="nav-section">PLATFORM</div>
      <button className="nav-item active"><MapPinned size={17}/> 3D City Twin <span className="nav-count">01</span></button>
      <button className="nav-item" onClick={() => flyTo([55.2708,25.2048],13)}><Activity size={17}/> Traffic intelligence</button>
      <button className="nav-item" onClick={() => { setShowBimWorkspace(true); flyTo([55.1396,25.0800],16); }}><Building2 size={17}/> BIM & asset context</button>
      <button className="nav-item" onClick={() => document.querySelector(".metrics-grid")?.scrollIntoView({behavior:"smooth",block:"start"})}><BarChart3 size={17}/> Urban analytics</button>
      <button className="nav-item" onClick={() => document.querySelector(".scenario-panel")?.scrollIntoView({behavior:"smooth",block:"start"})}><Route size={17}/> Scenario simulator</button>
      <button className="nav-item" onClick={() => document.getElementById("emergency-panel")?.scrollIntoView({behavior:"smooth",block:"start"})}><Waves size={17}/> Environment & resilience</button><button className="nav-item" onClick={() => document.getElementById("emergency-panel")?.scrollIntoView({behavior:"smooth",block:"start"})}><ShieldAlert size={17}/> Emergency & civil protection</button>
      <div className="sidebar-bottom"><div className="data-card"><div className="data-card-head"><ShieldCheck size={15}/> DATA INTEGRITY</div><strong>OpenStreetMap reference GIS</strong><p>Roads and building footprints are imported. TomTom provides selected live road-speed observations; vehicle markers are simulated.</p><div className="data-state"><span/> {gisLoaded ? `${Number(gisStats?.roads ?? 0).toLocaleString()} roads · ${Number(gisStats?.buildings ?? 0).toLocaleString()} buildings in PostGIS` : "Connecting GIS data"}</div></div><button className="nav-item" onClick={() => { setLayersOpen(true); document.querySelector(".map-workspace")?.scrollIntoView({behavior:"smooth",block:"center"}); }}><Settings2 size={17}/> Map settings</button><div className="user-row"><div className="avatar">DU</div><div><strong>Urban Operations</strong><small>Development environment</small></div><ChevronDown size={15}/></div></div>
    </aside>
    <section className="main-area">
      <header className="topbar"><div className="breadcrumb">Workspace <span>/</span> <b>Dubai 3D City Twin</b></div><div className="top-actions"><div className="connection"><span className="live-dot"/> Map service connected</div><button className="icon-btn"><Search size={17}/></button><button className="profile-btn">DU</button></div></header>
      <div className="page-heading"><div><div className="eyebrow">GEOSPATIAL OPERATIONS <span>•</span> UNITED ARAB EMIRATES</div><h1>Dubai City Twin</h1><p>Explore the urban fabric, inspect spatial context and prepare operational intelligence.</p></div><button className="outline-btn" onClick={() => flyTo(DUBAI,13.1)}><LocateFixed size={16}/> Reset view</button></div>
      <div className="metrics-grid">
        <Metric icon={<MapPinned/>} label="MAP COVERAGE" value={gisStats ? (gisStats.roads + gisStats.buildings).toLocaleString() + " features" : "Loading"} note="OpenStreetMap pilot corridor" tone="cyan"/>
        <Metric icon={<Building2/>} label="3D BUILDINGS" value={gisStats ? gisStats.buildings.toLocaleString() : "Loading"} note="Footprints · mapped height where available" tone="blue"/>
        <Metric icon={<Radio/>} label="LIVE TRAFFIC" value={liveTraffic?.sample_count ? `${liveTraffic.sample_count} road samples` : "Connecting"} note={liveTrafficError || "TomTom provider observations · selected roads"} tone={liveTraffic?.sample_count ? "cyan" : "amber"}/>
        <Metric icon={<Timer/>} label="DATA FRESHNESS" value={liveTraffic?.observed_at ? new Date(liveTraffic.observed_at).toLocaleTimeString([], {hour:"2-digit",minute:"2-digit"}) : "Waiting"} note={liveTraffic?.observed_at ? "Last TomTom observation (local time)" : "Awaiting first provider response"} tone="violet"/>
      </div>
      <section className="map-workspace">
        <div className="map-toolbar"><div className="map-title"><span className="map-pulse"/> SPATIAL VIEWPORT <span className="map-separator">/</span> <b>Dubai, UAE</b></div><div className="map-tools"><button className="tool-btn" onClick={() => flyTo([55.1396,25.0800],15)}><LocateFixed size={15}/> Marina</button><button className={"tool-btn "+(showBim3D?"tool-active":"")} onClick={() => { setShowBim3D(v=>!v); if (!camera3D) toggleCamera(); flyTo(DUBAI,15.5); }}><Building2 size={15}/> 3D massing</button><button className={"tool-btn "+(routeMode?"tool-active":"")} onClick={() => { setRouteMode(true); setRouteOrigin(null); setRouteData(null); setRouteError(""); setRouteStatus("Click an origin on the map."); }}><Route size={15}/> Live route</button><button className={"tool-btn "+(showBimWorkspace?"tool-active":"")} onClick={() => setShowBimWorkspace(v=>!v)}><Layers3 size={15}/> BIM workspace</button><button className={"tool-btn "+(layersOpen?"tool-active":"")} onClick={() => setLayersOpen(v=>!v)}><Layers3 size={15}/> Layers</button><button className="tool-btn" onClick={() => mapRef.current?.zoomIn({duration:350})} aria-label="Zoom in"><Plus size={15}/></button><button className="tool-btn" onClick={() => mapRef.current?.zoomOut({duration:350})} aria-label="Zoom out"><Minus size={15}/></button><button className="tool-btn" onClick={() => { mapRef.current?.easeTo({bearing:0,pitch:camera3D?58:0,duration:500}); }} aria-label="Reset compass"><Compass size={15}/></button><button className="tool-btn" onClick={toggleCamera}><Settings2 size={15}/>{camera3D?"3D":"2D"}</button></div></div>
        <div className="map-canvas" ref={mapContainer}>
          <div className="map-overlay top-left"><div className="map-coord-label">CITY VIEW <span>3D</span></div><strong>Dubai Marina</strong><small>25.0800° N · 55.1396° E</small></div>
          <div className="map-overlay top-right"><div className="map-status"><span className="live-dot"/> {gisLoaded ? "OSM GIS LOADED" : mapReady ? "LOADING GIS DATA" : "LOADING MAP"}</div><small>{gisError || "PostGIS · OpenStreetMap · OpenFreeMap basemap"}</small><small className="movement-disclaimer">34 3D road-following cars · TomTom speed where matched · synthetic positions</small><small className="movement-disclaimer">{liveTraffic?.sample_count ? `TomTom: ${liveTraffic.sample_count}/${liveTraffic.requested_samples} sampled roads · ${liveTraffic.failed_samples} failed` : liveTrafficError || "TomTom traffic feed initializing"}</small><small className="movement-disclaimer">Live sample dots are provider observations; selected points only, not full-road coverage.</small></div>
          {layersOpen && <div className="map-overlay layer-control-panel"><div className="map-legend-title">MAP LAYERS</div>
            <label className="layer-toggle"><input type="checkbox" checked={showBuildings} onChange={e=>setShowBuildings(e.target.checked)}/> <span className="legend-swatch buildings"/> Building footprints</label>
            <label className="layer-toggle"><input type="checkbox" checked={showBim3D} onChange={e=>setShowBim3D(e.target.checked)}/> <span className="legend-swatch buildings"/> 3D building massing <small>GIS height</small></label>
            <label className="layer-toggle"><input type="checkbox" checked={showRoads} onChange={e=>setShowRoads(e.target.checked)}/> <span className="legend-swatch road-network"/> Road network</label>
            <label className="layer-toggle"><input type="checkbox" checked={showVehicles} onChange={e=>setShowVehicles(e.target.checked)}/> <span className="legend-swatch vehicles"/> 3D moving cars <small>speed-conditioned preview</small></label>
            <label className="layer-toggle"><input type="checkbox" checked={showTraffic} onChange={e=>setShowTraffic(e.target.checked)}/> <span className="legend-swatch traffic"/> TomTom traffic points</label>
            <label className="layer-toggle"><input type="checkbox" checked={showNetworkTraffic} onChange={e=>setShowNetworkTraffic(e.target.checked)}/> <span className="legend-swatch traffic"/> TomTom live network flow <small>all mapped roads · tile feed</small></label>
          </div>}
          {!layersOpen && <div className="map-overlay bottom-left layer-hint"><Layers3 size={13}/> Use Layers to switch map data</div>}
          <div className="map-overlay bottom-right-note"><Navigation size={13}/> {camera3D?"3D":"2D"} EXPLORATION MODE · {showBim3D?"3D MASSING ON":"3D MASSING OFF"}</div>
          {showBimWorkspace && <div className="city-bim-dock"><div className="city-bim-dock-head"><div><strong>INTEGRATED CITY / BIM WORKSPACE</strong><small>{selectedAsset ? "Selected GIS context: " + String(selectedAsset.name || selectedAsset.building || "Building") : "Select a mapped building, then load its verified IFC model"}</small></div><button type="button" onClick={() => setShowBimWorkspace(false)} aria-label="Close BIM workspace">×</button></div><div className="city-bim-context"><span>MAP CONTEXT</span><b>{selectedAsset ? String(selectedAsset.name || selectedAsset.building || "Selected building") : "Dubai Marina · city GIS"}</b><small>GIS building footprints and heights are not IFC. Uploaded IFC remains un-georeferenced until its survey coordinates are supplied.</small></div><Suspense fallback={<div className="ifc-loading-shell"><span className="loader"/><small>Loading openBIM engine…</small></div>}><IfcBimViewer/></Suspense></div>}
          {!mapReady && <div className="map-loading"><div className="loader"/><span>Initializing Dubai spatial scene…</span></div>}
        </div>
      </section>
      <div className="bottom-grid">
        <section className="info-panel"><div className="panel-heading"><div><span className="eyebrow">CURRENT FOCUS</span><h3>Dubai Marina Corridor</h3></div><button className="text-btn" onClick={() => flyTo([55.1396,25.0800],15)}>Explore <Navigation size={13}/></button></div><p>Initial pilot geography for road-network analysis, traffic simulation and infrastructure context. TomTom selected-road observations and SUMO synthetic-demand results are available; neither represents full-network live vehicle tracking.</p><div className="panel-tags"><span><MapPinned size={12}/> GIS context</span><span><Building2 size={12}/> 3D building context</span><span><Radio size={12}/> TomTom sampled road speeds</span></div></section>
        <section className="info-panel scenario-panel"><div className="panel-heading"><div><span className="eyebrow">TRAFFIC INTELLIGENCE</span><h3>Simulation scenarios</h3></div><span className="status-pill">{trafficScenarios.length} CONFIGURED</span></div>{trafficScenarioError ? <p>{trafficScenarioError}</p> : trafficScenarios.length === 0 ? <p>Loading scenario library…</p> : trafficScenarios.map((scenario) => { const cfg = scenario.scenario_config ?? {}; const run = trafficRuns.find((item) => item.scenario_id === scenario.id); const metric = (name:string) => run?.metrics?.find((item) => item.metric_name === name); return <div className="scenario-item" key={scenario.id}><strong>{scenario.name}</strong><p>{scenario.description}</p><div className="scenario-meta"><span>{String(cfg.vehicle_count ?? "—")} vehicles requested</span><span>{String(cfg.duration_seconds ?? "—")} sec</span><span className={run?.status === "succeeded" ? "success" : "pending"}>{run ? run.status.toUpperCase() : trafficRunsError ? "Results unavailable" : "Awaiting run"}</span></div>{run?.status === "succeeded" && <div className="simulation-results"><div><small>COMPLETED</small><b>{metric("completed_vehicles") ? Number(metric("completed_vehicles")?.metric_value).toLocaleString() : "—"}</b></div><div><small>AVG SPEED</small><b>{metric("mean_speed") ? Number(metric("mean_speed")?.metric_value).toFixed(1) + " km/h" : "—"}</b></div><div><small>TRAVEL TIME</small><b>{metric("mean_travel_time") ? Math.round(Number(metric("mean_travel_time")?.metric_value)) + " sec" : "—"}</b></div><div><small>WAITING</small><b>{metric("mean_waiting_time") ? Number(metric("mean_waiting_time")?.metric_value).toFixed(1) + " sec" : "—"}</b></div></div>}</div>; })}<p className="scenario-footnote">SUMO results use synthetic demand and OpenStreetMap reference roads; they are not live traffic observations.</p></section>
        <section className="info-panel system-panel"><div className="panel-heading"><div><span className="eyebrow">SYSTEM STATUS</span><h3>Platform services</h3></div><span className="status-pill">FOUNDATION</span></div><div className="service-row"><span>Web map & vector tiles</span><b className="ok">Available</b></div><div className="service-row"><span>Spatial database / PostGIS</span><b className={gisLoaded ? "ok" : "pending"}>{gisLoaded ? "Connected" : "Connecting"}</b></div><div className="service-row"><span>OSM GIS layers</span><b className={gisLoaded ? "ok" : "pending"}>{gisLoaded ? "Loaded" : "Loading"}</b></div><div className="service-row"><span>SUMO simulation worker</span><b className="ok">One-shot worker verified</b></div><div className="service-row"><span>IFC / BIM workspace</span><b className="pending">Manual IFC import</b></div></section>
        <section className="info-panel traffic-analytics-panel"><div className="panel-heading"><div><span className="eyebrow">OBSERVED ROAD CONDITIONS</span><h3>Traffic analytics · last 24 hours</h3></div><span className="status-pill">TOMTOM / POSTGIS</span></div>
          <div className="analytics-kpis"><div><small>OBSERVATIONS</small><b>{trafficAnalytics ? trafficAnalytics.total_observations.toLocaleString() : "—"}</b></div><div><small>ROAD SEGMENTS</small><b>{trafficAnalytics ? trafficAnalytics.latest_roads.length : "—"}</b></div><div><small>AVG SPEED</small><b>{weightedAverageSpeed == null ? "—" : weightedAverageSpeed.toFixed(1) + " km/h"}</b></div></div>
          <div className="traffic-chart" role="img" aria-label="Hourly average speed from saved TomTom observations">
            {analyticsSeries.map((slot,index) => { const speed=Number(slot.avg_speed_kph ?? 0); const height=slot.sample_count ? Math.max(5,Math.min(100,speed/Math.max(1,maxHourlySpeed)*100)) : 0; return <div className="traffic-bar-column" key={slot.bucket} title={`${new Date(slot.bucket).toLocaleString()} · ${slot.sample_count} observations · ${slot.avg_speed_kph ?? "no"} km/h`}><div className="traffic-bar-track"><i style={{height:height + "%"}} /></div><small>{index % 4 === 0 ? new Date(slot.bucket).toLocaleTimeString([], {hour:"2-digit",minute:"2-digit"}) : ""}</small></div>; })}
          </div>
          <div className="analytics-road-list">{(trafficAnalytics?.latest_roads ?? []).slice(0,4).map((road) => { const speed=Number(road.speed_kph); const freeFlow=Number(road.free_flow_speed_kph ?? 0); const ratio=freeFlow>0?speed/freeFlow:null; const condition=road.road_closure?"Closed":ratio===null?"Unknown":ratio<0.35?"Heavy":ratio<0.65?"Slow":"Normal"; return <div className="analytics-road-row" key={road.road_id}><span><b>{road.road_name || "Unnamed road"}</b><small>{road.road_class || "Road"} · {condition} · {road.quality_status}</small></span><strong className={road.road_closure || (ratio!==null&&ratio<0.35) ? "road-closed" : ""}>{road.road_closure ? "CLOSED" : Number.isFinite(speed) ? speed.toFixed(0) + " km/h" : "—"}</strong></div>; })}</div>
          <p className="analytics-note">{trafficAnalytics?.latest_roads?.[0]?.observed_at ? "Latest sample: " + new Date(trafficAnalytics.latest_roads[0].observed_at).toLocaleString() + " · " : ""}{trafficAnalyticsError || trafficAnalytics?.coverage_note || "Loading saved provider observations…"} Conditions are speed-vs-free-flow rules, not an AI prediction; points remain provider-unverified.</p>
        </section>
      </div>
      <section className="info-panel live-route-panel"><div className="panel-heading"><div><span className="eyebrow">TRAFFIC-AWARE ROUTING</span><h3>Live route planner</h3></div><span className="status-pill">TOMTOM ROUTING API</span></div>
        <p>{routeMode ? (routeOrigin ? "Origin selected. Click your destination on the map." : "Route mode active. Click an origin on the map.") : routeStatus || "Choose Live route in the map toolbar, then select origin and destination."}</p>
        {routeError && <p className="route-error">{routeError}</p>}
        {routeData && <><div className="route-summary"><small>TRAFFIC-AWARE ROUTES</small><b>{routeData.route_count} option(s)</b><span>{routeData.observed_at ? new Date(routeData.observed_at).toLocaleString() : ""}</span></div>
          <div className="route-options">{routeData.routes.map((route,index) => <button type="button" key={route.id} className={"route-option "+(selectedRouteIndex===route.id?"selected":"")} onClick={() => setSelectedRouteIndex(route.id)}><span><b>{index===0?"Best route":`Alternative ${index}`}</b><small>{route.distance_km.toFixed(1)} km</small></span><strong>{Math.max(1,Math.round(route.travel_time_seconds/60))} min</strong><em>{Math.round(route.traffic_delay_seconds/60)} min traffic delay</em></button>)}</div>
          <small className="route-disclaimer">{routeData.coverage_note}</small>
        </>}
        <div className="route-actions">{routeMode && <button type="button" className="outline-btn" onClick={() => { setRouteMode(false); setRouteOrigin(null); setRouteStatus("Route selection cancelled."); }}>Cancel selection</button>}{routeData && <button type="button" className="outline-btn" onClick={() => { setRouteData(null); setRouteStatus("Route cleared."); }}>Clear route</button>}</div>
      </section>
      <section className="info-panel emergency-panel" id="emergency-panel"><div className="panel-heading"><div><span className="eyebrow">CIVILIAN SAFETY & RESILIENCE</span><h3>Emergency & evacuation planning</h3></div><span className="status-pill">FOUNDATION</span></div><p>Scenario templates for fire, flood, air-raid warning sheltering and infrastructure disruption. These are planning templates, not validated evacuation outputs.</p>{emergencyError ? <p className="pending">{emergencyError}</p> : emergencyScenarios.length === 0 ? <p>Loading emergency scenario library…</p> : <div className="emergency-scenario-grid">{emergencyScenarios.map((scenario) => <div className="emergency-scenario" key={scenario.id}><div className="emergency-type">{scenario.hazard_type.replace(/_/g," ").toUpperCase()}</div><strong>{scenario.name}</strong><p>{scenario.description}</p><span className="pending">Awaiting verified inputs & simulation engine</span></div>)}</div>}<div className="emergency-boundary"><ShieldCheck size={15}/><span>Verified shelter locations, capacities, official warning zones and building floor plans are required. No shelters or live alerts are currently represented as verified.</span></div></section>
      <footer> DUBAI URBAN INTELLIGENCE <span>•</span> GIS PILOT 0.2.0 <span>•</span> MAP DATA © OPENFREEMAP / OPENSTREETMAP CONTRIBUTORS</footer>
    </section>
  </main>;
}

function Metric({icon,label,value,note,tone}:{icon:ReactNode;label:string;value:string;note:string;tone:string}) {
  return <div className="metric-card"><div className={"metric-icon "+tone}>{icon}</div><div className="metric-copy"><span>{label}</span><strong>{value}</strong><small>{note}</small></div></div>;
}