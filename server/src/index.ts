
import "dotenv/config";
import express from "express";
import cors from "cors";
import { registry } from "./registry.js";
import { initDb, safePersist, db } from "./db.js";
import type { AuditEntry, TelemetryEvent, VehicleType, Direction } from "@/lib/types";

const PORT = Number(process.env.PORT ?? 4000);
const TRAFFIC_SIM = process.env.TRAFFIC_SIM !== "0";

const app = express();
app.use(cors());
app.use(express.json({ limit: "1mb" }));


function fail(res: express.Response, status: number, message: string): void {
  res.status(status).json({ error: message });
}

function isVehicleType(v: unknown): v is VehicleType {
  return v === "EMERGENCY" || v === "TRUCK" || v === "FORKLIFT" || v === "EMPLOYEE_VEHICLE";
}
function isDirection(v: unknown): v is Direction {
  return v === "NORTH" || v === "SOUTH" || v === "EAST" || v === "WEST";
}


app.get("/api/junctions", (_req, res) => {
  res.json(registry.list());
});

app.post("/api/junctions", (req, res) => {
  const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
  if (!name) return fail(res, 400, "name is required");
  res.status(201).json(registry.create(name));
});

app.get("/api/junctions/:id", (req, res) => {
  const snap = registry.snapshot(req.params.id);
  if (!snap) return fail(res, 404, "Unknown junction");
  res.json(snap);
});

app.post("/api/junctions/:id/commands", async (req, res) => {
  const id = req.params.id;
  if (!registry.has(id)) return fail(res, 404, "Unknown junction");
  const body = req.body ?? {};
  if (body.command_type !== "MANUAL_GREEN_REQUEST" && body.command_type !== "RETURN_TO_AUTOMATIC") {
    return fail(res, 400, "command_type must be MANUAL_GREEN_REQUEST or RETURN_TO_AUTOMATIC");
  }
  if (body.command_type === "MANUAL_GREEN_REQUEST" && !isDirection(body.direction)) {
    return fail(res, 400, "direction must be NORTH|SOUTH|EAST|WEST");
  }
  const ifMatch = req.headers["if-match"];
  const version = typeof ifMatch === "string" && /^\d+$/.test(ifMatch) ? Number(ifMatch) : undefined;
  try {
    const response = await registry.sendCommand(
      id,
      { command_type: body.command_type, direction: body.direction, request_id: body.request_id },
      version,
    );
    res.json(response);
  } catch (err) {
    fail(res, 500, err instanceof Error ? err.message : "command failed");
  }
});


app.delete("/api/junctions/:id", async (req, res) => {
  const id = req.params.id;
  if (!registry.has(id)) return fail(res, 404, "Unknown junction");
  registry.remove(id);
  await safePersist("delete junction", (p) =>
    p.$transaction([
      p.auditLog.deleteMany({ where: { junctionId: id } }),
      p.telemetryEvent.deleteMany({ where: { junctionId: id } }),
      p.vehicleSequence.deleteMany({ where: { junctionId: id } }),
      p.controllerCommand.deleteMany({ where: { junctionId: id } }),
      p.junction.delete({ where: { id } }),
    ]),
  );
  res.json({ ok: true, deleted: id });
});

app.get("/api/junctions/:id/history", (req, res) => {
  const id = req.params.id;
  if (!registry.has(id)) return fail(res, 404, "Unknown junction");
  const q = req.query;
  const limit = q.limit !== undefined ? Number(q.limit) : undefined;
  res.json(
    registry.history(id, {
      event_type: typeof q.event_type === "string" ? q.event_type : undefined,
      direction: typeof q.direction === "string" ? (q.direction as never) : undefined,
      mode: typeof q.mode === "string" ? (q.mode as never) : undefined,
      limit: Number.isFinite(limit) ? limit : undefined,
    }),
  );
});


app.post("/api/telemetry/events", async (req, res) => {
  const events = Array.isArray(req.body?.events) ? (req.body.events as TelemetryEvent[]) : null;
  if (!events) return fail(res, 400, "body must be { events: TelemetryEvent[] }");
  if (events.length === 0) return fail(res, 400, "events must not be empty");

  const byJunction = new Map<string, TelemetryEvent[]>();
  for (const e of events) {
    if (!e || typeof e !== "object") return fail(res, 400, "each event must be an object");
    if (typeof e.junction_id !== "string") return fail(res, 400, "junction_id is required");
    if (!registry.has(e.junction_id)) return fail(res, 404, `Unknown junction ${e.junction_id}`);
    if (!isVehicleType(e.vehicle_type)) return fail(res, 400, "vehicle_type must be EMERGENCY|TRUCK|FORKLIFT|EMPLOYEE_VEHICLE");
    if (!isDirection(e.direction)) return fail(res, 400, "direction must be NORTH|SOUTH|EAST|WEST");
    if (e.event_type !== "VEHICLE_ARRIVED" && e.event_type !== "VEHICLE_CLEARED") {
      return fail(res, 400, "event_type must be VEHICLE_ARRIVED|VEHICLE_CLEARED");
    }
    const list = byJunction.get(e.junction_id) ?? [];
    list.push(e);
    byJunction.set(e.junction_id, list);
  }

  try {
    const totals = { accepted: 0, duplicates: 0, out_of_order: 0, rejected: 0, rejections: [] as { event_id: string; reason: string }[] };
    for (const [jid, list] of byJunction) {
      const r = await registry.ingest(jid, list);
      totals.accepted += r.accepted;
      totals.duplicates += r.duplicates;
      totals.out_of_order += r.out_of_order;
      totals.rejected += r.rejected;
      totals.rejections.push(...r.rejections);
    }
    res.json(totals);
  } catch (err) {
    fail(res, 500, err instanceof Error ? err.message : "ingest failed");
  }
});


app.post("/api/controller/ack", async (req, res) => {
  const junctionId = req.body?.junction_id;
  const commandId = req.body?.command_id;
  const ack = req.body?.response ?? req.body?.ack; 
  if (typeof junctionId !== "string" || typeof commandId !== "string") {
    return fail(res, 400, "junction_id and command_id are required");
  }
  if (ack !== "ACK" && ack !== "NACK" && ack !== "OFFLINE" && ack !== "DELAYED") {
    return fail(res, 400, "response must be ACK|NACK|OFFLINE|DELAYED");
  }
  if (!registry.has(junctionId)) return fail(res, 404, "Unknown junction");
  try {
    res.json(await registry.acknowledge(junctionId, commandId, ack));
  } catch (err) {
    fail(res, 500, err instanceof Error ? err.message : "ack failed");
  }
});


app.use((_req, res) => fail(res, 404, "Not found"));


async function restoreFromDb(): Promise<boolean> {
  const p = db();
  if (!p) return false;
  try {
    const junctions = await p.junction.findMany({ orderBy: { createdAt: "asc" } });
    if (junctions.length === 0) return false;

    registry.silent = true; 
    for (const j of junctions) {
      registry.adopt(j.id, j.name);
      
      const auditRows = await p.auditLog.findMany({
        where: { junctionId: j.id },
        orderBy: { createdAt: "desc" },
        take: 500,
      });
      registry.seedHistory(
        j.id,
        auditRows
  .map((r: (typeof auditRows)[number]) => ({
            id: r.id,
            junction_id: r.junctionId,
            event_type: r.eventType,
            direction: r.direction as never,
            mode: r.mode as never,
            description: r.description,
            metadata: (r.metadata as Record<string, unknown> | null) ?? null,
            created_at: r.createdAt.getTime(),
          }))
          .reverse(),
      );
     
      const events = await p.telemetryEvent.findMany({
        where: { junctionId: j.id },
        orderBy: [{ occurredAt: "asc" }, { createdAt: "asc" }],
      });
      for (const e of events) {
        await registry.ingest(j.id, [
          {
            event_id: e.id,
            junction_id: e.junctionId,
            vehicle_id: e.vehicleId,
            vehicle_type: e.vehicleType as never,
            direction: e.direction as never,
            event_type: e.eventType as never,
            sequence_no: e.sequenceNo,
            timestamp: e.occurredAt.toISOString(),
          },
        ]);
      }
    }
    registry.silent = false;
    console.log(`[db] crash recovery: restored ${junctions.length} junction(s) from PostgreSQL`);
    return true;
  } catch (err) {
    registry.silent = false;
    console.warn("[db] restore failed:", err instanceof Error ? err.message : err);
    return false;
  }
}

async function boot(): Promise<void> {
  const dbReady = await initDb();

  
  registry.hooks.onCreate = (id, name) => {
    void safePersist("junction", async (p) => {
      await p.junction.upsert({ where: { id }, create: { id, name, queues: {} }, update: { name } });
     
      const bay =
        /bay\s*b/i.test(name) ? "Bay B" : /bay\s*a/i.test(name) ? "Bay A" : name;
      await p.$executeRaw`
        INSERT INTO bay_interlocks (junction_id, bay_name, locked_by, locked_at)
        SELECT ${id}, ${bay}, NULL, NULL
        WHERE NOT EXISTS (
          SELECT 1 FROM bay_interlocks WHERE junction_id = ${id} AND bay_name = ${bay}
        )`;
    });
  };
  registry.hooks.onEvent = (e) => {
    void safePersist("event", (p) =>
      p.telemetryEvent.upsert({
        where: { id: e.event_id },
        create: {
          id: e.event_id,
          junctionId: e.junction_id,
          vehicleId: e.vehicle_id,
          vehicleType: e.vehicle_type,
          direction: e.direction,
          eventType: e.event_type,
          sequenceNo: e.sequence_no,
          occurredAt: new Date(e.timestamp),
        },
        update: {},
      }),
    );
  };
  registry.hooks.onAudit = (row: AuditEntry) => {
    void safePersist("audit", (p) =>
      p.auditLog.create({
        data: {
          id: row.id,
          junctionId: row.junction_id,
          eventType: row.event_type,
          direction: row.direction,
          mode: row.mode,
          description: row.description,
          metadata: (row.metadata as never) ?? undefined,
          createdAt: new Date(row.created_at),
        },
      }),
    );
  };

  
  const restored = dbReady ? await restoreFromDb() : false;
  if (!restored) {
    registry.create("Bay A Intersection");
    registry.create("Bay B Crossing");
  }

 
  const scheduler = setInterval(() => registry.tickAll(Date.now()), 100);

  
  if (TRAFFIC_SIM) startTrafficSim();

  app.listen(PORT, () => {
    console.log(`[api] Factory Traffic API listening on http://localhost:${PORT}`);
    console.log(`[api] persistence: ${dbReady ? "postgresql" : "in-memory (PostgreSQL not connected)"}`);
    console.log(`[api] traffic simulator: ${TRAFFIC_SIM ? "on" : "off"}`);
  });

  process.on("SIGINT", () => {
    clearInterval(scheduler);
    process.exit(0);
  });
}


function startTrafficSim(): void {
  const DIRECTIONS: Direction[] = ["NORTH", "SOUTH", "EAST", "WEST"];
  const TYPES: VehicleType[] = ["TRUCK", "TRUCK", "FORKLIFT", "EMPLOYEE_VEHICLE", "EMPLOYEE_VEHICLE", "FORKLIFT"];
  const BOOT = Date.now().toString(36); 
  let vehicleCounter = 0;
  let eventCounter = 0;

  const evt = (partial: Partial<TelemetryEvent> & Pick<TelemetryEvent, "junction_id" | "event_type">): TelemetryEvent => ({
    event_id: `sim_evt_${BOOT}_${++eventCounter}`,
    vehicle_id: `sim_veh_${BOOT}_${++vehicleCounter}`,
    vehicle_type: "TRUCK",
    direction: "NORTH",
    sequence_no: 1,
    timestamp: new Date().toISOString(),
    ...partial,
  });

  // arrivals
  setInterval(() => {
    for (const s of registry.list()) {
      if (Math.random() > 0.75) continue;
      const direction = DIRECTIONS[Math.floor(Math.random() * 4)];
      const vehicle_type = Math.random() < 0.04 ? "EMERGENCY" : TYPES[Math.floor(Math.random() * TYPES.length)];
      void registry.ingest(s.id, [evt({ junction_id: s.id, event_type: "VEHICLE_ARRIVED", direction, vehicle_type })]);
    }
  }, 2_200);

 
  setInterval(() => {
    for (const s of registry.list()) {
      const snap = registry.snapshot(s.id);
      if (!snap || snap.total_waiting === 0) continue;
      if (Math.random() > 0.85) continue;
      const dirs = (Object.keys(snap.queues) as Direction[]).filter((d) => snap.queues[d].length > 0);
      const dir = dirs[Math.floor(Math.random() * dirs.length)];
      const vehicle = snap.queues[dir][0];
      void registry.ingest(s.id, [
        evt({
          junction_id: s.id,
          event_type: "VEHICLE_CLEARED",
          vehicle_id: vehicle.vehicle_id,
          vehicle_type: vehicle.vehicle_type,
          direction: dir,
          sequence_no: 2, 
        }),
      ]);
    }
  }, 1_600);
}

void boot();
