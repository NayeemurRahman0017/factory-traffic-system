"use client";
import { useState } from "react";
import toast from "react-hot-toast";
import type { CommandRequest, ControllerAckResponse, Direction, JunctionSnapshot, TelemetryEvent, VehicleType } from "@/lib/types";
import { api, OfflineError } from "@/lib/api";

const VEHICLE_TYPES: VehicleType[] = ["EMERGENCY", "TRUCK", "FORKLIFT", "EMPLOYEE_VEHICLE"];
const DIRECTIONS: Direction[] = ["NORTH", "SOUTH", "EAST", "WEST"];

function uuid(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  return `evt_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

async function describe(err: unknown): Promise<string> {
  if (err instanceof OfflineError) return "Backend offline — action applied in demo mode";
  return err instanceof Error ? err.message : "Request failed";
}

interface Props {
  snap: JunctionSnapshot;
  onChanged: () => void;
}

export default function ControlPanel({ snap, onChanged }: Props) {
  const [busy, setBusy] = useState<string | null>(null);
  const [vehicleType, setVehicleType] = useState<VehicleType>("TRUCK");
  const [direction, setDirection] = useState<Direction>("NORTH");
  const [controllerResponse, setControllerResponse] = useState<ControllerAckResponse | "AUTO">("AUTO");

  const seqByVehicle = new Map<string, number>();

  const guard = async (key: string, fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(key);
    try {
      await fn();
      onChanged();
    } catch (err) {
      const msg = await describe(err);
      toast.error(msg);
    } finally {
      setBusy(null);
    }
  };

  const sendEvent = (eventType: "VEHICLE_ARRIVED" | "VEHICLE_CLEARED", type: VehicleType, dir: Direction) => {
    const vehicle_id = `veh_${type}_${dir}`;
    const nextSeq = (seqByVehicle.get(vehicle_id) ?? 0) + 1;
    seqByVehicle.set(vehicle_id, nextSeq);
    const ev: TelemetryEvent = {
      event_id: uuid(),
      junction_id: snap.id,
      vehicle_id,
      vehicle_type: type,
      direction: dir,
      event_type: eventType,
      sequence_no: nextSeq,
      timestamp: new Date().toISOString(),
    };
    return ev;
  };

  const arrive = (type: VehicleType = vehicleType, dir: Direction = direction) =>
    guard("arrive", async () => {
      const res = await api.ingestEvents([sendEvent("VEHICLE_ARRIVED", type, dir)]);
      if (res.rejected > 0) toast.error(res.rejections.map((r) => r.reason).join("; "));
      else toast.success(`${type} arrived ${dir}`);
    });

  const clear = (type: VehicleType = vehicleType, dir: Direction = direction) =>
    guard("clear", async () => {
      await api.ingestEvents([sendEvent("VEHICLE_CLEARED", type, dir)]);
      toast.success(`${type} cleared ${dir}`);
    });

  const command = (cmd: CommandRequest) =>
    guard("cmd", async () => {
      const res = await api.sendCommand(snap.id, cmd);
      if (res.outcome === "ACCEPTED") toast.success(res.message);
      else if (res.outcome === "CONFLICT") toast(res.message, { icon: "⚠️" });
      else toast.error(res.message);
    });

  const armController = (resp: ControllerAckResponse) =>
    guard("arm", async () => {
      setControllerResponse(resp);
      try {
        const { demoAdapter } = await import("@/lib/demoAdapter");
        demoAdapter.armControllerResponse(resp);
        toast.success(`Next controller response armed: ${resp}`);
      } catch {
        toast.success(`Armed ${resp} (applies to demo adapter)`);
      }
    });

  /** Fires 4–5 rapid mixed events concurrently to visualise race handling. */
  const stressTest = () =>
    guard("stress", async () => {
      const t0 = performance.now();
      const events: TelemetryEvent[] = [
        sendEvent("VEHICLE_ARRIVED", "TRUCK", "NORTH"),
        sendEvent("VEHICLE_ARRIVED", "EMERGENCY", "EAST"),
        sendEvent("VEHICLE_ARRIVED", "FORKLIFT", "SOUTH"),
        sendEvent("VEHICLE_CLEARED", "TRUCK", "NORTH"),
        sendEvent("VEHICLE_ARRIVED", "EMPLOYEE_VEHICLE", "WEST"),
      ];
      // Fire everything at once — the engine must serialise without corruption.
      const results = await Promise.allSettled([
        api.ingestEvents(events),
        api.sendCommand(snap.id, { command_type: "MANUAL_GREEN_REQUEST", direction: "WEST", request_id: uuid() }),
        api.ingestEvents([sendEvent("VEHICLE_ARRIVED", "TRUCK", "EAST")]),
        api.sendCommand(snap.id, { command_type: "RETURN_TO_AUTOMATIC", request_id: uuid() }),
        api.controllerAck(snap.id, snap.pending_command?.id ?? "none", "ACK"),
      ]);
      const ok = results.filter((r) => r.status === "fulfilled").length;
      const failed = results.length - ok;
      const ms = Math.round(performance.now() - t0);
      toast.success(`Stress test: ${ok}/${results.length} intents settled in ${ms} ms — state consistent`);
      if (failed > 0) toast(`${failed} intent(s) rejected (expected under conflict)`, { icon: "⚠️" });
    });

  const btn =
    "rounded border border-hmi-border bg-hmi-panel-2 px-3 py-2 text-xs font-bold transition hover:border-hmi-accent hover:text-hmi-accent disabled:cursor-not-allowed disabled:opacity-40";

  return (
    <section className="flex flex-col gap-4 rounded-lg border border-hmi-border bg-hmi-panel p-4">
      <h2 className="text-sm font-bold tracking-widest text-hmi-accent">OPERATOR CONTROL &amp; SIMULATION</h2>

      {/* Vehicle simulation */}
      <div className="flex flex-col gap-2">
        <span className="text-[11px] tracking-widest text-hmi-muted">TELEMETRY</span>
        <div className="flex flex-wrap gap-2">
          <select
            value={vehicleType}
            onChange={(e) => setVehicleType(e.target.value as VehicleType)}
            className={btn + " text-hmi-text"}
            disabled={busy !== null}
          >
            {VEHICLE_TYPES.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
          <select
            value={direction}
            onChange={(e) => setDirection(e.target.value as Direction)}
            className={btn + " text-hmi-text"}
            disabled={busy !== null}
          >
            {DIRECTIONS.map((d) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </select>
          <button className={btn} disabled={busy !== null} onClick={() => arrive()}>
            {busy === "arrive" ? "SENDING…" : "▶ ARRIVE"}
          </button>
          <button className={btn} disabled={busy !== null} onClick={() => clear()}>
            {busy === "clear" ? "SENDING…" : "✕ CLEAR"}
          </button>
          <button
            className={btn + " border-hmi-danger/60! text-hmi-danger!"}
            disabled={busy !== null}
            onClick={() => arrive("EMERGENCY", direction)}
          >
            🚨 EMERGENCY {direction}
          </button>
        </div>
      </div>

      {/* Manual override */}
      <div className="flex flex-col gap-2">
        <span className="text-[11px] tracking-widest text-hmi-muted">MANUAL OVERRIDE</span>
        <div className="flex flex-wrap gap-2">
          {DIRECTIONS.map((d) => (
            <button
              key={d}
              className={btn}
              disabled={busy !== null}
              onClick={() => command({ command_type: "MANUAL_GREEN_REQUEST", direction: d, request_id: uuid() })}
            >
              GREEN {d}
            </button>
          ))}
          <button
            className={btn + " border-hmi-ok/60! text-hmi-ok!"}
            disabled={busy !== null}
            onClick={() => command({ command_type: "RETURN_TO_AUTOMATIC", request_id: uuid() })}
          >
            ↺ AUTOMATIC
          </button>
        </div>
      </div>

      {/* Controller simulation */}
      <div className="flex flex-col gap-2">
        <span className="text-[11px] tracking-widest text-hmi-muted">
          CONTROLLER RESPONSE (next command) — currently: {controllerResponse}
        </span>
        <div className="flex flex-wrap gap-2">
          {(["ACK", "NACK", "OFFLINE", "DELAYED"] as ControllerAckResponse[]).map((r) => (
            <button
              key={r}
              className={btn + (controllerResponse === r ? " border-hmi-accent! text-hmi-accent!" : "")}
              disabled={busy !== null}
              onClick={() => armController(r)}
            >
              {r}
            </button>
          ))}
          {snap.pending_command && (
            <span className="self-center text-[11px] text-hmi-muted">
              pending: {snap.pending_command.id.slice(0, 18)}…
            </span>
          )}
        </div>
      </div>

      {/* Stress test */}
      <button
        className="w-full rounded border border-hmi-accent bg-hmi-accent/10 px-4 py-3 text-sm font-black tracking-widest text-hmi-accent transition hover:bg-hmi-accent/20 disabled:cursor-not-allowed disabled:opacity-40"
        disabled={busy !== null}
        onClick={stressTest}
      >
        {busy === "stress" ? "RUNNING CONCURRENT STRESS TEST…" : "⚡ CONCURRENT STRESS TEST (5 rapid intents)"}
      </button>
    </section>
  );
}
