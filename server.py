import json
import os
import sqlite3
from datetime import datetime, timezone
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import parse_qs, quote, urlencode, urlparse
from urllib.request import Request, urlopen


BASE_DIR = Path(__file__).resolve().parent
DB_DIR = BASE_DIR / "database"
DB_PATH = DB_DIR / "accidents.db"
HOST = "0.0.0.0"
PORT = 8000
SEVERITIES = {"low", "medium", "high", "critical"}


def load_dotenv():
    env_path = BASE_DIR / ".env"
    if not env_path.exists():
        return

    for raw_line in env_path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue

        key, value = line.split("=", 1)
        key = key.strip()
        value = value.strip().strip('"').strip("'")
        if key and key not in os.environ:
            os.environ[key] = value


load_dotenv()


SUPABASE_URL = os.environ.get("SUPABASE_URL", "").rstrip("/")
SUPABASE_KEY = os.environ.get("SUPABASE_SERVICE_ROLE_KEY") or os.environ.get("SUPABASE_ANON_KEY") or ""
SUPABASE_REPORTS_TABLE = "accident_reports"
SUPABASE_EVENTS_TABLE = "accident_events"


def get_connection():
    connection = sqlite3.connect(DB_PATH)
    connection.row_factory = sqlite3.Row
    return connection


def current_timestamp():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def parse_timestamp(value, default=None):
    text = str(value or "").strip()
    if not text:
        return default or current_timestamp()

    normalized = text.replace("Z", "+00:00").replace("T", " ")
    try:
        return datetime.fromisoformat(normalized).isoformat(sep=" ", timespec="seconds")
    except ValueError as exc:
        raise ValueError("Timestamp must be ISO format such as 2026-05-05T12:34:56Z") from exc


def normalize_severity(value):
    severity = str(value or "high").strip().lower()
    return severity if severity in SEVERITIES else "high"


def normalize_location_text(payload, latitude, longitude):
    location_text = str(payload.get("location_text", "")).strip()
    location_name = str(payload.get("location_name", "")).strip()
    device_id = str(payload.get("device_id", "")).strip()

    if location_text:
        return location_text
    if location_name:
        return location_name
    if device_id:
        return f"Device {device_id}"
    return f"{latitude:.6f}, {longitude:.6f}"


def normalize_gps_text(payload, latitude, longitude):
    gps_text = str(payload.get("gps_text", "")).strip()
    if gps_text:
        return gps_text
    return f"{latitude:.6f}, {longitude:.6f}"


def normalize_sensor_details(payload):
    if payload.get("sensor_details"):
        return str(payload.get("sensor_details")).strip()

    raw_sensor_data = payload.get("raw_sensor_data")
    if raw_sensor_data in (None, ""):
        return ""

    if isinstance(raw_sensor_data, str):
        return raw_sensor_data.strip()

    return json.dumps(raw_sensor_data, separators=(", ", ": "))


def normalize_raw_sensor_data(payload):
    raw_sensor_data = payload.get("raw_sensor_data")
    if raw_sensor_data in (None, ""):
        return None
    if isinstance(raw_sensor_data, str):
        try:
            return json.loads(raw_sensor_data)
        except json.JSONDecodeError:
            return {"raw": raw_sensor_data}
    if isinstance(raw_sensor_data, dict):
        return raw_sensor_data
    return {"raw": raw_sensor_data}


def row_to_report(row):
    report = dict(row)
    location_text = report.get("location_text") or report.get("location_name") or f"{report['latitude']}, {report['longitude']}"
    sensor_time = report.get("sensor_time") or report.get("accident_time") or report.get("created_at")
    sensor_details = report.get("sensor_details") or ""

    return {
        "id": report["id"],
        "device_id": report.get("device_id") or "dashboard-ui",
        "accident_detected": bool(report.get("accident_detected", 1)),
        "severity": report.get("severity") or "high",
        "latitude": report["latitude"],
        "longitude": report["longitude"],
        "location_text": location_text,
        "location_name": location_text,
        "gps_text": report.get("gps_text") or f"{report['latitude']:.6f}, {report['longitude']:.6f}",
        "sensor_details": sensor_details,
        "sensor_time": sensor_time,
        "accident_time": sensor_time,
        "raw_sensor_data": report.get("raw_sensor_data"),
        "created_at": report.get("created_at"),
    }


def supabase_enabled():
    return bool(SUPABASE_URL and SUPABASE_KEY)


def supabase_headers():
    return {
        "apikey": SUPABASE_KEY,
        "Authorization": f"Bearer {SUPABASE_KEY}",
        "Content-Type": "application/json",
    }


def supabase_request(method, table, *, params=None, payload=None):
    query = f"?{urlencode(params)}" if params else ""
    url = f"{SUPABASE_URL}/rest/v1/{quote(table)}{query}"
    body = json.dumps(payload).encode("utf-8") if payload is not None else None
    request = Request(url, data=body, method=method, headers=supabase_headers())

    try:
        with urlopen(request, timeout=15) as response:
            raw = response.read().decode("utf-8")
            return response.status, json.loads(raw) if raw else None
    except HTTPError as exc:
        raw = exc.read().decode("utf-8", errors="replace")
        try:
            detail = json.loads(raw)
        except json.JSONDecodeError:
            detail = {"message": raw or str(exc)}
        raise RuntimeError(f"Supabase {table} request failed: HTTP {exc.code} {detail}") from exc
    except URLError as exc:
        raise RuntimeError(f"Supabase {table} request failed: {exc.reason}") from exc


def build_report_record(payload, latitude, longitude):
    location_text = normalize_location_text(payload, latitude, longitude)
    gps_text = normalize_gps_text(payload, latitude, longitude)
    sensor_details = normalize_sensor_details(payload)
    sensor_time = parse_timestamp(payload.get("sensor_time") or payload.get("accident_time"))
    raw_sensor_data = normalize_raw_sensor_data(payload)

    return {
        "device_id": str(payload.get("device_id", "dashboard-ui")).strip() or "dashboard-ui",
        "accident_detected": bool(payload.get("accident_detected", True)),
        "severity": normalize_severity(payload.get("severity")),
        "latitude": latitude,
        "longitude": longitude,
        "location_text": location_text,
        "gps_text": gps_text,
        "sensor_details": sensor_details,
        "sensor_time": sensor_time,
        "raw_sensor_data": raw_sensor_data,
    }


def build_event_record(report_record):
    return {
        "location_name": report_record["location_text"],
        "latitude": report_record["latitude"],
        "longitude": report_record["longitude"],
        "gps_text": report_record["gps_text"],
        "sensor_details": report_record["sensor_details"],
        "accident_time": report_record["sensor_time"],
    }


def fetch_reports_from_supabase(limit):
    status, rows = supabase_request(
        "GET",
        SUPABASE_REPORTS_TABLE,
        params={
            "select": "id,device_id,accident_detected,severity,latitude,longitude,location_text,sensor_time,raw_sensor_data,created_at",
            "order": "created_at.desc",
            "limit": str(limit),
        },
    )
    if status != 200:
        raise RuntimeError(f"Unexpected Supabase GET status: {status}")

    accidents = []
    for row in rows or []:
        report = {
            "id": row["id"],
            "device_id": row.get("device_id") or "dashboard-ui",
            "accident_detected": bool(row.get("accident_detected", True)),
            "severity": row.get("severity") or "high",
            "latitude": float(row["latitude"]),
            "longitude": float(row["longitude"]),
            "location_text": row.get("location_text") or f"{row['latitude']}, {row['longitude']}",
            "location_name": row.get("location_text") or f"{row['latitude']}, {row['longitude']}",
            "gps_text": f"{float(row['latitude']):.6f}, {float(row['longitude']):.6f}",
            "sensor_details": "",
            "sensor_time": row.get("sensor_time") or row.get("created_at"),
            "accident_time": row.get("sensor_time") or row.get("created_at"),
            "raw_sensor_data": row.get("raw_sensor_data"),
            "created_at": row.get("created_at"),
        }
        accidents.append(report)
    return accidents


def insert_into_supabase(report_record):
    report_payload = {
        "device_id": report_record["device_id"],
        "accident_detected": report_record["accident_detected"],
        "severity": report_record["severity"],
        "latitude": report_record["latitude"],
        "longitude": report_record["longitude"],
        "location_text": report_record["location_text"],
        "sensor_time": report_record["sensor_time"],
        "raw_sensor_data": report_record["raw_sensor_data"],
    }
    status, rows = supabase_request(
        "POST",
        SUPABASE_REPORTS_TABLE,
        params={"select": "*"},
        payload=report_payload,
    )
    if status not in {200, 201}:
        raise RuntimeError(f"Unexpected Supabase insert status for reports: {status}")

    event_payload = build_event_record(report_record)
    event_payload["location_name"] = report_record["location_text"]
    supabase_request(
        "POST",
        SUPABASE_EVENTS_TABLE,
        params={"select": "id"},
        payload=event_payload,
    )
    inserted = (rows or [{}])[0]
    return {
        "id": inserted.get("id"),
        "device_id": inserted.get("device_id") or report_record["device_id"],
        "accident_detected": bool(inserted.get("accident_detected", report_record["accident_detected"])),
        "severity": inserted.get("severity") or report_record["severity"],
        "latitude": float(inserted.get("latitude", report_record["latitude"])),
        "longitude": float(inserted.get("longitude", report_record["longitude"])),
        "location_text": inserted.get("location_text") or report_record["location_text"],
        "location_name": inserted.get("location_text") or report_record["location_text"],
        "gps_text": report_record["gps_text"],
        "sensor_details": report_record["sensor_details"],
        "sensor_time": inserted.get("sensor_time") or report_record["sensor_time"],
        "accident_time": inserted.get("sensor_time") or report_record["sensor_time"],
        "raw_sensor_data": inserted.get("raw_sensor_data"),
        "created_at": inserted.get("created_at"),
    }


def initialize_database():
    DB_DIR.mkdir(exist_ok=True)
    with get_connection() as connection:
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS accident_reports (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                device_id TEXT NOT NULL,
                accident_detected INTEGER NOT NULL DEFAULT 1,
                severity TEXT NOT NULL DEFAULT 'high' CHECK (severity IN ('low', 'medium', 'high', 'critical')),
                latitude REAL NOT NULL,
                longitude REAL NOT NULL,
                location_text TEXT,
                gps_text TEXT,
                sensor_details TEXT,
                sensor_time TEXT,
                raw_sensor_data TEXT,
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
            )
            """
        )
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS accident_events (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                location_name TEXT NOT NULL,
                latitude REAL NOT NULL,
                longitude REAL NOT NULL,
                gps_text TEXT,
                sensor_details TEXT,
                accident_time TEXT NOT NULL,
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
            )
            """
        )
        connection.commit()


def fetch_reports_from_sqlite(limit):
    with get_connection() as connection:
        rows = connection.execute(
            """
            SELECT
                id,
                device_id,
                accident_detected,
                severity,
                latitude,
                longitude,
                location_text,
                gps_text,
                sensor_details,
                sensor_time,
                raw_sensor_data,
                created_at
            FROM accident_reports
            ORDER BY datetime(COALESCE(sensor_time, created_at)) DESC, id DESC
            LIMIT ?
            """,
            (limit,),
        ).fetchall()
    return [row_to_report(row) for row in rows]


def fetch_reports(limit):
    if not supabase_enabled():
        return fetch_reports_from_sqlite(limit), "sqlite", None

    try:
        return fetch_reports_from_supabase(limit), "supabase", None
    except RuntimeError as exc:
        return fetch_reports_from_sqlite(limit), "sqlite", str(exc)


def insert_into_sqlite(report_record):
    with get_connection() as connection:
        cursor = connection.execute(
            """
            INSERT INTO accident_reports (
                device_id,
                accident_detected,
                severity,
                latitude,
                longitude,
                location_text,
                gps_text,
                sensor_details,
                sensor_time,
                raw_sensor_data
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                report_record["device_id"],
                1 if report_record["accident_detected"] else 0,
                report_record["severity"],
                report_record["latitude"],
                report_record["longitude"],
                report_record["location_text"],
                report_record["gps_text"],
                report_record["sensor_details"],
                report_record["sensor_time"],
                json.dumps(report_record["raw_sensor_data"]) if report_record["raw_sensor_data"] is not None else None,
            ),
        )
        connection.execute(
            """
            INSERT INTO accident_events (
                location_name,
                latitude,
                longitude,
                gps_text,
                sensor_details,
                accident_time
            )
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (
                report_record["location_text"],
                report_record["latitude"],
                report_record["longitude"],
                report_record["gps_text"],
                report_record["sensor_details"],
                report_record["sensor_time"],
            ),
        )
        connection.commit()

        row = connection.execute(
            """
            SELECT
                id,
                device_id,
                accident_detected,
                severity,
                latitude,
                longitude,
                location_text,
                gps_text,
                sensor_details,
                sensor_time,
                raw_sensor_data,
                created_at
            FROM accident_reports
            WHERE id = ?
            """,
            (cursor.lastrowid,),
        ).fetchone()
    return row_to_report(row)


def insert_report(report_record):
    if not supabase_enabled():
        return insert_into_sqlite(report_record), "sqlite", None

    try:
        return insert_into_supabase(report_record), "supabase", None
    except RuntimeError as exc:
        return insert_into_sqlite(report_record), "sqlite", str(exc)


class AccidentServerHandler(SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        super().end_headers()

    def do_OPTIONS(self):
        self.send_response(204)
        self.end_headers()

    def do_GET(self):
        parsed = urlparse(self.path)

        if parsed.path == "/":
            self.path = "/DashBoard_UI.html"
            return super().do_GET()

        if parsed.path in {"/api/accidents", "/api/accident-reports"}:
            return self.handle_get_accidents(parsed.query)

        return super().do_GET()

    def do_POST(self):
        parsed = urlparse(self.path)

        if parsed.path in {"/api/accidents", "/api/accident-reports"}:
            return self.handle_post_accident()

        self.send_json(404, {"success": False, "message": "Endpoint not found."})

    def handle_get_accidents(self, query_string):
        params = parse_qs(query_string)
        try:
            limit = int(params.get("limit", ["10"])[0])
        except ValueError:
            limit = 10

        limit = max(1, min(limit, 500))

        accidents, storage, warning = fetch_reports(limit)

        payload = {
            "success": True,
            "storage": storage,
            "accidents": accidents,
        }
        if warning:
            payload["warning"] = f"Supabase unavailable; using SQLite fallback. {warning}"
        self.send_json(200, payload)

    def handle_post_accident(self):
        content_length = int(self.headers.get("Content-Length", "0"))
        raw_body = self.rfile.read(content_length)

        try:
            payload = json.loads(raw_body.decode("utf-8"))
        except json.JSONDecodeError:
            return self.send_json(400, {"success": False, "message": "Invalid JSON payload."})

        try:
            latitude = float(payload.get("latitude"))
            longitude = float(payload.get("longitude"))
        except (TypeError, ValueError):
            return self.send_json(422, {"success": False, "message": "latitude and longitude must be numeric."})

        try:
            report_record = build_report_record(payload, latitude, longitude)
        except ValueError as exc:
            return self.send_json(422, {"success": False, "message": str(exc)})

        report, storage, warning = insert_report(report_record)

        payload = {
            "success": True,
            "message": "Accident report saved successfully.",
            "report": report,
            "storage": storage,
        }
        if warning:
            payload["warning"] = f"Supabase unavailable; saved to SQLite fallback. {warning}"
        self.send_json(201, payload)

    def send_json(self, status_code, payload):
        response = json.dumps(payload).encode("utf-8")
        self.send_response(status_code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(response)))
        self.end_headers()
        self.wfile.write(response)


def run():
    initialize_database()
    mode = "Supabase" if supabase_enabled() else "SQLite"
    print(f"Server running at http://{HOST}:{PORT} using {mode} storage")
    server = ThreadingHTTPServer((HOST, PORT), AccidentServerHandler)
    server.serve_forever()


if __name__ == "__main__":
    run()
