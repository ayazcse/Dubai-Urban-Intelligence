import { MercatorCoordinate, type CustomLayerInterface, type Map as MapLibreMap } from "maplibre-gl";
import * as THREE from "three";

type RoadFeature = {
  id?: string | number;
  geometry?: { type?: string; coordinates?: unknown };
  properties?: { road_class?: string };
};
type TrafficFeature = { properties?: { road_id?: string; current_speed_kph?: number } };

type LocalPoint = { x: number; y: number };
type LocalPath = { points: LocalPoint[]; cumulative: number[]; length: number; roadId: string | null };

type Vehicle = {
  group: THREE.Group;
  route: LocalPath;
  phase: number;
  speed: number;
  baseSpeed: number;
};

const ORIGIN: [number, number] = [55.1396, 25.08];
const VEHICLE_COUNT = 34;

function buildPath(coordinates: unknown, roadId: string | null): LocalPath | null {
  if (!Array.isArray(coordinates) || coordinates.length < 2) return null;
  const origin = MercatorCoordinate.fromLngLat(ORIGIN, 0);
  const scale = origin.meterInMercatorCoordinateUnits();
  const points: LocalPoint[] = [];
  for (const coordinate of coordinates) {
    if (!Array.isArray(coordinate) || coordinate.length < 2) continue;
    const lng = Number(coordinate[0]);
    const lat = Number(coordinate[1]);
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) continue;
    const projected = MercatorCoordinate.fromLngLat([lng, lat], 0);
    points.push({
      x: (projected.x - origin.x) / scale,
      y: -(projected.y - origin.y) / scale,
    });
  }
  if (points.length < 2) return null;
  const cumulative = [0];
  for (let index = 1; index < points.length; index += 1) {
    const dx = points[index].x - points[index - 1].x;
    const dy = points[index].y - points[index - 1].y;
    cumulative.push(cumulative[index - 1] + Math.hypot(dx, dy));
  }
  const length = cumulative[cumulative.length - 1];
  return length >= 55 ? { points, cumulative, length, roadId } : null;
}

function pointAt(path: LocalPath, distance: number) {
  const target = ((distance % path.length) + path.length) % path.length;
  let segment = 1;
  while (segment < path.cumulative.length - 1 && path.cumulative[segment] < target) segment += 1;
  const start = path.points[segment - 1];
  const end = path.points[segment];
  const segmentLength = Math.max(0.001, path.cumulative[segment] - path.cumulative[segment - 1]);
  const fraction = (target - path.cumulative[segment - 1]) / segmentLength;
  return {
    x: start.x + (end.x - start.x) * fraction,
    y: start.y + (end.y - start.y) * fraction,
    heading: Math.atan2(end.y - start.y, end.x - start.x),
  };
}

export default class CityVehiclesLayer implements CustomLayerInterface {
  id = "dui-3d-road-vehicles";
  type: "custom" = "custom";
  renderingMode: "3d" = "3d";

  private map: MapLibreMap | null = null;
  private renderer: THREE.WebGLRenderer | null = null;
  private scene = new THREE.Scene();
  private camera = new THREE.Camera();
  private vehicles: Vehicle[] = [];
  private geometries: THREE.BufferGeometry[] = [];
  private materials: THREE.Material[] = [];
  private visible = true;
  private startedAt = 0;
  private origin = MercatorCoordinate.fromLngLat(ORIGIN, 0);
  private scale = this.origin.meterInMercatorCoordinateUnits();

  onAdd(map: MapLibreMap, gl: WebGLRenderingContext | WebGL2RenderingContext) {
    this.map = map;
    this.startedAt = performance.now();
    this.renderer = new THREE.WebGLRenderer({
      canvas: map.getCanvas(),
      context: gl as WebGL2RenderingContext,
      antialias: true,
    });
    this.renderer.autoClear = false;
    this.scene.add(new THREE.AmbientLight(0xffffff, 1.15));
    const keyLight = new THREE.DirectionalLight(0xffffff, 2.0);
    keyLight.position.set(-80, -100, 180).normalize();
    this.scene.add(keyLight);
    const fillLight = new THREE.DirectionalLight(0x8bdde5, 0.65);
    fillLight.position.set(100, 80, 80).normalize();
    this.scene.add(fillLight);
  }

  setRoadFeatures(features: RoadFeature[]) {
    const paths: LocalPath[] = [];
    for (const feature of features) {
      const roadClass = String(feature.properties?.road_class ?? "");
      if (["footway", "path", "steps", "pedestrian", "cycleway", "bridleway"].includes(roadClass)) continue;
      const geometry = feature.geometry;
      if (!geometry) continue;
      if (geometry.type === "LineString") {
        const path = buildPath(geometry.coordinates, feature.id == null ? null : String(feature.id));
        if (path) paths.push(path);
      } else if (geometry.type === "MultiLineString" && Array.isArray(geometry.coordinates)) {
        for (const line of geometry.coordinates) {
          const path = buildPath(line, feature.id == null ? null : String(feature.id));
          if (path) paths.push(path);
        }
      }
    }
    paths.sort((a, b) => b.length - a.length);
    const selectedPaths = paths.slice(0, 220);
    if (!selectedPaths.length || !this.scene) return;
    this.clearVehicles();
    const paint = ["#d7e4ee", "#39c8d0", "#5d9ee8", "#e0ad67", "#89c5aa", "#b2a6df"];
    const bodyGeometry = new THREE.BoxGeometry(4.25, 1.82, 0.66);
    const cabinGeometry = new THREE.BoxGeometry(2.05, 1.48, 0.72);
    const wheelGeometry = new THREE.CylinderGeometry(0.34, 0.34, 0.2, 14);
    const lampGeometry = new THREE.BoxGeometry(0.12, 0.34, 0.16);
    const glassMaterial = new THREE.MeshStandardMaterial({ color: 0x142b3c, metalness: 0.38, roughness: 0.2 });
    const tyreMaterial = new THREE.MeshStandardMaterial({ color: 0x111b24, roughness: 0.92 });
    const headlightMaterial = new THREE.MeshStandardMaterial({ color: 0xe8f3da, emissive: 0xb5db9b, emissiveIntensity: 0.65 });
    const tailLightMaterial = new THREE.MeshStandardMaterial({ color: 0xd84d4d, emissive: 0x8b1616, emissiveIntensity: 0.35 });
    this.geometries.push(bodyGeometry, cabinGeometry, wheelGeometry, lampGeometry);
    this.materials.push(glassMaterial, tyreMaterial, headlightMaterial, tailLightMaterial);
    for (let index = 0; index < VEHICLE_COUNT; index += 1) {
      const route = selectedPaths[(index * 7) % selectedPaths.length];
      const bodyMaterial = new THREE.MeshStandardMaterial({
        color: paint[index % paint.length],
        metalness: 0.32,
        roughness: 0.38,
      });
      this.materials.push(bodyMaterial);
      const group = new THREE.Group();
      const body = new THREE.Mesh(bodyGeometry, bodyMaterial);
      body.position.z = 0.78;
      group.add(body);
      const cabin = new THREE.Mesh(cabinGeometry, glassMaterial);
      cabin.position.set(-0.2, 0, 1.38);
      group.add(cabin);
      for (const x of [-1.22, 1.22]) {
        for (const y of [-0.91, 0.91]) {
          const wheel = new THREE.Mesh(wheelGeometry, tyreMaterial);
          wheel.position.set(x, y, 0.38);
          group.add(wheel);
        }
      }
      for (const y of [-0.57, 0.57]) {
        const frontLamp = new THREE.Mesh(lampGeometry, headlightMaterial);
        frontLamp.position.set(2.14, y, 0.83);
        group.add(frontLamp);
        const rearLamp = new THREE.Mesh(lampGeometry, tailLightMaterial);
        rearLamp.position.set(-2.14, y, 0.83);
        group.add(rearLamp);
      }
      this.scene.add(group);
      this.vehicles.push({
        group,
        route,
        phase: (index / VEHICLE_COUNT) * route.length,
        speed: 7.5 + (index % 7) * 1.05,
        baseSpeed: 7.5 + (index % 7) * 1.05,
      });
    }
    this.map?.triggerRepaint();
  }

  setTrafficFeatures(features: TrafficFeature[]) {
    const speeds = new Map<string, number>();
    for (const feature of features) {
      const roadId = feature.properties?.road_id;
      const speed = Number(feature.properties?.current_speed_kph);
      if (roadId && Number.isFinite(speed) && speed > 0) speeds.set(String(roadId), speed / 3.6);
    }
    for (const vehicle of this.vehicles) {
      const observedSpeed = vehicle.route.roadId ? speeds.get(vehicle.route.roadId) : undefined;
      // Positions remain synthetic. Only the motion pace is conditioned by a
      // matching TomTom road-segment observation; unmatched roads keep a preview speed.
      vehicle.speed = observedSpeed ? Math.max(1.5, observedSpeed) : vehicle.baseSpeed;
    }
    this.map?.triggerRepaint();
  }

  setVisible(visible: boolean) {
    this.visible = visible;
    this.map?.triggerRepaint();
  }

  render(_gl: WebGLRenderingContext | WebGL2RenderingContext, args: any) {
    if (!this.visible || !this.renderer || !this.map || !args?.defaultProjectionData?.mainMatrix) return;
    const elapsed = (performance.now() - this.startedAt) / 1000;
    for (const vehicle of this.vehicles) {
      const position = pointAt(vehicle.route, vehicle.phase + elapsed * vehicle.speed);
      vehicle.group.position.set(position.x, position.y, 0.04);
      vehicle.group.rotation.set(0, 0, position.heading);
    }
    const projection = new THREE.Matrix4().fromArray(args.defaultProjectionData.mainMatrix);
    const localFrame = new THREE.Matrix4()
      .makeTranslation(this.origin.x, this.origin.y, this.origin.z)
      .scale(new THREE.Vector3(this.scale, -this.scale, this.scale));
    this.camera.projectionMatrix.copy(projection.multiply(localFrame));
    this.camera.projectionMatrixInverse.copy(this.camera.projectionMatrix).invert();
    this.renderer.resetState();
    this.renderer.render(this.scene, this.camera);
    this.map.triggerRepaint();
  }

  onRemove() {
    this.clearVehicles();
    for (const geometry of this.geometries) geometry.dispose();
    for (const material of this.materials) material.dispose();
    this.geometries = [];
    this.materials = [];
    this.renderer?.dispose();
    this.renderer = null;
    this.map = null;
  }

  private clearVehicles() {
    for (const vehicle of this.vehicles) this.scene.remove(vehicle.group);
    this.vehicles = [];
  }
}
