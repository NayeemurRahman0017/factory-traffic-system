"use client";

import { useState } from "react";
import type { AuditEntry, Direction, HistoryQuery, JunctionMode } from "@/lib/types";

const EVENT_TYPES = [
  "",
  "VEHICLE_ARRIVED",
  "VEHICLE_CLEARED",
  "EVENT_DUPLICATE",
  "EVENT_OUT_OF_ORDER",
  "EVENT_REJECTED",
  "QUEUE_CLAMPED",
  "PHASE_TRANSITION",
  "COMMAND_ISSUED",
  "COMMAND_ACK",
  "CONTROLLER_NACK",
  "COMMAND_TIMEOUT",
  "EMERGENCY_PREEMPT",
  "MODE_CHANGE",
  "MANUAL_EXPIRED",
  "JUNCTION_CREATED",
];
const MODES: Array<JunctionMode | ""> = ["", "AUTOMATIC", "MANUAL", "EMERGENCY", "DEGRADED", "FAIL_SAFE"];
const DIRECTIONS: Array<Direction | ""> = ["", "NORTH", "SOUTH", "EAST", "WEST"];

const EVENT_COLOR: Record<string, string> = {
  VEHICLE_ARRIVED: "text-hmi-ok",
  VEHICLE_CLEARED: "text-hmi-info",
  EMERGENCY_PREEMPT: "text-hmi-danger",
  MODE_CHANGE: "text-hmi-accent",
  COMMAND_TIMEOUT: "text-hmi-danger",
  CONTROLLER_NACK: "text-hmi-danger",
  EVENT_DUPLICATE: "text-hmi-warn",
  EVENT_OUT_OF_ORDER: "text-hmi-warn",
  EVENT_REJECTED: "text-hmi-danger",
  QUEUE_CLAMPED: "text-hmi-warn",
};

interface Props {
  rows: AuditEntry[];
  loading: boolean;
  error: string | null;
  onFilter: (q: HistoryQuery) => void;
}

export default function AuditHistory({ rows, loading, error, onFilter }: Props) {
  const [eventType, setEventType] = useState("");
  const [mode, setMode] = useState("");
  const [direction, setDirection] = useState("");

  const apply = (next: Partial<HistoryQuery>) => {
    const q: HistoryQuery = {
      event_type: (next.event_type ?? eventType) || undefined,
      mode: (next.mode ?? mode) as JunctionMode | undefined,
      direction: (next.direction ?? direction) as Direction | undefined,
      limit: 200,
    };
    onFilter(q);
  };

  const select =
    "rounded border border-hmi-border bg-hmi-panel-2 px-2 py-1.5 text-xs text-hmi-text disabled:opacity-40";

  return (
    <section className="rounded-lg border border-hmi-border bg-hmi-panel p-4">
      <header className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-bold tracking-widest text-hmi-accent">AUDIT &amp; EVENT HISTORY</h2>
        <div className="flex flex-wrap items-center gap-2">
          <select
            className={select}
            value={eventType}
            disabled={loading}
            onChange={(e) => {
              setEventType(e.target.value);
              apply({ event_type: e.target.value || undefined });
            }}
          >
            {EVENT_TYPES.map((t) => (
              <option key={t} value={t}>
                {t || "ALL EVENTS"}
              </option>
            ))}
          </select>
          <select
            className={select}
            value={direction}
            disabled={loading}
            onChange={(e) => {
              setDirection(e.target.value);
              apply({ direction: (e.target.value || undefined) as Direction | undefined });
            }}
          >
            {DIRECTIONS.map((d) => (
              <option key={d} value={d}>
                {d || "ALL DIRECTIONS"}
              </option>
            ))}
          </select>
          <select
            className={select}
            value={mode}
            disabled={loading}
            onChange={(e) => {
              setMode(e.target.value);
              apply({ mode: (e.target.value || undefined) as JunctionMode | undefined });
            }}
          >
            {MODES.map((m) => (
              <option key={m} value={m}>
                {m || "ALL MODES"}
              </option>
            ))}
          </select>
        </div>
      </header>

      {error && (
        <div className="mb-2 rounded border border-hmi-danger/50 bg-hmi-danger/10 px-3 py-2 text-xs text-hmi-danger">
          History unavailable: {error}
        </div>
      )}

      <div className="max-h-95 overflow-y-auto">
        <table className="w-full text-left text-xs">
          <thead className="sticky top-0 bg-hmi-panel text-hmi-muted">
            <tr>
              <th className="py-2 pr-3 font-bold">TIME</th>
              <th className="py-2 pr-3 font-bold">EVENT</th>
              <th className="py-2 pr-3 font-bold">DIR</th>
              <th className="py-2 pr-3 font-bold">MODE</th>
              <th className="py-2 font-bold">DESCRIPTION</th>
            </tr>
          </thead>
          <tbody>
            {loading && rows.length === 0 && (
              <tr>
                <td colSpan={5} className="py-6 text-center text-hmi-muted hmi-pulse">
                  Loading history…
                </td>
              </tr>
            )}
            {!loading && rows.length === 0 && (
              <tr>
                <td colSpan={5} className="py-6 text-center text-hmi-muted">
                  No audit entries match the current filters.
                </td>
              </tr>
            )}
            {rows.map((r) => (
              <tr key={r.id} className="border-t border-hmi-border/60 hover:bg-hmi-panel-2">
                <td className="py-1.5 pr-3 whitespace-nowrap text-hmi-muted">{new Date(r.created_at).toLocaleTimeString()}</td>
                <td className={`py-1.5 pr-3 font-bold whitespace-nowrap ${EVENT_COLOR[r.event_type] ?? "text-hmi-text"}`}>
                  {r.event_type}
                </td>
                <td className="py-1.5 pr-3 text-hmi-muted">{r.direction ?? "—"}</td>
                <td className="py-1.5 pr-3 text-hmi-muted">{r.mode ?? "—"}</td>
                <td className="py-1.5 text-hmi-text">{r.description}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
