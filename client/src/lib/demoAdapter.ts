
import { JunctionEngine, type AuditRecord } from "@/engine/junction";
import type {
  AuditEntry,
  CommandRequest,
  CommandResponse,
  ControllerAckResponse,
  HistoryQuery,
  IngestResult,
  JunctionSnapshot,
  JunctionSummary,
  TelemetryEvent,
} from "@/lib/types";
import { TIMINGS } from "@/engine/junction";

interface DemoJunction {
  engine: JunctionEngine;
  audit: AuditEntry[];
}

let entryCounter = 0;
function auditEntry(junctionId: string, rec: AuditRecord, now: number): AuditEntry {
  entryCounter += 1;
  return {
    id: `aud_${entryCounter}_${now}`,
    junction_id: junctionId,
    event_type: rec.event_type,
    direction: rec.direction,
    mode: rec.mode,
    description: rec.description,
    metadata: rec.metadata,
    created_at: now,
  };
}

function makeEngine(id: string, name: string, now: number): DemoJunction {
  const engine = new JunctionEngine({ id, name, now });
  const junction: DemoJunction = { engine, audit: [] };
  return junction;
}

class DemoAdapter {
  private junctions = new Map<string, DemoJunction>();
  private history: AuditEntry[] = [];
  
  private delayedAcks = new Map<string, ReturnType<typeof setTimeout>>();
 
  private awaitingAck = new Set<string>();
  private tickHandle: ReturnType<typeof setInterval> | null = null;
  private idSeq = 0;

  constructor() {
    const now = Date.now();
    this.junctions.set("junction-a", makeEngine("junction-a", "Junction A — Main Gate", now));
    this.junctions.set("junction-b", makeEngine("junction-b", "Junction B — Bay Spur", now));
    this.startTicking();
  }

  
  private startTicking(): void {
    if (this.tickHandle !== null) return;
    this.tickHandle = setInterval(() => {
      const now = Date.now();
      for (const j of this.junctions.values()) {
        const records = j.engine.tick(now);
        this.appendAudit(j, records, now);
      }
    }, 500);
  }

  private appendAudit(j: DemoJunction, records: AuditRecord[], now: number): void {
    for (const rec of records) {
      this.history.push(auditEntry(j.engine.id, rec, now));
    }
    if (this.history.length > 5000) this.history.splice(0, this.history.length - 5000);
  }

  private getOrThrow(id: string): DemoJunction {
    const j = this.junctions.get(id);
    if (!j) throw new Error(`Junction ${id} not found`);
    return j;
  }

  

  listJunctions(): JunctionSummary[] {
    return [...this.junctions.values()].map((j) => {
      const snap = j.engine.snapshot();
      return {
        id: snap.id,
        name: snap.name,
        mode: snap.mode,
        total_waiting: snap.total_waiting,
        controller_status: snap.controller_status,
      };
    });
  }

  getJunction(id: string): JunctionSnapshot {
    return this.getOrThrow(id).engine.snapshot();
  }

  createJunction(name: string): JunctionSummary {
    if (!name || !name.trim()) throw new Error("Junction name is required");
    this.idSeq += 1;
    const id = `junction-${this.idSeq + 2}-${Date.now().toString(36)}`;
    const now = Date.now();
    const j = makeEngine(id, name.trim(), now);
    this.junctions.set(id, j);
    this.appendAudit(
      j,
      [{ event_type: "JUNCTION_CREATED", direction: null, mode: "AUTOMATIC", description: `Junction "${name.trim()}" created`, metadata: null }],
      now,
    );
    return { id, name: name.trim(), mode: "AUTOMATIC", total_waiting: 0, controller_status: "ONLINE" };
  }

  deleteJunction(id: string): { ok: boolean; deleted: string } {
    this.getOrThrow(id);
    this.junctions.delete(id);
    return { ok: true, deleted: id };
  }

  ingestEvents(events: unknown): IngestResult {
    if (!Array.isArray(events)) throw new Error("events must be an array");
    const total: IngestResult = { accepted: 0, duplicates: 0, out_of_order: 0, rejected: 0, rejections: [] };
    const now = Date.now();
    for (const raw of events) {
      const ev = raw as TelemetryEvent;
      const j = this.junctions.get(ev?.junction_id);
      if (!j) {
        total.rejected += 1;
        total.rejections.push({ event_id: String(ev?.event_id ?? "?"), reason: "unknown junction_id" });
        continue;
      }
      const { result, records } = j.engine.ingestEvent(raw, now);
      this.appendAudit(j, records, now);
      total.accepted += result.accepted;
      total.duplicates += result.duplicates;
      total.out_of_order += result.out_of_order;
      total.rejected += result.rejected;
      total.rejections.push(...result.rejections);
    }
    return total;
  }

  sendCommand(junctionId: string, cmd: CommandRequest): CommandResponse {
    const j = this.getOrThrow(junctionId);
    const now = Date.now();
    const { response, records } = j.engine.submitCommand(cmd, now);
    this.appendAudit(j, records, now);
    if (response.command && response.outcome === "ACCEPTED") this.scheduleControllerBehaviour(j, response.command.id, now);
    return response;
  }

  controllerAck(junctionId: string, commandId: string, response: ControllerAckResponse): { ok: boolean; message: string } {
    const j = this.getOrThrow(junctionId);
    const now = Date.now();
    const existing = this.delayedAcks.get(commandId);
    if (existing) {
      clearTimeout(existing);
      this.delayedAcks.delete(commandId);
    }
    this.awaitingAck.delete(commandId);
    const out = j.engine.acknowledge(commandId, response, now);
    this.appendAudit(j, out.records, now);
    return { ok: out.ok, message: out.message };
  }

  getHistory(junctionId: string, query: HistoryQuery = {}): AuditEntry[] {
    let rows = this.history.filter((h) => h.junction_id === junctionId);
    if (query.event_type) rows = rows.filter((h) => h.event_type === query.event_type);
    if (query.direction) rows = rows.filter((h) => h.direction === query.direction);
    if (query.mode) rows = rows.filter((h) => h.mode === query.mode);
    rows = rows.slice().sort((a, b) => b.created_at - a.created_at);
    if (query.limit && query.limit > 0) rows = rows.slice(0, query.limit);
    return rows;
  }

 
  private scheduleControllerBehaviour(j: DemoJunction, commandId: string, now: number): void {
    if (this.forcedResponse) {
      const forced = this.forcedResponse;
      this.forcedResponse = null;
      if (forced === "OFFLINE" || forced === "NACK") {
        const t = setTimeout(() => this.controllerAck(j.engine.id, commandId, forced), 400);
        this.delayedAcks.set(commandId, t);
        return;
      }
      
      const t = setTimeout(() => this.controllerAck(j.engine.id, commandId, "ACK"), TIMINGS.COMMAND_TIMEOUT_MS + 2500);
      this.delayedAcks.set(commandId, t);
      return;
    }
    const t = setTimeout(() => this.controllerAck(j.engine.id, commandId, "ACK"), 600);
    this.delayedAcks.set(commandId, t);
  }

  private forcedResponse: ControllerAckResponse | null = null;

  
  armControllerResponse(response: ControllerAckResponse | null): void {
    this.forcedResponse = response;
  }
}

const g = globalThis as typeof globalThis & { __demoAdapter?: DemoAdapter };
export const demoAdapter: DemoAdapter & { armControllerResponse(r: ControllerAckResponse | null): void } =
  (g.__demoAdapter ??= new DemoAdapter());
