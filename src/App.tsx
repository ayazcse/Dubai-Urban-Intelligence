import { useEffect, useRef, useState, type ReactNode } from "react";
import maplibregl, { Map as MapLibreMap } from "maplibre-gl";
import { Activity, AlertTriangle, BarChart3, Building2, ChevronDown, Cloud, Layers3, LocateFixed, MapPinned, Menu, Navigation, Radio, Route, Search, Settings2, ShieldCheck, Signal, Timer, Waves, X } from "lucide-react";

const DUBAI: [number, number] = [55.1396, 25.0800];

export default function App() {
  const mapContainer = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const [mapReady, setMapReady] = useState(false);
  const [activeLayer, setActiveLayer] = useState("Buildings");
  const [panelOpen, setPanelOpen] = useState(true);

  useEffect(() => {
    if (!mapContainer.current || mapRef.current) return;
    const map = new maplibregl.Map({
      container: mapContainer.current,
      style: "https://tiles.openfreemap.org/styles/liberty",
      center: DUBAI,
      zoom: 13.1,
      pitch: 58,
      bearing: -18,
      antialias: true,
      attributionControl: true,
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
          const source = map.getStyle().sources[sourceId] as { url?: string; tiles?: string[] };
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
      setMapReady(true);
    });
    return () => { map.remove(); mapRef.current = null; };
  }, []);

  const flyTo = (center: [number, number], zoom = 14.5) => mapRef.current?.flyTo({ center, zoom, pitch: 62, bearing: -20, duration: 1500 });
  const layers = ["Buildings", "Road network", "Districts"];

  return <main className="app-shell">
    <aside className="sidebar">
      <div className="brand"><div className="brand-mark"><Layers3 size={21}/></div><div><strong>DUBAI<span> / </span>UI</strong><small>URBAN INTELLIGENCE</small></div><button className="icon-btn mobile-menu" onClick={() => setPanelOpen(!panelOpen)} aria-label="Toggle menu">{panelOpen ? <X/> : <Menu/>}</button></div>
      <div className="workspace-tag"><span className="live-dot"/> CITY OPERATIONS WORKSPACE</div>
      <div className="nav-section">PLATFORM</div>
      <button className="nav-item active"><MapPinned size={17}/> 3D City Twin <span className="nav-count">01</span></button>
      <button className="nav-item" onClick={() => flyTo([55.2708,25.2048],13)}><Activity size={17}/> Traffic intelligence</button>
      <button className="nav-item" onClick={() => flyTo([55.1396,25.0800],15)}><Building2 size={17}/> BIM & asset context</button>
      <button className="nav-item"><BarChart3 size={17}/> Urban analytics</button>
      <button className="nav-item"><Route size={17}/> Scenario simulator</button>
      <button className="nav-item"><Waves size={17}/> Environment</button>
      <div className="sidebar-bottom"><div className="data-card"><div className="data-card-head"><ShieldCheck size={15}/> DATA INTEGRITY</div><strong>Source-aware workspace</strong><p>Live feeds are not connected yet. No synthetic values are presented as live city telemetry.</p><div className="data-state"><span/> GIS basemap available</div></div><button className="nav-item"><Settings2 size={17}/> Workspace settings</button><div className="user-row"><div className="avatar">DU</div><div><strong>Urban Operations</strong><small>Development environment</small></div><ChevronDown size={15}/></div></div>
    </aside>
    <section className="main-area">
      <header className="topbar"><div className="breadcrumb">Workspace <span>/</span> <b>Dubai 3D City Twin</b></div><div className="top-actions"><div className="connection"><span className="live-dot"/> Map service connected</div><button className="icon-btn"><Search size={17}/></button><button className="profile-btn">DU</button></div></header>
      <div className="page-heading"><div><div className="eyebrow">GEOSPATIAL OPERATIONS <span>•</span> UNITED ARAB EMIRATES</div><h1>Dubai City Twin</h1><p>Explore the urban fabric, inspect spatial context and prepare operational intelligence.</p></div><button className="outline-btn" onClick={() => flyTo(DUBAI,13.1)}><LocateFixed size={16}/> Reset view</button></div>
      <div className="metrics-grid">
        <Metric icon={<MapPinned/>} label="MAP COVERAGE" value="Dubai urban area" note="Public vector basemap" tone="cyan"/>
        <Metric icon={<Building2/>} label="3D BUILDINGS" value={mapReady ? "Layer enabled" : "Loading"} note="Tile-provider attributes" tone="blue"/>
        <Metric icon={<Radio/>} label="LIVE TRAFFIC" value="Not connected" note="Feed integration pending" tone="amber"/>
        <Metric icon={<Timer/>} label="DATA FRESHNESS" value="Basemap service" note="Provider-managed updates" tone="violet"/>
      </div>
      <section className="map-workspace">
        <div className="map-toolbar"><div className="map-title"><span className="map-pulse"/> SPATIAL VIEWPORT <span className="map-separator">/</span> <b>Dubai, UAE</b></div><div className="map-tools"><button className="tool-btn" onClick={() => flyTo([55.1396,25.0800],15)}><LocateFixed size={15}/> Focus Marina</button><button className="tool-btn"><Layers3 size={15}/> Layers</button><button className="tool-btn"><Settings2 size={15}/></button></div></div>
        <div className="map-canvas" ref={mapContainer}>
          <div className="map-overlay top-left"><div className="map-coord-label">CITY VIEW <span>3D</span></div><strong>Dubai Marina</strong><small>25.0800° N · 55.1396° E</small></div>
          <div className="map-overlay top-right"><div className="map-status"><span className="live-dot"/> {mapReady ? "MAP READY" : "LOADING MAP"}</div><small>Vector tiles · OpenFreeMap</small></div>
          <div className="map-overlay bottom-left"><div className="map-legend-title">MAP LAYERS</div>{layers.map(layer => <button key={layer} className={activeLayer===layer ? "legend-row selected":"legend-row"} onClick={() => setActiveLayer(layer)}><span className={"legend-swatch "+layer.toLowerCase().replace(" ","-")}/>{layer}<span className="legend-check">{activeLayer===layer ? "●":"○"}</span></button>)}</div>
          <div className="map-overlay bottom-right-note"><Navigation size={13}/> 3D EXPLORATION MODE</div>
          {!mapReady && <div className="map-loading"><div className="loader"/><span>Initializing Dubai spatial scene…</span></div>}
        </div>
      </section>
      <div className="bottom-grid">
        <section className="info-panel"><div className="panel-heading"><div><span className="eyebrow">CURRENT FOCUS</span><h3>Dubai Marina Corridor</h3></div><button className="text-btn" onClick={() => flyTo([55.1396,25.0800],15)}>Explore <Navigation size={13}/></button></div><p>Initial pilot geography for road-network analysis, traffic simulation and infrastructure context. Operational traffic measurements will appear only after a verified feed or calibrated simulation is connected.</p><div className="panel-tags"><span><MapPinned size={12}/> GIS context</span><span><Building2 size={12}/> 3D building context</span><span><AlertTriangle size={12}/> Traffic feed pending</span></div></section>
        <section className="info-panel system-panel"><div className="panel-heading"><div><span className="eyebrow">SYSTEM STATUS</span><h3>Platform services</h3></div><span className="status-pill">FOUNDATION</span></div><div className="service-row"><span>Web map & vector tiles</span><b className="ok">Available</b></div><div className="service-row"><span>Spatial database / PostGIS</span><b className="pending">Not connected</b></div><div className="service-row"><span>SUMO simulation worker</span><b className="pending">Not connected</b></div><div className="service-row"><span>IFC / BIM ingestion</span><b className="pending">Not connected</b></div></section>
      </div>
      <footer> DUBAI URBAN INTELLIGENCE <span>•</span> DEVELOPMENT BUILD 0.1.0 <span>•</span> MAP DATA © OPENFREEMAP / OPENSTREETMAP CONTRIBUTORS</footer>
    </section>
  </main>;
}

function Metric({icon,label,value,note,tone}:{icon:ReactNode;label:string;value:string;note:string;tone:string}) {
  return <div className="metric-card"><div className={"metric-icon "+tone}>{icon}</div><div className="metric-copy"><span>{label}</span><strong>{value}</strong><small>{note}</small></div></div>;
}