import { useEffect, useMemo, useRef, useState } from "react";
import * as OBC from "@thatopen/components";
import * as THREE from "three";

type EngineState = {
  components: any;
  world: any;
  fragments: any;
  loader: any;
};
type ElementRow = { id: number; category: string; name: string };

const SAMPLE_IFC = "/sample-building.ifc";

function readValue(value: any): string {
  if (value == null) return "—";
  if (typeof value === "object" && "value" in value) return String(value.value ?? "—");
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return String(value);
  try { return JSON.stringify(value); } catch { return "[complex IFC value]"; }
}

export default function IfcBimViewer() {
  const viewportRef = useRef<HTMLDivElement>(null);
  const engineRef = useRef<EngineState | null>(null);
  const modelRef = useRef<any>(null);
  const [engineReady, setEngineReady] = useState(false);
  const [engineError, setEngineError] = useState("");
  const [loading, setLoading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [modelName, setModelName] = useState("");
  const [modelError, setModelError] = useState("");
  const [categoryNames, setCategoryNames] = useState<string[]>([]);
  const [activeCategory, setActiveCategory] = useState("");
  const [elements, setElements] = useState<ElementRow[]>([]);
  const [selectedElement, setSelectedElement] = useState<Record<string, any> | null>(null);
  const [selectedLabel, setSelectedLabel] = useState("");
  const [busyProperties, setBusyProperties] = useState(false);
  const [viewMode, setViewMode] = useState<"exterior" | "interior">("exterior");
  const [viewChanging, setViewChanging] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let engine: EngineState | null = null;
    const initialise = async () => {
      try {
        const container = viewportRef.current;
        if (!container) return;
        const components = new OBC.Components();
        const worlds = components.get(OBC.Worlds);
        const world = worlds.create<OBC.SimpleScene, OBC.OrthoPerspectiveCamera, OBC.SimpleRenderer>();
        world.scene = new OBC.SimpleScene(components);
        world.scene.setup();
        world.renderer = new OBC.SimpleRenderer(components, container);
        world.camera = new OBC.OrthoPerspectiveCamera(components);
        await world.camera.controls.setLookAt(35, 28, 35, 0, 0, 0);
        components.init();

        const fragments = components.get(OBC.FragmentsManager);
        const workerUrl = await OBC.FragmentsManager.getWorker();
        fragments.init(workerUrl);
        world.camera.controls.addEventListener("update", () => fragments.core.update());
        fragments.list.onItemSet.add(({ value: model }: { value: any }) => {
          model.useCamera(world.camera.three);
          world.scene.three.add(model.object);
          fragments.core.update(true);
        });

        const loader = components.get(OBC.IfcLoader);
        await loader.setup({
          autoSetWasm: false,
          wasm: { path: "https://unpkg.com/web-ifc@0.0.81/", absolute: true },
        });
        engine = { components, world, fragments, loader };
        if (cancelled) {
          components.dispose();
          return;
        }
        engineRef.current = engine;
        setEngineReady(true);
      } catch (error) {
        if (!cancelled) setEngineError(error instanceof Error ? error.message : "BIM viewer could not initialise");
      }
    };
    void initialise();
    return () => {
      cancelled = true;
      const active = engineRef.current;
      engineRef.current = null;
      if (active) {
        try { active.components.dispose(); } catch { /* Release viewer resources on unmount. */ }
      } else if (engine) {
        try { engine.components.dispose(); } catch { /* Release partially initialised resources. */ }
      }
    };
  }, []);

  const loadIfcFile = async (file: File) => {
    const engine = engineRef.current;
    if (!engine) {
      setModelError("The BIM engine is still starting. Try again in a moment.");
      return;
    }
    if (!file.name.toLowerCase().endsWith(".ifc")) {
      setModelError("Please choose an IFC (.ifc) file.");
      return;
    }
    setLoading(true);
    setProgress(0);
    setModelError("");
    setSelectedElement(null);
    setElements([]);
    setCategoryNames([]);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const safeId = file.name.replace(/[^a-z0-9_-]/gi, "_").replace(/\.ifc$/i, "");
      const modelId = safeId + "_" + Date.now();
      const model = await engine.loader.load(bytes, true, modelId, {
        processData: {
          progressCallback: (value: number) => setProgress(Math.max(0, Math.min(100, Math.round(value * 100)))),
        },
      });
      modelRef.current = model;
      setViewMode("exterior");
      // Frame the imported IFC around its actual geometry instead of a fixed origin.
      // This prevents small or offset IFC models from appearing as tiny objects.
      try {
        const bounds = new THREE.Box3().setFromObject(model.object);
        if (!bounds.isEmpty()) {
          const center = bounds.getCenter(new THREE.Vector3());
          const size = bounds.getSize(new THREE.Vector3());
          const span = Math.max(size.x, size.y, size.z, 1);
          const distance = span * 1.9;
          await engine.world.camera.controls.setLookAt(
            center.x + distance, center.y + distance * 0.78, center.z + distance,
            center.x, center.y, center.z, true
          );
        }
      } catch { /* Keep the default camera if model bounds are unavailable. */ }
      const categories: string[] = await model.getCategories();
      const usefulCategories = categories.filter((name) =>
        /^IFC(WALL|SLAB|DOOR|WINDOW|SPACE|BUILDINGSTOREY|BEAM|COLUMN|ROOF|STAIR|FURNISHINGELEMENT|DISTRIBUTION)/i.test(name),
      );
      const available = usefulCategories.length ? usefulCategories : categories.slice(0, 30);
      setModelName(file.name);
      setCategoryNames(available);
      const firstCategory = available[0] ?? "";
      setActiveCategory(firstCategory);
      if (firstCategory) await loadCategoryItems(model, firstCategory, setElements);
    } catch (error) {
      setModelError(error instanceof Error ? error.message : "IFC could not be parsed. Check that the file is valid IFC.");
    } finally {
      setLoading(false);
    }
  };

  const applyViewMode = async (nextMode: "exterior" | "interior") => {
    const engine = engineRef.current;
    const model = modelRef.current;
    if (!engine || !model || viewChanging) return;
    setViewChanging(true);
    setModelError("");
    try {
      await model.resetVisible();
      if (nextMode === "interior") {
        // Cutaway view hides shell-defining IFC classes so interior slabs,
        // stairs, doors, windows, columns and MEP elements can be inspected.
        const shellCategories = ["IFCWALL", "IFCWALLSTANDARDCASE", "IFCCURTAINWALL", "IFCROOF"];
        for (const category of shellCategories) {
          const grouped = await model.getItemsOfCategories([new RegExp("^" + category + "$")]);
          const ids = Object.values(grouped).flat() as number[];
          if (ids.length) await model.setVisible(ids, false);
        }
      }
      await engine.fragments.core.update(true);
      setViewMode(nextMode);
    } catch (error) {
      setModelError(error instanceof Error ? error.message : "Could not change the IFC visibility mode.");
    } finally {
      setViewChanging(false);
    }
  };

  const loadCategoryItems = async (model: any, category: string, setter: (rows: ElementRow[]) => void) => {
    const grouped = await model.getItemsOfCategories([new RegExp("^" + category + "$")]);
    const ids: number[] = grouped[category] ?? Object.values(grouped).flat() as number[];
    const records = await model.getItemsData(ids.slice(0, 100));
    const rows = records.map((record: any, index: number) => ({
      id: ids[index],
      category,
      name: readValue(record.Name) !== "—" ? readValue(record.Name) : category + " #" + ids[index],
    }));
    setter(rows);
  };

  const chooseCategory = async (category: string) => {
    setActiveCategory(category);
    setSelectedElement(null);
    const engine = engineRef.current;
    const model = engine ? (() => { const models = [...engine.fragments.list].map((entry: any) => entry[1]); return models[models.length - 1] ?? null; })() : null;
    if (!model || !category) return;
    try { await loadCategoryItems(model, category, setElements); }
    catch (error) { setModelError(error instanceof Error ? error.message : "Could not read IFC category"); }
  };

  const inspectElement = async (row: ElementRow) => {
    const engine = engineRef.current;
    const model = engine ? (() => { const models = [...engine.fragments.list].map((entry: any) => entry[1]); return models[models.length - 1] ?? null; })() : null;
    if (!model) return;
    setBusyProperties(true);
    setSelectedLabel(row.name);
    try {
      const [data] = await model.getItemsData([row.id]);
      setSelectedElement(data ?? {});
    } catch (error) {
      setModelError(error instanceof Error ? error.message : "Element properties unavailable");
    } finally {
      setBusyProperties(false);
    }
  };

  const propertyRows = useMemo(() => {
    if (!selectedElement) return [];
    return Object.entries(selectedElement)
      .filter(([key]) => !key.startsWith("_"))
      .slice(0, 18)
      .map(([key, value]) => [key, readValue(value)]);
  }, [selectedElement]);

  return <div className="ifc-workbench">
    <div className="ifc-workbench-head">
      <div><span className="eyebrow">OPENBIM MODEL WORKSPACE</span><strong>IFC model viewer & inspector</strong><small>IFC4 / IFC2x3 import · browser-side processing</small></div>
      <span className={"ifc-engine-state " + (engineReady ? "ready" : engineError ? "error" : "")}>{engineReady ? "ENGINE READY" : engineError ? "ENGINE ERROR" : "STARTING ENGINE"}</span>
    </div>
    <div className="ifc-actions">
      <label className="ifc-upload-btn"> <input type="file" accept=".ifc,application/x-step" disabled={!engineReady || loading} onChange={(event) => { const file = event.target.files?.[0]; if (file) void loadIfcFile(file); event.currentTarget.value = ""; }}/> <span>Upload IFC model</span></label>
      <button type="button" className="ifc-sample-btn" disabled={!engineReady || loading} onClick={async () => {
        try {
          setModelError("");
          const response = await fetch(SAMPLE_IFC);
          if (!response.ok) throw new Error(`Bundled sample could not be loaded (HTTP ${response.status}).`);
          const blob = await response.blob();
          if (blob.size < 100 || !(await blob.slice(0, 32).text()).includes("ISO-10303-21")) {
            throw new Error("The bundled sample file is incomplete or is not a valid IFC STEP file.");
          }
          await loadIfcFile(new File([blob], "Sample-Building-IFC2X3.ifc", { type: "application/x-step" }));
        } catch (error) { setModelError(error instanceof Error ? error.message : "Sample IFC unavailable"); }
      }}>Load sample IFC</button>
      <span className="ifc-local-note">Your selected file is parsed in this browser; it is not uploaded to a server.</span>
    </div>
    <div className="ifc-view-modes">
      <span>MODEL VIEW</span>
      <button type="button" className={viewMode === "exterior" ? "active" : ""} disabled={!modelName || loading || viewChanging} onClick={() => void applyViewMode("exterior")}>Exterior / full model</button>
      <button type="button" className={viewMode === "interior" ? "active" : ""} disabled={!modelName || loading || viewChanging} onClick={() => void applyViewMode("interior")}>Interior cutaway</button>
      <small>{viewChanging ? "Updating IFC visibility…" : viewMode === "interior" ? "Roof and wall systems hidden to expose the building interior." : "Full IFC model visible, including walls and roof."}</small>
    </div>
    {loading && <div className="ifc-progress"><div><span>Converting IFC to interactive 3D fragments</span><b>{progress}%</b></div><div className="ifc-progress-track"><i style={{ width: progress + "%" }}/></div></div>}
    {(engineError || modelError) && <div className="ifc-error">{engineError || modelError}</div>}
    <div className="ifc-layout">
      <div className="ifc-viewport-wrap">
        <div ref={viewportRef} className="ifc-viewport"/>
        {!modelName && !loading && <div className="ifc-empty-state"><div className="ifc-cube">◇</div><strong>IFC viewport ready</strong><span>Upload a building model or load the sample to inspect real BIM geometry.</span></div>}
        {modelName && <div className="ifc-model-chip"><span className="live-dot"/> {modelName}</div>}
      </div>
      <aside className="ifc-inspector">
        <div className="ifc-inspector-title"><strong>MODEL EXPLORER</strong><span>{elements.length ? elements.length + " items" : "No model"}</span></div>
        {categoryNames.length > 0 && <select value={activeCategory} onChange={(event) => void chooseCategory(event.target.value)} aria-label="IFC element category">
          {categoryNames.map((category) => <option key={category} value={category}>{category.replace(/^IFC/, "")}</option>)}
        </select>}
        <div className="ifc-element-list">
          {elements.map((element) => <button type="button" key={element.id} className={"ifc-element-row " + (selectedLabel === element.name ? "selected" : "")} onClick={() => void inspectElement(element)}>
            <span>{element.name}</span><small>#{element.id}</small>
          </button>)}
          {modelName && elements.length === 0 && <small className="ifc-muted">No elements in this category.</small>}
          {!modelName && <small className="ifc-muted">Upload an IFC to browse walls, slabs, doors, windows, spaces and building storeys.</small>}
        </div>
        <div className="ifc-property-panel">
          <strong>ELEMENT PROPERTIES</strong>
          {busyProperties && <small className="ifc-muted">Reading properties…</small>}
          {!busyProperties && propertyRows.length === 0 && <small className="ifc-muted">Select an element to inspect its IFC attributes.</small>}
          {propertyRows.map(([key, value]) => <div className="ifc-property-row" key={key}><small>{key}</small><span>{value}</span></div>)}
        </div>
      </aside>
    </div>
    <div className="ifc-capability-strip"><span>✓ IFC geometry conversion</span><span>✓ Category explorer</span><span>✓ Element properties</span><span>✓ Local file processing</span></div>
    <p className="ifc-footnote">Open-source That Open Engine + web-ifc. Large IFC files may require conversion time and substantial browser memory. For production collaboration, the converted Fragments model will later be persisted to managed storage.</p>
  </div>;
}
