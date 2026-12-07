-- ═══════════════════════════════════════════════════════════════
-- Factory Floor Traffic & Bay Interlock System — Project Queries
-- Database: factory_traffic_system
-- How to use in pgAdmin:
--   1. Open pgAdmin → query tool (Tools → Query Tool)
--   2. File → Open → select this file
--   3. Select any query and press F5 to run just that part
-- ═══════════════════════════════════════════════════════════════


-- ───────────────────────────────────────────────────────────────
-- 1. TABLES (run once)
-- ───────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS vehicles (
  id             SERIAL PRIMARY KEY,
  vehicle_number VARCHAR(50)  NOT NULL UNIQUE,
  vehicle_type   VARCHAR(50)  NOT NULL
                 CHECK (vehicle_type IN ('TRUCK','FORKLIFT','EMPLOYEE_VEHICLE','EMERGENCY')),
  created_at     TIMESTAMPTZ  NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS bay_interlocks (
  id          SERIAL PRIMARY KEY,
  junction_id TEXT NOT NULL REFERENCES "Junction"(id) ON DELETE CASCADE,
  bay_name    VARCHAR(50) NOT NULL,
  locked_by   VARCHAR(50),
  locked_at   TIMESTAMPTZ,
  released_at TIMESTAMPTZ,
  CHECK (released_at IS NULL OR released_at >= locked_at)
);


-- ───────────────────────────────────────────────────────────────
-- 2. SAMPLE DATA (run once)
-- ───────────────────────────────────────────────────────────────

INSERT INTO vehicles (vehicle_number, vehicle_type) VALUES
  ('MH-12-AB-1234', 'TRUCK'),
  ('MH-12-CD-5678', 'FORKLIFT'),
  ('MH-12-EF-9012', 'EMPLOYEE_VEHICLE'),
  ('MH-12-GH-3456', 'EMERGENCY')
ON CONFLICT (vehicle_number) DO NOTHING;

INSERT INTO bay_interlocks (junction_id, bay_name, locked_by, locked_at)
SELECT id,
       CASE WHEN name LIKE '%Bay B%' THEN 'Bay B'
            WHEN name LIKE '%Bay A%' THEN 'Bay A'
            ELSE name END,
       NULL, NULL
FROM "Junction" j
WHERE NOT EXISTS (
  SELECT 1 FROM bay_interlocks b
  WHERE b.junction_id = j.id AND b.bay_name =
    CASE WHEN j.name LIKE '%Bay B%' THEN 'Bay B'
         WHEN j.name LIKE '%Bay A%' THEN 'Bay A'
         ELSE j.name END
);


-- ───────────────────────────────────────────────────────────────
-- 3. REPORT QUERIES (highlight one and press F5)
-- ───────────────────────────────────────────────────────────────

-- A) Events per junction
SELECT j.name, count(*) AS events
FROM "TelemetryEvent" e
JOIN "Junction" j ON j.id = e."junctionId"
GROUP BY j.name
ORDER BY events DESC;

-- B) Per-lane queue pressure (last 10 minutes)
SELECT "junctionId", "direction", count(*) AS waiting
FROM "TelemetryEvent"
WHERE "eventType" = 'VEHICLE_ARRIVED'
  AND "occurredAt" > now() - interval '10 minutes'
GROUP BY "junctionId", "direction"
ORDER BY waiting DESC;

-- C) Command health: ACK vs REJECTED vs TIMED_OUT
SELECT status, count(*) AS n,
       round(100.0 * count(*) / sum(count(*)) OVER (), 1) AS pct
FROM "ControllerCommand"
GROUP BY status
ORDER BY n DESC;

-- D) Dwell time per vehicle (arrival → clearance), top 10
SELECT "vehicleId",
       min("occurredAt") AS arrived,
       max("occurredAt") AS cleared,
       round(EXTRACT(EPOCH FROM (max("occurredAt") - min("occurredAt")))) AS seconds
FROM "TelemetryEvent"
WHERE "eventType" IN ('VEHICLE_ARRIVED','VEHICLE_CLEARED')
GROUP BY "vehicleId"
HAVING count(DISTINCT "eventType") = 2
ORDER BY seconds DESC
LIMIT 10;

-- E) Audit trail for Bay A (latest 20)
SELECT "eventType", "direction", "mode", "description", "createdAt"
FROM "AuditLog"
WHERE "junctionId" = 'j_mxcviwvz_1'
ORDER BY "createdAt" DESC
LIMIT 20;

-- F) Emergency events
SELECT "junctionId", "eventType", "occurredAt"
FROM "TelemetryEvent"
WHERE "eventType" LIKE '%EMERGENCY%'
ORDER BY "occurredAt" DESC;

-- G) Vehicle master list joined to its events
SELECT v.vehicle_number, v.vehicle_type,
       e."eventType", e."direction", e."occurredAt"
FROM "TelemetryEvent" e
JOIN vehicles v ON v.id::text = e."vehicleId"
ORDER BY e."occurredAt" DESC;

-- H) Active bay interlocks
SELECT b.bay_name, j.name AS junction, b.locked_by, b.locked_at
FROM bay_interlocks b
JOIN "Junction" j ON j.id = b.junction_id
WHERE b.released_at IS NULL
ORDER BY b.locked_at DESC;

-- I) Junction list with current state
SELECT id, name, mode, "desiredPhase", "actualPhase",
       "controllerStatus", version, "updatedAt"
FROM "Junction"
ORDER BY "createdAt";

-- J) Events per hour (last 24 hours)
SELECT date_trunc('hour', "occurredAt") AS hour, count(*) AS events
FROM "TelemetryEvent"
WHERE "occurredAt" > now() - interval '24 hours'
GROUP BY 1
ORDER BY 1 DESC;

-- K) Vehicles still in queue (arrived but never cleared)
SELECT "vehicleId", "vehicleType", "direction", min("occurredAt") AS waiting_since
FROM "TelemetryEvent"
WHERE "eventType" = 'VEHICLE_ARRIVED'
GROUP BY "vehicleId", "vehicleType", "direction"
HAVING count(*) > (
  SELECT count(*) FROM "TelemetryEvent" c
  WHERE c."eventType" = 'VEHICLE_CLEARED'
    AND c."vehicleId" = "TelemetryEvent"."vehicleId"
)
ORDER BY waiting_since;

-- L) Audit summary by event type
SELECT "eventType", count(*) AS n, max("createdAt") AS latest
FROM "AuditLog"
GROUP BY "eventType"
ORDER BY n DESC;

-- M) Average command ACK time per junction (seconds)
SELECT j.name,
       round(avg(EXTRACT(EPOCH FROM (c."ackAt" - c."issuedAt"))), 2) AS avg_ack_seconds,
       count(*) AS commands
FROM "ControllerCommand" c
JOIN "Junction" j ON j.id = c."junctionId"
WHERE c."ackAt" IS NOT NULL
GROUP BY j.name
ORDER BY avg_ack_seconds DESC;

-- N) All vehicles in the master list
SELECT * FROM vehicles ORDER BY id;

-- O) All bay interlocks
SELECT b.*, j.name AS junction
FROM bay_interlocks b
JOIN "Junction" j ON j.id = b.junction_id
ORDER BY b.id;


-- ───────────────────────────────────────────────────────────────
-- 4. MAINTENANCE (careful — deletes data)
-- ───────────────────────────────────────────────────────────────

-- Delete a junction completely (children first)
-- Replace '<JUNCTION_ID>' with a real id before running:
--
-- BEGIN;
-- DELETE FROM "AuditLog"          WHERE "junctionId" = '<JUNCTION_ID>';
-- DELETE FROM "TelemetryEvent"    WHERE "junctionId" = '<JUNCTION_ID>';
-- DELETE FROM "VehicleSequence"   WHERE "junctionId" = '<JUNCTION_ID>';
-- DELETE FROM "ControllerCommand" WHERE "junctionId" = '<JUNCTION_ID>';
-- DELETE FROM bay_interlocks      WHERE junction_id  = '<JUNCTION_ID>';
-- DELETE FROM "Junction"          WHERE id           = '<JUNCTION_ID>';
-- COMMIT;
