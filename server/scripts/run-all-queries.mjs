import { makeClient } from "./db-client.mjs";

const c = makeClient();
await c.connect();

const run = async (label, sql) => {
  try {
    const r = await c.query(sql);
    console.log(`\n=== ${label} ===`);
    if (r.fields && r.fields.length && r.rows.length) {
      console.table(r.rows);
    } else if (r.fields && r.fields.length) {
      console.log("(0 rows)");
    } else {
      console.log(r.command, "- rows:", r.rowCount);
    }
    return r;
  } catch (e) {
    console.log(`\n=== ${label} === ERROR: ${e.message}`);
  }
};

await run("CREATE vehicles", `
CREATE TABLE IF NOT EXISTS vehicles (
  id             SERIAL PRIMARY KEY,
  vehicle_number VARCHAR(50)  NOT NULL UNIQUE,
  vehicle_type   VARCHAR(50)  NOT NULL
                 CHECK (vehicle_type IN ('TRUCK','FORKLIFT','EMPLOYEE_VEHICLE','EMERGENCY')),
  created_at     TIMESTAMPTZ  NOT NULL DEFAULT CURRENT_TIMESTAMP
)`);

await run("CREATE bay_interlocks", `
CREATE TABLE IF NOT EXISTS bay_interlocks (
  id          SERIAL PRIMARY KEY,
  junction_id TEXT NOT NULL REFERENCES "Junction"(id) ON DELETE CASCADE,
  bay_name    VARCHAR(50) NOT NULL,
  locked_by   VARCHAR(50),
  locked_at   TIMESTAMPTZ,
  released_at TIMESTAMPTZ,
  CHECK (released_at IS NULL OR released_at >= locked_at)
)`);


await run("INSERT vehicles", `
INSERT INTO vehicles (vehicle_number, vehicle_type) VALUES
  ('MH-12-AB-1234', 'TRUCK'),
  ('MH-12-CD-5678', 'FORKLIFT'),
  ('MH-12-EF-9012', 'EMPLOYEE_VEHICLE'),
  ('MH-12-GH-3456', 'EMERGENCY')
ON CONFLICT (vehicle_number) DO NOTHING`);

await run("INSERT bay_interlocks", `
INSERT INTO bay_interlocks (junction_id, bay_name, locked_by, locked_at)
SELECT id, 'Bay A', NULL, NULL FROM "Junction" WHERE name = 'Bay A Intersection'
AND NOT EXISTS (SELECT 1 FROM bay_interlocks b WHERE b.junction_id = "Junction".id AND b.bay_name = 'Bay A')`);


await run("A) Events per junction", `
SELECT j.name, count(*) AS events
FROM "TelemetryEvent" e
JOIN "Junction" j ON j.id = e."junctionId"
GROUP BY j.name
ORDER BY events DESC`);

await run("B) Per-lane queue pressure (last 10 min)", `
SELECT "junctionId", "direction", count(*) AS waiting
FROM "TelemetryEvent"
WHERE "eventType" = 'VEHICLE_ARRIVED'
  AND "occurredAt" > now() - interval '10 minutes'
GROUP BY "junctionId", "direction"
ORDER BY waiting DESC`);

await run("C) Command health", `
SELECT status, count(*) AS n,
       round(100.0 * count(*) / sum(count(*)) OVER (), 1) AS pct
FROM "ControllerCommand"
GROUP BY status
ORDER BY n DESC`);

await run("D) Dwell time top 10", `
SELECT "vehicleId",
       min("occurredAt") AS arrived,
       max("occurredAt") AS cleared,
       round(EXTRACT(EPOCH FROM (max("occurredAt") - min("occurredAt")))) AS seconds
FROM "TelemetryEvent"
WHERE "eventType" IN ('VEHICLE_ARRIVED','VEHICLE_CLEARED')
GROUP BY "vehicleId"
HAVING count(DISTINCT "eventType") = 2
ORDER BY seconds DESC
LIMIT 10`);

await run("E) Audit trail (latest 20)", `
SELECT "eventType", "direction", "mode", "description", "createdAt"
FROM "AuditLog"
WHERE "junctionId" = 'j_mxcviwvz_1'
ORDER BY "createdAt" DESC
LIMIT 20`);

await run("F) Emergency events", `
SELECT "junctionId", "occurredAt"
FROM "TelemetryEvent"
WHERE "eventType" LIKE '%EMERGENCY%'
ORDER BY "occurredAt" DESC
LIMIT 20`);

await run("G) Vehicles joined to events", `
SELECT v.vehicle_number, v.vehicle_type,
       e."eventType", e."direction", e."occurredAt"
FROM "TelemetryEvent" e
JOIN vehicles v ON v.id::text = e."vehicleId"
ORDER BY e."occurredAt" DESC
LIMIT 20`);

await run("H) Active bay interlocks", `
SELECT b.bay_name, j.name AS junction, b.locked_by, b.locked_at
FROM bay_interlocks b
JOIN "Junction" j ON j.id = b.junction_id
WHERE b.released_at IS NULL
ORDER BY b.locked_at DESC`);

await run("I) Junction list with state", `
SELECT id, name, mode, "desiredPhase", "actualPhase",
       "controllerStatus", version, "updatedAt"
FROM "Junction"
ORDER BY "createdAt"`);

await run("J) Events per hour (last 24h)", `
SELECT date_trunc('hour', "occurredAt") AS hour, count(*) AS events
FROM "TelemetryEvent"
WHERE "occurredAt" > now() - interval '24 hours'
GROUP BY 1
ORDER BY 1 DESC`);

await run("K) Vehicles still in queue", `
SELECT "vehicleId", "vehicleType", "direction", min("occurredAt") AS waiting_since
FROM "TelemetryEvent"
WHERE "eventType" = 'VEHICLE_ARRIVED'
GROUP BY "vehicleId", "vehicleType", "direction"
HAVING count(*) > (
  SELECT count(*) FROM "TelemetryEvent" c
  WHERE c."eventType" = 'VEHICLE_CLEARED' AND c."vehicleId" = "TelemetryEvent"."vehicleId"
)
ORDER BY waiting_since
LIMIT 20`);

await run("L) Audit summary by event type", `
SELECT "eventType", count(*) AS n, max("createdAt") AS latest
FROM "AuditLog"
GROUP BY "eventType"
ORDER BY n DESC`);

await run("M) Avg command ACK time per junction", `
SELECT j.name,
       round(avg(EXTRACT(EPOCH FROM (c."ackAt" - c."issuedAt"))), 2) AS avg_ack_seconds,
       count(*) AS commands
FROM "ControllerCommand" c
JOIN "Junction" j ON j.id = c."junctionId"
WHERE c."ackAt" IS NOT NULL
GROUP BY j.name
ORDER BY avg_ack_seconds DESC`);

await c.end();
console.log("\nDONE — all statements executed.");
