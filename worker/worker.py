import json
import os
import signal
import subprocess
import tempfile
import time
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from pathlib import Path

import psycopg
from psycopg.rows import dict_row

DATABASE_URL = os.environ["DATABASE_URL"]
SUMO_HOME = Path(os.getenv("SUMO_HOME", "/usr/share/sumo"))
TOOLS = SUMO_HOME / "tools"
OVERPASS_URL = "https://overpass-api.de/api/interpreter"
POLL_SECONDS = int(os.getenv("POLL_SECONDS", "8"))
RUN_ONCE = os.getenv("RUN_ONCE", "false").lower() == "true"
STOP = False


def stop_handler(_signum, _frame):
    global STOP
    STOP = True


signal.signal(signal.SIGTERM, stop_handler)
signal.signal(signal.SIGINT, stop_handler)


def db():
    return psycopg.connect(DATABASE_URL, row_factory=dict_row, connect_timeout=10)


def fetch_osm(bbox, destination):
    south, west, north, east = bbox
    query = f'[out:xml][timeout:120];(way["highway"]({south},{west},{north},{east});>;);out body;'
    payload = urllib.parse.urlencode({"data": query}).encode()
    request = urllib.request.Request(
        OVERPASS_URL, data=payload,
        headers={"User-Agent": "DubaiUrbanIntelligence/0.1 (SUMO simulation worker)"},
        method="POST",
    )
    with urllib.request.urlopen(request, timeout=150) as response:
        destination.write_bytes(response.read())


def run_command(args, cwd):
    subprocess.run([str(x) for x in args], cwd=cwd, check=True, timeout=1800)


def process_run(run):
    config = run["scenario_config"] or {}
    bbox = config.get("bbox", [25.0600, 55.1200, 25.1050, 55.1750])
    if not isinstance(bbox, list) or len(bbox) != 4:
        raise ValueError("bbox must be [south, west, north, east]")
    south, west, north, east = map(float, bbox)
    if not (-90 <= south < north <= 90 and -180 <= west < east <= 180):
        raise ValueError("Invalid geographic bbox")

    duration = int(config.get("duration_seconds", 900))
    vehicles = int(config.get("vehicle_count", 500))
    seed = int(config.get("seed", 42))
    if not 60 <= duration <= 7200:
        raise ValueError("duration_seconds must be between 60 and 7200")
    if not 1 <= vehicles <= 10000:
        raise ValueError("vehicle_count must be between 1 and 10000")

    with tempfile.TemporaryDirectory(prefix="dui-sumo-") as temp:
        work = Path(temp)
        osm_file = work / "pilot.osm"
        net_file = work / "pilot.net.xml"
        route_file = work / "demand.rou.xml"
        tripinfo_file = work / "tripinfo.xml"
        fetch_osm(bbox, osm_file)

        netconvert = os.getenv("NETCONVERT", "netconvert")
        random_trips = TOOLS / "randomTrips.py"
        sumo = os.getenv("SUMO_BINARY", "sumo")

        run_command([
            netconvert, "--osm-files", osm_file, "--output-file", net_file,
            "--geometry.remove", "--ramps.guess", "--junctions.join",
            "--tls.guess", "--remove-edges.by-vclass", "pedestrian",
        ], work)
        period = max(0.5, duration / vehicles)
        run_command([
            "python3", random_trips, "-n", net_file, "-r", route_file,
            "-e", str(duration), "-p", str(period), "--seed", str(seed),
            "--fringe-factor", "5",
        ], work)
        run_command([
            sumo, "-n", net_file, "-r", route_file,
            "--end", str(duration), "--seed", str(seed),
            "--tripinfo-output", tripinfo_file,
            "--no-step-log", "true", "--duration-log.disable", "true",
        ], work)

        root = ET.parse(tripinfo_file).getroot()
        trips = root.findall("tripinfo")
        completed = len(trips)
        durations = [float(t.attrib.get("duration", 0)) for t in trips]
        waiting = [float(t.attrib.get("waitingTime", 0)) for t in trips]
        lengths = [float(t.attrib.get("routeLength", 0)) for t in trips]
        mean_duration = sum(durations) / completed if completed else 0.0
        mean_wait = sum(waiting) / completed if completed else 0.0
        mean_speed = (
            sum(lengths) / sum(durations) * 3.6
            if sum(durations) > 0 else 0.0
        )
        return {
            "completed_vehicles": completed,
            "mean_travel_time_seconds": mean_duration,
            "mean_waiting_time_seconds": mean_wait,
            "mean_speed_kph": mean_speed,
            "requested_vehicles": vehicles,
            "simulation_duration_seconds": duration,
            "network_source": "OpenStreetMap via Overpass API",
            "traffic_demand": "synthetic scenario demand; not live telemetry",
            "bbox": bbox,
            "seed": seed,
        }


def claim_one():
    with db() as conn:
        with conn.transaction():
            row = conn.execute("""
                select r.id, r.scenario_id, s.scenario_config
                from public.simulation_runs r
                join public.traffic_scenarios s on s.id = r.scenario_id
                where r.status = 'queued'
                order by r.requested_at
                limit 1
                for update of r skip locked
            """).fetchone()
            if not row:
                return None
            conn.execute("""
                update public.simulation_runs
                set status = 'running', started_at = now(), error_summary = null
                where id = %s
            """, (row["id"],))
            return row


def save_success(run_id, metrics):
    with db() as conn:
        with conn.transaction():
            for name, value, unit in [
                ("completed_vehicles", metrics["completed_vehicles"], "vehicles"),
                ("mean_travel_time", metrics["mean_travel_time_seconds"], "seconds"),
                ("mean_waiting_time", metrics["mean_waiting_time_seconds"], "seconds"),
                ("mean_speed", metrics["mean_speed_kph"], "km/h"),
            ]:
                conn.execute("""
                    insert into public.simulation_metrics
                    (run_id, metric_name, metric_value, unit, metadata)
                    values (%s, %s, %s, %s, %s::jsonb)
                """, (run_id, name, float(value), unit, json.dumps(metrics)))
            conn.execute("""
                update public.simulation_runs
                set status = 'succeeded', finished_at = now(),
                    input_metadata = input_metadata || %s::jsonb
                where id = %s
            """, (json.dumps({"result_summary": metrics}), run_id))


def save_failure(run_id, exc):
    with db() as conn:
        conn.execute("""
            update public.simulation_runs
            set status = 'failed', finished_at = now(), error_summary = %s
            where id = %s
        """, (str(exc)[:1500], run_id))


def process_claimed(run):
    try:
        print(f"Running simulation {run['id']}", flush=True)
        metrics = process_run(run)
        save_success(run["id"], metrics)
        print(f"Simulation {run['id']} completed: {metrics}", flush=True)
    except Exception as exc:
        save_failure(run["id"], exc)
        print(f"Simulation {run['id']} failed: {exc}", flush=True)
        if RUN_ONCE:
            raise


def main():
    print("SUMO worker started; waiting for queued simulation runs.", flush=True)
    if RUN_ONCE:
        run = claim_one()
        if not run:
            print("No queued simulation run found; exiting.", flush=True)
            return
        process_claimed(run)
        return
    while not STOP:
        run = claim_one()
        if not run:
            time.sleep(POLL_SECONDS)
            continue
        process_claimed(run)


if __name__ == "__main__":
    main()
