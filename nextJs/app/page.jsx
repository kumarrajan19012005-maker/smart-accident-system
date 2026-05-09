"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

const pollMs = 10000;
const locations = [
  { name: "Zone A - Swargate Junction", latitude: 18.501832, longitude: 73.863591, gps: "18.501832N 73.863591E", sensor: "MPU6050 - High Impact (8.4G)" },
  { name: "Zone B - Hadapsar Circle", latitude: 18.508934, longitude: 73.926026, gps: "18.508934N 73.926026E", sensor: "Vibration Sensor + MPU6050" },
  { name: "Zone C - Kothrud Bridge", latitude: 18.507391, longitude: 73.807652, gps: "18.507391N 73.807652E", sensor: "MPU6050 - Sudden Jerk (6.2G)" },
  { name: "Zone D - Shivajinagar Road", latitude: 18.530822, longitude: 73.847465, gps: "18.530822N 73.847465E", sensor: "Vibration High Frequency" },
  { name: "Zone E - Katraj Ghat", latitude: 18.452845, longitude: 73.86271, gps: "18.452845N 73.862710E", sensor: "MPU6050 - Roll Detected" }
];

function apiEndpoint() {
  if (typeof window === "undefined") return "http://127.0.0.1:8000/api/accidents";
  const host = window.location.hostname || "127.0.0.1";
  if (window.location.port === "8000") return `${window.location.origin}/api/accidents`;
  return `http://${host}:8000/api/accidents`;
}

function formatTime(value) {
  if (!value) return "Unknown";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
}

function coordinates(accident) {
  const lat = Number(accident?.latitude);
  const lng = Number(accident?.longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return "Not available";
  return `${lat.toFixed(6)}, ${lng.toFixed(6)}`;
}

function hasMapCoordinates(accident) {
  const lat = Number(accident?.latitude);
  const lng = Number(accident?.longitude);
  return Number.isFinite(lat) && Number.isFinite(lng) && !(lat === 0 && lng === 0);
}

function severityClass(severity) {
  const value = String(severity || "high").toLowerCase();
  if (value === "low") return "low";
  if (value === "medium") return "medium";
  if (value === "critical") return "critical";
  return "high";
}

function rawSensorText(accident) {
  const raw = accident?.raw_sensor_data;
  if (!raw) return "Not available";
  if (typeof raw === "string") return raw;
  return JSON.stringify(raw);
}

function sensorDetails(accident) {
  return accident?.sensor_details || rawSensorText(accident) || "MPU6050 / vibration alert";
}

function DashboardMap({ accidents, onSelect }) {
  const mapRef = useRef(null);
  const layerRef = useRef([]);

  useEffect(() => {
    let mounted = true;
    async function init() {
      if (mapRef.current || typeof window === "undefined") return;
      const L = await import("leaflet");
      if (!mounted) return;
      mapRef.current = L.map("dashboardMap", { zoomControl: true }).setView([22.9734, 78.6569], 5);
      L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
        maxZoom: 19,
        attribution: "&copy; OpenStreetMap contributors"
      }).addTo(mapRef.current);
    }
    init();
    return () => { mounted = false; };
  }, []);

  useEffect(() => {
    async function draw() {
      if (!mapRef.current) return;
      const L = await import("leaflet");
      layerRef.current.forEach((layer) => layer.remove());
      layerRef.current = [];
      const bounds = [];

      accidents.forEach((accident, index) => {
        if (!hasMapCoordinates(accident)) return;
        const severity = String(accident.severity || "high").toLowerCase();
        const color = severity === "low" ? "#22c55e" : severity === "medium" ? "#ff8c42" : "#ff3b3b";
        const lat = Number(accident.latitude);
        const lng = Number(accident.longitude);
        const marker = L.circleMarker([lat, lng], {
          radius: 8,
          color,
          weight: 2,
          fillColor: color,
          fillOpacity: 0.85
        }).addTo(mapRef.current);
        marker.bindPopup(`<b>${accident.location_text || accident.location_name || "Accident"}</b><br>${coordinates(accident)}<br>${formatTime(accident.sensor_time || accident.created_at)}`);
        marker.on("click", () => onSelect(accident));
        layerRef.current.push(marker);
        bounds.push([lat, lng]);
      });

      if (bounds.length) mapRef.current.fitBounds(bounds, { padding: [30, 30], maxZoom: 14 });
    }
    draw();
  }, [accidents, onSelect]);

  return <div id="dashboardMap" className="map-box" />;
}

export default function DashboardPage() {
  const [accidents, setAccidents] = useState([]);
  const [storage, setStorage] = useState("database");
  const [alerts, setAlerts] = useState([]);
  const [alertAccident, setAlertAccident] = useState(null);
  const [sensorAlert, setSensorAlert] = useState(false);
  const [simulating, setSimulating] = useState(false);
  const knownIdsRef = useRef(new Set());
  const primedRef = useRef(false);

  const latest = useMemo(() => accidents.find(hasMapCoordinates), [accidents]);
  const total = accidents.length;
  const active = accidents.filter((accident) => accident.accident_detected).length;
  const critical = accidents.filter((accident) => ["critical", "high"].includes(String(accident.severity || "").toLowerCase())).length;

  const showAccidentAlert = useCallback((accident, source = "Database") => {
    setAlertAccident(accident);
    setSensorAlert(true);
    setAlerts((items) => [
      {
        id: `${Date.now()}-${accident.id || "new"}`,
        title: `NEW: Accident Detected - ${accident.location_text || accident.location_name || coordinates(accident)}`,
        desc: `${source} record received. Severity: ${String(accident.severity || "high").toUpperCase()}. GPS: ${coordinates(accident)}`,
        critical: true
      },
      ...items
    ].slice(0, 8));
    window.setTimeout(() => setSensorAlert(false), 5000);
  }, []);

  const loadAccidents = useCallback(async ({ announceNew = true } = {}) => {
    const response = await fetch(`${apiEndpoint()}?limit=25`, { cache: "no-store" });
    const result = await response.json();
    if (!response.ok || !result.success) throw new Error(result.message || "Failed to load accidents");
    const nextAccidents = result.accidents || [];
    setStorage(result.storage || "database");
    setAccidents(nextAccidents);

    const currentIds = new Set(nextAccidents.map((accident) => String(accident.id || `${accident.device_id}-${accident.sensor_time}`)));
    if (!primedRef.current || !announceNew) {
      knownIdsRef.current = currentIds;
      primedRef.current = true;
      return;
    }
    const newAccident = nextAccidents.find((accident) => !knownIdsRef.current.has(String(accident.id || `${accident.device_id}-${accident.sensor_time}`)));
    knownIdsRef.current = currentIds;
    if (newAccident) showAccidentAlert(newAccident, "Database");
  }, [showAccidentAlert]);

  useEffect(() => {
    loadAccidents({ announceNew: false }).catch(console.error);
    const timer = window.setInterval(() => loadAccidents().catch(console.error), pollMs);
    return () => window.clearInterval(timer);
  }, [loadAccidents]);

  async function simulateAccident() {
    if (simulating) return;
    setSimulating(true);
    const loc = locations[Math.floor(Math.random() * locations.length)];
    const timestamp = new Date();
    const payload = {
      device_id: "dashboard-simulator",
      accident_detected: true,
      severity: "critical",
      latitude: loc.latitude,
      longitude: loc.longitude,
      location_text: loc.name,
      gps_text: loc.gps,
      sensor_details: loc.sensor,
      sensor_time: timestamp.toISOString(),
      raw_sensor_data: { source: "dashboard_simulation", mpu_g: 8.4, vibration_hz: 340, gps_fix_available: true }
    };
    showAccidentAlert(payload, "Simulator");
    try {
      const response = await fetch(apiEndpoint(), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });
      const result = await response.json();
      if (!response.ok || !result.success) throw new Error(result.message || "Failed to save simulated accident");
      await loadAccidents({ announceNew: false });
    } catch (error) {
      console.error(error);
    } finally {
      window.setTimeout(() => setSimulating(false), 1600);
    }
  }

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="logo-box"><div className="logo-mark">AAS</div><div className="logo-title">Accident Alert</div><div className="logo-sub">Smart accident detection</div></div>
        <div className="nav-title">Main</div>
        <Link className="nav-link active" href="/"><span className="nav-icon">📊</span>Overview</Link>
        <Link className="nav-link" href="/accidents"><span className="nav-icon">🚨</span>Accidents</Link>
      </aside>

      <main className="main">
        <div className="mobile-tabs">
          <Link className="mobile-tab active" href="/">Dashboard</Link>
          <Link className="mobile-tab" href="/accidents">Accidents</Link>
        </div>
        <header className="topbar">
          <div><h1 className="page-title">Live Dashboard</h1><div className="page-sub">{storage === "supabase" ? "Supabase" : "SQLite"} database monitoring</div></div>
          <div className="top-actions">
            <button className="btn primary" onClick={simulateAccident} disabled={simulating}>🚨 Simulate</button>
            <Link className="btn" href="/accidents">View All</Link>
          </div>
        </header>
        <div className="live-bar"><span className="live-dot" />LIVE MONITORING ACTIVE <span>ESP32 · MPU6050 · GPS</span></div>

        <section className="content">
          <div className="panel" style={{ marginBottom: 18 }}>
            <div className="panel-head">
              <div><div className="panel-title">Real-Time Sensor Data</div><div className="panel-sub">Latest real database accident stays visible here. New backend rows trigger the same alert popup as simulation.</div></div>
            </div>
            <div className="sensor-grid">
              {["ESP32 Controller", "MPU6050 Accel", "Vibration Sensor", "GPS Module"].map((name) => (
                <div className={`sensor-card ${sensorAlert ? "triggered" : ""}`} key={name}>
                  <div className="sensor-name">{name}</div>
                  <div className="sensor-value">{sensorAlert ? "ALERT" : name === "GPS Module" ? (latest ? coordinates(latest) : "Waiting") : "Normal"}</div>
                </div>
              ))}
            </div>
            <div className="latest-grid" style={{ marginTop: 12 }}>
              <div className="latest-card"><div className="latest-label">Latest Latitude</div><div className="latest-value">{latest ? Number(latest.latitude).toFixed(6) : "No data"}</div></div>
              <div className="latest-card"><div className="latest-label">Latest Longitude</div><div className="latest-value">{latest ? Number(latest.longitude).toFixed(6) : "No data"}</div></div>
              <div className="latest-card"><div className="latest-label">Database Record</div><div className="latest-value">{latest ? `#${latest.id || "NA"}` : "No data"}</div></div>
              <div className="latest-card"><div className="latest-label">Last Update</div><div className="latest-value">{latest ? formatTime(latest.sensor_time || latest.created_at) : "No data"}</div></div>
            </div>
            <div className="latest-strip">
              <div><div className="latest-label">Latest Accident From Database</div><div className="latest-value">{latest?.location_text || latest?.location_name || coordinates(latest)}</div><div className="panel-sub">{latest ? `Severity: ${String(latest.severity || "high").toUpperCase()} · Device: ${latest.device_id || "unknown"}` : "Waiting for backend data"}</div></div>
              <button className="btn" onClick={() => latest && showAccidentAlert(latest, "Database")}>Details</button>
            </div>
          </div>

          <div className="summary-grid">
            <div className="stat-card"><div className="stat-label">Total Accidents</div><div className="stat-value">{total}</div><div className="stat-note">Loaded from backend</div></div>
            <div className="stat-card"><div className="stat-label">Active Cases</div><div className="stat-value">{active}</div><div className="stat-note">Accident detected rows</div></div>
            <div className="stat-card"><div className="stat-label">Critical/High</div><div className="stat-value">{critical}</div><div className="stat-note">Requires priority response</div></div>
            <div className="stat-card"><div className="stat-label">Latest Record</div><div className="stat-value">{latest ? `#${latest.id || "NA"}` : "--"}</div><div className="stat-note">{latest ? formatTime(latest.sensor_time || latest.created_at) : "No data"}</div></div>
          </div>

          <div className="grid-2">
            <div className="panel">
              <div className="panel-head"><div><div className="panel-title">Live Accident Map</div><div className="panel-sub">Database accident pins from OpenStreetMap.</div></div></div>
              <DashboardMap accidents={accidents} onSelect={(accident) => showAccidentAlert(accident, "Map")} />
            </div>
            <div className="panel">
              <div className="panel-head"><div><div className="panel-title">Live Alerts</div><div className="panel-sub">Real-time sensor notifications</div></div><button className="btn" onClick={() => setAlerts([])}>Clear</button></div>
              <div className="alert-list">
                {alerts.length ? alerts.map((item) => <div className={`alert-item ${item.critical ? "critical" : ""}`} key={item.id}><div className="alert-title">{item.title}</div><div className="alert-desc">{item.desc}</div></div>) : <div className="empty">No new alerts yet.</div>}
              </div>
            </div>
          </div>

          <div className="panel" style={{ marginTop: 18 }}>
            <div className="panel-head"><div><div className="panel-title">Recent Accident Reports</div><div className="panel-sub">Showing latest 25 backend records.</div></div><Link className="btn" href="/accidents">View All</Link></div>
            <div className="table-wrap">
              <table className="acc-table">
                <thead><tr><th>#</th><th>Location</th><th>Latitude</th><th>Longitude</th><th>Time</th><th>Severity</th><th>Status</th></tr></thead>
                <tbody>
                  {accidents.length ? accidents.map((accident, index) => (
                    <tr key={`${accident.id || index}`} onClick={() => showAccidentAlert(accident, "Table")}>
                      <td><b>{String(index + 1).padStart(3, "0")}</b></td>
                      <td>{accident.location_text || accident.location_name || "Unknown"}</td>
                      <td>{Number.isFinite(Number(accident.latitude)) ? Number(accident.latitude).toFixed(6) : "NA"}</td>
                      <td>{Number.isFinite(Number(accident.longitude)) ? Number(accident.longitude).toFixed(6) : "NA"}</td>
                      <td>{formatTime(accident.sensor_time || accident.created_at)}</td>
                      <td><span className={`badge ${severityClass(accident.severity)}`}>{String(accident.severity || "high").toUpperCase()}</span></td>
                      <td><span className={`badge ${accident.accident_detected ? "active" : "resolved"}`}>{accident.accident_detected ? "Active" : "Resolved"}</span></td>
                    </tr>
                  )) : <tr><td colSpan="7" className="empty">No accident reports found.</td></tr>}
                </tbody>
              </table>
            </div>
          </div>
        </section>
      </main>

      <div className={`phone-alert ${alertAccident ? "show" : ""}`}>
        <div className="phone-head"><strong>🚨 ACCIDENT DETECTED</strong><button className="btn danger" onClick={() => setAlertAccident(null)}>Close</button></div>
        {alertAccident && <div className="phone-body">
          <div className="phone-row"><span className="phone-label">Location</span><span className="phone-value">{alertAccident.location_text || alertAccident.location_name || coordinates(alertAccident)}</span></div>
          <div className="phone-row"><span className="phone-label">Time</span><span className="phone-value">{formatTime(alertAccident.sensor_time || alertAccident.created_at)}</span></div>
          <div className="phone-row"><span className="phone-label">Sensor</span><span className="phone-value">{sensorDetails(alertAccident)}</span></div>
          <div className="phone-row"><span className="phone-label">GPS</span><span className="phone-value">{alertAccident.gps_text || coordinates(alertAccident)}</span></div>
        </div>}
      </div>
    </div>
  );
}
