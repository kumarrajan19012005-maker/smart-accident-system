"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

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
  return date.toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

function coordinatePair(accident) {
  const lat = Number(accident?.latitude);
  const lng = Number(accident?.longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return ["Not available", "Not available"];
  return [lat.toFixed(6), lng.toFixed(6)];
}

function hasMapCoordinates(accident) {
  const lat = Number(accident?.latitude);
  const lng = Number(accident?.longitude);
  return Number.isFinite(lat) && Number.isFinite(lng) && !(lat === 0 && lng === 0);
}

function parseRawSensorData(accident) {
  const raw = accident?.raw_sensor_data;
  if (!raw) return {};
  if (typeof raw === "object") return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

function isDashboardDummyAccident(accident) {
  const raw = parseRawSensorData(accident);
  return accident?.device_id === "dashboard-simulator" || raw.source === "dashboard_simulation";
}

function fallbackLocation(accident) {
  const stored = accident?.expected_location || accident?.location_text || accident?.location_name || "";
  if (stored && stored !== "NA") return stored;
  return hasMapCoordinates(accident) ? coordinatePair(accident).join(", ") : "GPS location not available";
}

function displayLocation(accident) {
  return accident?.expected_location || fallbackLocation(accident);
}

function severityClass(severity) {
  const value = String(severity || "high").toLowerCase();
  if (value === "low") return "low";
  if (value === "medium") return "medium";
  if (value === "critical") return "critical";
  return "high";
}

function markerColor(accident) {
  const severity = String(accident?.severity || "high").toLowerCase();
  if (severity === "low") return "#22c55e";
  if (severity === "medium") return "#ff8c42";
  return "#ff3b3b";
}

function detailRows(accident) {
  if (!accident) return [];
  const [lat, lng] = coordinatePair(accident);
  const raw = typeof accident.raw_sensor_data === "string" ? accident.raw_sensor_data : JSON.stringify(accident.raw_sensor_data || {}, null, 2);
  return [
    ["Record ID", `#${accident.id || "NA"}`],
    ["Expected Location", displayLocation(accident)],
    ["Database Location", accident.location_text || accident.location_name || "Unknown"],
    ["Coordinates", `${lat}, ${lng}`],
    ["Time", formatTime(accident.sensor_time || accident.accident_time || accident.created_at)],
    ["Severity", String(accident.severity || "high").toUpperCase()],
    ["Status", accident.accident_detected ? "Active accident alert" : "Resolved"],
    ["Device", accident.device_id || "unknown"],
    ["GPS Text", accident.gps_text || `${lat}, ${lng}`],
    ["Sensor Details", accident.sensor_details || "Not available"],
    ["Raw Sensor Data", raw || "Not available"]
  ];
}

function AccidentMap({ accidents, selectedIndex, onSelect, focusRequest }) {
  const mapRef = useRef(null);
  const markerRef = useRef([]);

  useEffect(() => {
    let mounted = true;
    async function init() {
      if (mapRef.current || typeof window === "undefined") return;
      const L = await import("leaflet");
      if (!mounted) return;
      mapRef.current = L.map("historyMap", { zoomControl: true }).setView([22.9734, 78.6569], 5);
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
      markerRef.current.forEach((marker) => marker?.remove());
      markerRef.current = [];
      const bounds = [];

      accidents.forEach((accident, index) => {
        if (!hasMapCoordinates(accident)) return;
        const lat = Number(accident.latitude);
        const lng = Number(accident.longitude);
        const marker = L.circleMarker([lat, lng], {
          radius: index === selectedIndex ? 12 : 9,
          color: markerColor(accident),
          weight: index === selectedIndex ? 3 : 2,
          fillColor: markerColor(accident),
          fillOpacity: 0.85
        }).addTo(mapRef.current);
        marker.bindPopup(`<b>${displayLocation(accident)}</b><br>Record #${accident.id || "NA"}<br>${coordinatePair(accident).join(", ")}<br>${String(accident.severity || "high").toUpperCase()}`);
        marker.on("click", () => onSelect(index));
        markerRef.current[index] = marker;
        bounds.push([lat, lng]);
      });

      if (bounds.length && !focusRequest) {
        mapRef.current.fitBounds(bounds, { padding: [35, 35], maxZoom: 12 });
      }
    }
    draw();
  }, [accidents, selectedIndex, onSelect, focusRequest]);

  useEffect(() => {
    if (!mapRef.current || !focusRequest) return;
    const accident = accidents[focusRequest.index];
    if (!accident || !hasMapCoordinates(accident)) return;
    const lat = Number(accident.latitude);
    const lng = Number(accident.longitude);
    mapRef.current.setView([lat, lng], 15);
    markerRef.current[focusRequest.index]?.openPopup();
  }, [focusRequest, accidents]);

  return <div id="historyMap" className="history-map" />;
}

export default function AccidentHistoryPage() {
  const [accidents, setAccidents] = useState([]);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [query, setQuery] = useState("");
  const [sourceText, setSourceText] = useState("Loading accident database...");
  const [focusRequest, setFocusRequest] = useState(null);
  const geocodeRunRef = useRef(0);

  const filteredRows = useMemo(() => {
    const search = query.trim().toLowerCase();
    return accidents.filter((accident) => {
      const haystack = [
        accident.id,
        accident.location_text,
        accident.location_name,
        accident.expected_location,
        accident.device_id,
        accident.severity,
        accident.latitude,
        accident.longitude
      ].join(" ").toLowerCase();
      return !search || haystack.includes(search);
    });
  }, [accidents, query]);

  const selected = accidents[selectedIndex];
  const total = accidents.length;
  const active = accidents.filter((accident) => accident.accident_detected).length;
  const critical = accidents.filter((accident) => ["critical", "high"].includes(String(accident.severity || "").toLowerCase())).length;

  const selectAccident = useCallback((index) => {
    setSelectedIndex(index);
  }, []);

  function seeOnMap(event, index) {
    event.stopPropagation();
    if (!hasMapCoordinates(accidents[index])) return;
    setSelectedIndex(index);
    setFocusRequest({ index, time: Date.now() });
    document.getElementById("historyMap")?.scrollIntoView({ behavior: "smooth", block: "center" });
  }

  async function reverseGeocode(accident) {
    if (!hasMapCoordinates(accident)) return fallbackLocation(accident);
    const [lat, lng] = coordinatePair(accident);
    const key = `${lat},${lng}`;
    const cache = JSON.parse(localStorage.getItem("accidentLocationCache") || "{}");
    if (cache[key]) return cache[key];

    const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${encodeURIComponent(lat)}&lon=${encodeURIComponent(lng)}&zoom=18&addressdetails=1`;
    const response = await fetch(url, { headers: { Accept: "application/json" } });
    if (!response.ok) throw new Error("OpenStreetMap location lookup failed");
    const result = await response.json();
    const name = result.display_name || fallbackLocation(accident);
    cache[key] = name;
    localStorage.setItem("accidentLocationCache", JSON.stringify(cache));
    return name;
  }

  const loadExpectedLocations = useCallback(async (nextAccidents) => {
    const runId = ++geocodeRunRef.current;
    const updated = [...nextAccidents];
    for (let index = 0; index < updated.length; index += 1) {
      if (runId !== geocodeRunRef.current) return;
      try {
        updated[index] = { ...updated[index], expected_location: await reverseGeocode(updated[index]) };
        setAccidents([...updated]);
        await new Promise((resolve) => window.setTimeout(resolve, 1000));
      } catch {
        updated[index] = { ...updated[index], expected_location: fallbackLocation(updated[index]) };
      }
    }
  }, []);

  const loadAccidents = useCallback(async () => {
    setSourceText("Refreshing accident database...");
    try {
      const response = await fetch(`${apiEndpoint()}?limit=500`, { cache: "no-store" });
      const result = await response.json();
      if (!response.ok || !result.success) throw new Error(result.message || "Failed to load accidents");
      const nextAccidents = (result.accidents || []).filter((accident) => !isDashboardDummyAccident(accident));
      setAccidents(nextAccidents);
      setSelectedIndex((current) => Math.min(current, Math.max(nextAccidents.length - 1, 0)));
      setSourceText(`${result.storage === "supabase" ? "Supabase" : "SQLite"} database - ${nextAccidents.length} real records loaded`);
      loadExpectedLocations(nextAccidents);
    } catch (error) {
      setSourceText(`Backend fetch failed - ${error.message}`);
    }
  }, [loadExpectedLocations]);

  useEffect(() => {
    loadAccidents();
    const timer = window.setInterval(loadAccidents, 15000);
    return () => window.clearInterval(timer);
  }, [loadAccidents]);

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="logo-box"><div className="logo-mark">AAS</div><div className="logo-title">Accident Alert</div><div className="logo-sub">Smart accident detection</div></div>
        <div className="nav-title">Main</div>
        <Link className="nav-link" href="/"><span className="nav-icon">📊</span>Overview</Link>
        <Link className="nav-link active" href="/accidents"><span className="nav-icon">🚨</span>Accidents</Link>
      </aside>

      <main className="main">
        <div className="mobile-tabs">
          <Link className="mobile-tab" href="/">Dashboard</Link>
          <Link className="mobile-tab active" href="/accidents">Accidents</Link>
        </div>
        <header className="topbar">
          <div><h1 className="page-title">All Accident Reports</h1><div className="page-sub">{sourceText}</div></div>
          <div className="top-actions">
            <input className="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search location, device, severity" />
            <button className="btn" onClick={loadAccidents}>Refresh</button>
            <Link className="btn primary" href="/">Dashboard</Link>
          </div>
        </header>

        <section className="content">
          <div className="summary-grid">
            <div className="stat-card"><div className="stat-label">Total Accidents</div><div className="stat-value">{total}</div></div>
            <div className="stat-card"><div className="stat-label">Active Cases</div><div className="stat-value">{active}</div></div>
            <div className="stat-card"><div className="stat-label">Critical/High</div><div className="stat-value">{critical}</div></div>
            <div className="stat-card"><div className="stat-label">Latest Record</div><div className="stat-value">{accidents[0] ? `#${accidents[0].id || "NA"}` : "--"}</div></div>
          </div>

          <div className="panel" style={{ marginBottom: 18 }}>
            <div className="panel-head"><div><div className="panel-title">Combined Accident Map</div><div className="panel-sub">All real accident coordinates are shown together. GPS 0,0 rows stay in the table but are not mapped.</div></div></div>
            <AccidentMap accidents={accidents} selectedIndex={selectedIndex} onSelect={selectAccident} focusRequest={focusRequest} />
          </div>

          <div className="grid-2">
            <div className="panel">
              <div className="panel-head"><div><div className="panel-title">Database Accident List</div><div className="panel-sub">Click any row for details, or use See on map to focus the marker.</div></div></div>
              <div className="table-wrap">
                <table className="acc-table">
                  <thead><tr><th>ID</th><th>Expected Location</th><th>Latitude</th><th>Longitude</th><th>Time</th><th>Severity</th><th>Status</th><th>Device</th><th>Map</th></tr></thead>
                  <tbody>
                    {filteredRows.length ? filteredRows.map((accident) => {
                      const index = accidents.indexOf(accident);
                      const [lat, lng] = coordinatePair(accident);
                      return (
                        <tr key={`${accident.id || index}`} onClick={() => selectAccident(index)}>
                          <td><b>#{accident.id || index + 1}</b></td>
                          <td>{displayLocation(accident)}</td>
                          <td>{lat}</td>
                          <td>{lng}</td>
                          <td>{formatTime(accident.sensor_time || accident.accident_time || accident.created_at)}</td>
                          <td><span className={`badge ${severityClass(accident.severity)}`}>{String(accident.severity || "high").toUpperCase()}</span></td>
                          <td><span className={`badge ${accident.accident_detected ? "active" : "resolved"}`}>{accident.accident_detected ? "Active" : "Resolved"}</span></td>
                          <td>{accident.device_id || "unknown"}</td>
                          <td><button className="btn" disabled={!hasMapCoordinates(accident)} onClick={(event) => seeOnMap(event, index)}>See on map</button></td>
                        </tr>
                      );
                    }) : <tr><td colSpan="9" className="empty">No accident reports found.</td></tr>}
                  </tbody>
                </table>
              </div>
            </div>

            <aside className="panel">
              <div className="panel-head"><div><div className="panel-title">Accident Details</div><div className="panel-sub">Latest accident is selected automatically.</div></div></div>
              <div className="detail-grid">
                {selected ? detailRows(selected).map(([label, value]) => (
                  <div className="detail-row" key={label}><div className="detail-label">{label}</div><div className="detail-value">{value}</div></div>
                )) : <div className="empty">No accident selected.</div>}
              </div>
            </aside>
          </div>
        </section>
      </main>
    </div>
  );
}
