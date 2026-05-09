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
);

CREATE TABLE IF NOT EXISTS accident_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    location_name TEXT NOT NULL,
    latitude REAL NOT NULL,
    longitude REAL NOT NULL,
    gps_text TEXT,
    sensor_details TEXT,
    accident_time TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
