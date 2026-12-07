
import type {
  AuditEntry,
  CommandRequest,
  CommandResponse,
  ConnectionMode,
  ControllerAckResponse,
  HistoryQuery,
  IngestResult,
  JunctionSnapshot,
  JunctionSummary,
  TelemetryEvent,
} from "@/lib/types";
import { demoAdapter } from "@/lib/demoAdapter";

const BASE = process.env.NEXT_PUBLIC_API_BASE_URL ?? "http://localhost:4000";
const TIMEOUT_MS = 2500;

let mode: ConnectionMode = "unknown";

export function getMode(): ConnectionMode {
  return mode;
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(`${BASE}${path}`, {
      method,
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      signal: ctrl.signal,
      cache: "no-store",
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      let message = `${res.status} ${res.statusText}`;
      try {
        const parsed = JSON.parse(text) as { error?: string; message?: string };
        message = parsed.error ?? parsed.message ?? message;
      } catch {
        
      }
      const err = new Error(message) as Error & { status?: number };
      err.status = res.status;
      throw err;
    }
    mode = "live";
    return (await res.json()) as T;
  } catch (err) {
    if (err instanceof Error && "status" in err && typeof (err as { status?: number }).status === "number") {
      throw err; 
    }
    mode = "demo"; 
    throw new OfflineError(err instanceof Error ? err.message : "backend unreachable");
  } finally {
    clearTimeout(timer);
  }
}

export class OfflineError extends Error {
  readonly offline = true;
  constructor(message: string) {
    super(message || "Backend unreachable");
    this.name = "OfflineError";
  }
}

function isOffline(err: unknown): boolean {
  return err instanceof OfflineError;
}

async function withFallback<T>(live: () => Promise<T>, fallback: () => T | Promise<T>): Promise<T> {
  try {
    return await live();
  } catch (err) {
    if (isOffline(err)) return fallback();
    throw err;
  }
}

export const api = {
  listJunctions: () =>
    withFallback(
      () => request<JunctionSummary[]>("GET", "/api/junctions"),
      () => demoAdapter.listJunctions(),
    ),

  getJunction: (id: string) =>
    withFallback(
      () => request<JunctionSnapshot>("GET", `/api/junctions/${encodeURIComponent(id)}`),
      () => demoAdapter.getJunction(id),
    ),

  createJunction: (name: string) =>
    withFallback(
      () => request<JunctionSummary>("POST", "/api/junctions", { name }),
      () => demoAdapter.createJunction(name),
    ),

  deleteJunction: (id: string) =>
    withFallback(
      () => request<{ ok: boolean; deleted: string }>("DELETE", `/api/junctions/${encodeURIComponent(id)}`),
      () => demoAdapter.deleteJunction(id),
    ),

  ingestEvents: (events: TelemetryEvent[]) =>
    withFallback(
      () => request<IngestResult>("POST", "/api/telemetry/events", { events }),
      () => demoAdapter.ingestEvents(events),
    ),

  sendCommand: (junctionId: string, cmd: CommandRequest) =>
    withFallback(
      () => request<CommandResponse>("POST", `/api/junctions/${encodeURIComponent(junctionId)}/commands`, cmd),
      () => demoAdapter.sendCommand(junctionId, cmd),
    ),

  controllerAck: (junctionId: string, commandId: string, response: ControllerAckResponse) =>
    withFallback(
      () => request<{ ok: boolean; message: string }>("POST", "/api/controller/ack", {
        junction_id: junctionId,
        command_id: commandId,
        response,
      }),
      () => demoAdapter.controllerAck(junctionId, commandId, response),
    ),

  getHistory: (junctionId: string, query: HistoryQuery = {}) => {
    const params = new URLSearchParams();
    if (query.event_type) params.set("event_type", query.event_type);
    if (query.direction) params.set("direction", query.direction);
    if (query.mode) params.set("mode", query.mode);
    if (query.limit) params.set("limit", String(query.limit));
    const qs = params.toString();
    return withFallback(
      () => request<AuditEntry[]>("GET", `/api/junctions/${encodeURIComponent(junctionId)}/history${qs ? `?${qs}` : ""}`),
      () => demoAdapter.getHistory(junctionId, query),
    );
  },
};
