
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


const AUTO_ACK_MS = 500;
const HISTORY_CAP = 10_000;


interface Entry {
  engine: JunctionEngine;
  history: AuditEntry[];
  
  requestIds: Map<string, CommandResponse>;
  
  chain: Promise<unknown>;
}

let counter = 0;
function uid(prefix: string): string {
  counter += 1;
  return `${prefix}_${Date.now().toString(36)}_${counter}`;
}

export interface RegistryHooks {
  onAudit?: (entry: AuditEntry) => void;
  onEvent?: (event: TelemetryEvent) => void;
  onCreate?: (id: string, name: string) => void;
}

export class JunctionRegistry {
  private entries = new Map<string, Entry>();
 
  silent = false;
  hooks: RegistryHooks = {};

 
  create(name: string, now = Date.now()): JunctionSummary {
    const id = uid("j");
    return this.adopt(id, name, now);
  }

 
  adopt(id: string, name: string, now = Date.now()): JunctionSummary {
    const engine = new JunctionEngine({ id, name, now });
    this.entries.set(id, { engine, history: [], requestIds: new Map(), chain: Promise.resolve() });
    this.hooks.onCreate?.(id, name); // parent row first — audit rows FK-reference it
    this.append(id, [
      { event_type: "JUNCTION_CREATED", direction: null, mode: "AUTOMATIC", description: `Junction "${name}" created`, metadata: null },
    ], now);
    return this.summary(id)!;
  }

  
  remove(id: string): boolean {
    return this.entries.delete(id);
  }

  
  list(): JunctionSummary[] {
    return [...this.entries.keys()].map((id) => this.summary(id)!);
  }

  has(id: string): boolean {
    return this.entries.has(id);
  }

  snapshot(id: string): JunctionSnapshot | undefined {
    return this.entries.get(id)?.engine.snapshot();
  }

  summary(id: string): JunctionSummary | undefined {
    const e = this.entries.get(id);
    if (!e) return undefined;
    const s = e.engine.snapshot();
    return { id: s.id, name: s.name, mode: s.mode, total_waiting: s.total_waiting, controller_status: s.controller_status };
  }

  history(id: string, query: HistoryQuery = {}): AuditEntry[] {
    const e = this.entries.get(id);
    if (!e) return [];
    let rows = e.history;
    if (query.event_type) rows = rows.filter((r) => r.event_type === query.event_type);
    if (query.direction) rows = rows.filter((r) => r.direction === query.direction);
    if (query.mode) rows = rows.filter((r) => r.mode === query.mode);
    const limit = query.limit ?? 200;
    return rows.slice(-limit).reverse(); // newest first
  }

  
  private run<T>(id: string, fn: () => T | Promise<T>): Promise<T> {
    const entry = this.entries.get(id);
    if (!entry) return Promise.reject(new Error(`unknown junction ${id}`));
    const next = entry.chain.then(fn, fn); // run even after a previous failure
    entry.chain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  ingest(id: string, events: TelemetryEvent[]): Promise<IngestResult> {
    return this.run(id, () => {
      const entry = this.entries.get(id)!;
      const total: IngestResult = { accepted: 0, duplicates: 0, out_of_order: 0, rejected: 0, rejections: [] };
      for (const raw of events) {
        const now = Date.now();
        const { result, records } = entry.engine.ingestEvent(raw, now);
        total.accepted += result.accepted;
        total.duplicates += result.duplicates;
        total.out_of_order += result.out_of_order;
        total.rejected += result.rejected;
        total.rejections.push(...result.rejections);
        this.append(id, records, now);
        if (result.accepted > 0 && !this.silent) this.hooks.onEvent?.(raw);
      }
      return total;
    });
  }

  sendCommand(id: string, req: CommandRequest, ifMatch?: number): Promise<CommandResponse> {
    return this.run(id, () => {
      const entry = this.entries.get(id)!;
      const now = Date.now();

      
      if (req.request_id) {
        const seen = entry.requestIds.get(req.request_id);
        if (seen) return seen;
      }
     
      if (ifMatch !== undefined && entry.engine.snapshot().version !== ifMatch) {
        const conflict: CommandResponse = {
          outcome: "CONFLICT",
          message: "Junction state changed since you last saw it — refresh and retry",
          command: null,
        };
        return conflict;
      }

      const { response, records } = entry.engine.submitCommand(req, now);
      this.append(id, records, now);
      if (req.request_id && entry.requestIds.size > 500) entry.requestIds.clear();
      if (req.request_id) entry.requestIds.set(req.request_id, response);
      return response;
    });
  }

  acknowledge(id: string, commandId: string, ack: ControllerAckResponse): Promise<{ ok: boolean; message: string }> {
    return this.run(id, () => {
      const now = Date.now();
      const { ok, message, records } = this.entries.get(id)!.engine.acknowledge(commandId, ack, now);
      this.append(id, records, now);
      return { ok, message };
    });
  }

  
  tickAll(now = Date.now()): void {
    for (const [id, entry] of this.entries) {
      void this.run(id, () => {
        const records = entry.engine.tick(now);
        this.append(id, records, now);
        const pending = entry.engine.snapshot().pending_command;
        if (pending && pending.status === "PENDING" && now - pending.issued_at >= AUTO_ACK_MS) {
          const acked = entry.engine.acknowledge(pending.id, "ACK", now);
          this.append(id, acked.records, now);
        }
      }).catch(() => undefined); // junction may have been deleted mid-tick
    }
  }

  
  seedHistory(junctionId: string, rows: AuditEntry[]): void {
    const entry = this.entries.get(junctionId);
    if (!entry) return;
    entry.history = rows; 
  }

  private append(junctionId: string, records: AuditRecord[], now: number): void {
    if (this.silent) return;
    const entry = this.entries.get(junctionId);
    if (!entry || records.length === 0) return;
    for (const r of records) {
      const row: AuditEntry = {
        id: uid("a"),
        junction_id: junctionId,
        event_type: r.event_type,
        direction: r.direction,
        mode: r.mode,
        description: r.description,
        metadata: r.metadata,
        created_at: now,
      };
      entry.history.push(row);
      this.hooks.onAudit?.(row);
    }
    if (entry.history.length > HISTORY_CAP) entry.history.splice(0, entry.history.length - HISTORY_CAP);
  }
}

export const registry = new JunctionRegistry();
