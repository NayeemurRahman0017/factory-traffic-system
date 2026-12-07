"use client";

import type { JunctionSnapshot, Direction, SignalColor } from "@/lib/types";

const SIGNAL_CLASS: Record<SignalColor, string> = {
  GREEN: "bg-sig-green shadow-[0_0_12px_var(--color-sig-green)]",
  YELLOW: "bg-sig-yellow shadow-[0_0_12px_var(--color-sig-yellow)]",
  RED: "bg-sig-red shadow-[0_0_12px_var(--color-sig-red)]",
};

const MODE_BADGE: Record<string, string> = {
  AUTOMATIC: "bg-hmi-ok/15 text-hmi-ok border-hmi-ok/40",
  MANUAL: "bg-hmi-accent/15 text-hmi-accent border-hmi-accent/40",
  EMERGENCY: "bg-hmi-danger/15 text-hmi-danger border-hmi-danger/40 hmi-pulse",
  DEGRADED: "bg-hmi-warn/15 text-hmi-warn border-hmi-warn/40",
  FAIL_SAFE: "bg-hmi-danger/25 text-hmi-danger border-hmi-danger/60 hmi-pulse",
};

function SignalLamp({ color, diverged }: { color: SignalColor; diverged: boolean }) {
  return (
    <span
      className={`inline-block h-4 w-4 rounded-full border ${SIGNAL_CLASS[color]} ${
        diverged ? "ring-2 ring-hmi-accent" : ""
      }`}
      title={diverged ? "Desired ≠ actual" : undefined}
    />
  );
}

function SignalPair({ desired, actual }: { desired: SignalColor; actual: SignalColor }) {
  const diverged = desired !== actual;
  return (
    <div className="flex items-center gap-2 text-[11px]">
      <span className="flex items-center gap-1" title="desired">
        <SignalLamp color={desired} diverged={diverged} />
        <span className="text-hmi-muted">D</span>
      </span>
      <span className="text-hmi-muted">→</span>
      <span className="flex items-center gap-1" title="actual">
        <SignalLamp color={actual} diverged={diverged} />
        <span className="text-hmi-muted">A</span>
      </span>
      {diverged && <span className="text-hmi-accent font-bold">≠</span>}
    </div>
  );
}

function Approach({
  label,
  direction,
  snap,
  position,
}: {
  label: string;
  direction: Direction;
  snap: JunctionSnapshot;
  position: string;
}) {
  const count = snap.queue_counts[direction];
  return (
    <div
      className={`absolute ${position} flex flex-col items-center gap-1 rounded border border-hmi-border bg-hmi-panel px-3 py-2 min-w-32.5`}
    >
      <span className="text-[11px] font-bold tracking-widest text-hmi-accent">{label}</span>
      <SignalPair desired={snap.desired_signals[direction]} actual={snap.actual_signals[direction]} />
      <span
        className={`text-xs ${count > 0 ? "text-hmi-text font-bold" : "text-hmi-muted"}`}
        title={`${count} vehicle(s) waiting`}
      >
        {count} waiting
      </span>
      <div className="flex max-h-14 flex-wrap justify-center gap-1 overflow-hidden">
        {snap.queues[direction].slice(0, 8).map((v) => (
          <span
            key={v.vehicle_id}
            className={`rounded px-1 text-[10px] ${
              v.vehicle_type === "EMERGENCY"
                ? "bg-hmi-danger/30 text-hmi-danger"
                : v.vehicle_type === "TRUCK"
                  ? "bg-hmi-info/20 text-hmi-info"
                  : "bg-hmi-panel-2 text-hmi-muted"
            }`}
          >
            {v.vehicle_type.slice(0, 4)}
          </span>
        ))}
        {count > 8 && <span className="text-[10px] text-hmi-muted">+{count - 8}</span>}
      </div>
    </div>
  );
}

export default function IntersectionView({ snap }: { snap: JunctionSnapshot }) {
  const diverged = snap.signals_diverged;
  return (
    <section className="rounded-lg border border-hmi-border bg-hmi-panel p-4">
      <header className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-bold tracking-widest text-hmi-accent">{snap.name.toUpperCase()}</h2>
        <div className="flex items-center gap-2 text-xs">
          <span className={`rounded border px-2 py-0.5 font-bold ${MODE_BADGE[snap.mode]}`}>{snap.mode}</span>
          <span
            className={`rounded border px-2 py-0.5 ${
              snap.controller_status === "ONLINE"
                ? "border-hmi-ok/40 text-hmi-ok"
                : "border-hmi-warn/40 text-hmi-warn"
            }`}
          >
            PLC {snap.controller_status}
          </span>
          {diverged && (
            <span className="rounded border border-hmi-accent/50 bg-hmi-accent/10 px-2 py-0.5 font-bold text-hmi-accent hmi-pulse">
              DESIRED ≠ ACTUAL
            </span>
          )}
        </div>
      </header>

      <div className="relative mx-auto aspect-square w-full max-w-110">
        {/* roads */}
        <div className="absolute left-1/2 top-0 h-full w-20 -translate-x-1/2 bg-hmi-panel-2" />
        <div className="absolute left-0 top-1/2 h-20 w-full -translate-y-1/2 bg-hmi-panel-2" />
        {/* centre box */}
        <div className="absolute left-1/2 top-1/2 flex h-24 w-24 -translate-x-1/2 -translate-y-1/2 flex-col items-center justify-center rounded border border-hmi-accent/60 bg-hmi-bg">
          <span className="text-[10px] tracking-widest text-hmi-accent">INTERLOCK</span>
          <span className="text-lg font-black">{snap.stage}</span>
          <span className="text-[10px] text-hmi-muted">v{snap.version}</span>
        </div>

        <Approach label="NORTH ↓" direction="NORTH" snap={snap} position="left-1/2 top-0 -translate-x-1/2" />
        <Approach label="SOUTH ↑" direction="SOUTH" snap={snap} position="left-1/2 bottom-0 -translate-x-1/2" />
        <Approach label="EAST →" direction="EAST" snap={snap} position="right-0 top-1/2 -translate-y-1/2" />
        <Approach label="← WEST" direction="WEST" snap={snap} position="left-0 top-1/2 -translate-y-1/2" />
      </div>

      <footer className="mt-3 grid grid-cols-2 gap-2 text-xs text-hmi-muted sm:grid-cols-4">
        <div>
          Active green: <span className="text-hmi-text">{snap.active_axis ?? "—"}</span>
        </div>
        <div>
          Waiting total: <span className="text-hmi-text font-bold">{snap.total_waiting}</span>
        </div>
        <div>
          Transition due:{" "}
          <span className="text-hmi-text">
            {snap.transition_due_at ? `${Math.max(0, Math.round((snap.transition_due_at - Date.now()) / 1000))}s` : "—"}
          </span>
        </div>
        <div>
          Manual expires:{" "}
          <span className="text-hmi-text">
            {snap.manual_expires_at ? new Date(snap.manual_expires_at).toLocaleTimeString() : "—"}
          </span>
        </div>
      </footer>
    </section>
  );
}
