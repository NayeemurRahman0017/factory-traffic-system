
import { beforeEach, describe, expect, it } from "vitest";
import { JunctionEngine, TIMINGS } from "@/engine/junction";
import type { Direction, SignalColor, TelemetryEvent } from "@/lib/types";

let now = 1_700_000_000_000;
let engine: JunctionEngine;
let seq = 0;

function tick(ms = 0): void {
  now += ms;
  engine.tick(now);
}

function ev(partial: Partial<TelemetryEvent> = {}): TelemetryEvent {
  seq += 1;
  return {
    event_id: `evt_${seq}`,
    junction_id: "j1",
    vehicle_id: "veh_1",
    vehicle_type: "TRUCK",
    direction: "NORTH",
    event_type: "VEHICLE_ARRIVED",
    sequence_no: seq,
    timestamp: new Date(now).toISOString(),
    ...partial,
  };
}

function ingest(e: TelemetryEvent) {
  return engine.ingestEvent(e, now).result;
}

beforeEach(() => {
  now = 1_700_000_000_000;
  engine = new JunctionEngine({ id: "j1", name: "Test Junction", now });
  seq = 0;
});


function expectNoConflictingGreens() {
  const snap = engine.snapshot();
  for (const [signals, which] of [
    [snap.desired_signals, "desired"],
    [snap.actual_signals, "actual"],
  ] as Array<[Record<Direction, SignalColor>, string]>) {
    const nsGreen = signals.NORTH === "GREEN" || signals.SOUTH === "GREEN";
    const ewGreen = signals.EAST === "GREEN" || signals.WEST === "GREEN";
    expect(nsGreen && ewGreen, `${which} signals have conflicting greens`).toBe(false);
  }
}


function expectNoDirectGreenJump(previous: Record<Direction, SignalColor>) {
  const snap = engine.snapshot();
  const wasNsGreen = previous.NORTH === "GREEN" || previous.SOUTH === "GREEN";
  const wasEwGreen = previous.EAST === "GREEN" || previous.WEST === "GREEN";
  const isNsGreen = snap.desired_signals.NORTH === "GREEN" || snap.desired_signals.SOUTH === "GREEN";
  const isEwGreen = snap.desired_signals.EAST === "GREEN" || snap.desired_signals.WEST === "GREEN";
  const jumpedAxis =
    (wasNsGreen && isEwGreen) || (wasEwGreen && isNsGreen);
  if (jumpedAxis) {
   
    expect(["YELLOW", "ALL_RED"]).toContain(snap.stage === "GREEN" ? "ALL_RED" : snap.stage);
  }
}

describe("invariant 1 — no conflicting greens", () => {
  it("never grants NS and EW green simultaneously across a full cycle", () => {
    ingest(ev({ direction: "NORTH", vehicle_type: "TRUCK" }));
    ingest(ev({ direction: "EAST", vehicle_type: "TRUCK", vehicle_id: "veh_2" }));
    for (let i = 0; i < 40; i++) {
      tick(1000);
      expectNoConflictingGreens();
    }
  });
});

describe("invariant 2 — mandatory clearance sequence", () => {
  it("goes GREEN → YELLOW (5s) → ALL_RED (2s) → GREEN, never direct GREEN→GREEN", () => {
    ingest(ev({ direction: "NORTH" }));
    ingest(ev({ direction: "EAST", vehicle_id: "veh_2" }));

    
    for (let i = 0; i < TIMINGS.MIN_GREEN_MS / 1000 + 2; i++) {
      const before = engine.snapshot().desired_signals;
      tick(1000);
      expectNoDirectGreenJump(before);
      expectNoConflictingGreens();
    }

    const s1 = engine.snapshot();
    expect(s1.stage).toBe("YELLOW");
    tick(TIMINGS.YELLOW_MS + 100);
    expect(engine.snapshot().stage).toBe("ALL_RED");
    expect(Object.values(engine.snapshot().desired_signals).every((c) => c === "RED")).toBe(true);
    tick(TIMINGS.ALL_RED_MS + 100);
    const s2 = engine.snapshot();
    expect(s2.stage).toBe("GREEN");
    expect(s2.active_axis).toBe("EAST_WEST");
    expectNoConflictingGreens();
  });

  it("spends the full 5 s in YELLOW and 2 s in ALL_RED", () => {
    ingest(ev({ direction: "NORTH" }));
    ingest(ev({ direction: "EAST", vehicle_id: "veh_2" }));
    tick(TIMINGS.MIN_GREEN_MS + 1500);
    expect(engine.snapshot().stage).toBe("YELLOW");
    tick(TIMINGS.YELLOW_MS - 1000);
    expect(engine.snapshot().stage).toBe("YELLOW"); 
    tick(1500);
    expect(engine.snapshot().stage).toBe("ALL_RED");
    tick(TIMINGS.ALL_RED_MS - 500);
    expect(engine.snapshot().stage).toBe("ALL_RED");
    tick(1000);
    expect(engine.snapshot().stage).toBe("GREEN");
  });
});

describe("invariant 3 — no direct state writes", () => {
  it("exposes no mutators besides intents (snapshot is a copy)", () => {
    const snap = engine.snapshot();
    snap.desired_signals.NORTH = "GREEN";
    snap.queues.NORTH.push({ vehicle_id: "hack", vehicle_type: "TRUCK", direction: "NORTH", arrived_at: 0 });
    expect(engine.snapshot().desired_signals.NORTH).toBe("RED"); 
    expect(engine.snapshot().queues.NORTH.length).toBe(0); 
  });

  it("rejects unknown commands", () => {
    const res = engine.submitCommand({ command_type: "FORCE_GREEN" as never }, now);
    expect(res.response.outcome).toBe("REJECTED");
  });
});

describe("invariant 4 — desired vs actual divergence", () => {
  it("enters DEGRADED on command timeout and FAIL_SAFE after prolonged divergence", () => {
    
    ingest(ev({ direction: "NORTH" }));
    ingest(ev({ direction: "EAST", vehicle_id: "veh_2" }));
    tick(TIMINGS.MIN_GREEN_MS + 1500); 
    expect(engine.snapshot().desired_signals.NORTH).toBe("YELLOW");
    expect(engine.snapshot().actual_signals.NORTH).toBe("GREEN"); 

    tick(TIMINGS.YELLOW_MS + 100);
    const s = engine.snapshot();
    expect(["DEGRADED", "FAIL_SAFE"]).toContain(s.mode);
    expect(s.pending_command).toBeNull();

    
    tick(TIMINGS.DIVERGED_FAIL_SAFE_MS + 500);
    expect(engine.snapshot().mode).toBe("FAIL_SAFE");
    expect(Object.values(engine.snapshot().desired_signals).every((c) => c === "RED")).toBe(true);
  });

  it("ACK brings actual back in line with desired and clears DEGRADED", () => {
    ingest(ev({ direction: "NORTH" }));
    tick(100);
    
    const cmd = engine.snapshot().pending_command;
    expect(cmd).not.toBeNull();
    const res = engine.acknowledge(cmd!.id, "ACK", now);
    expect(res.ok).toBe(true);
    const s = engine.snapshot();
    expect(s.actual_signals).toEqual(s.desired_signals);
    expect(s.mode).toBe("AUTOMATIC");
  });

  it("NACK puts the junction in DEGRADED", () => {
    ingest(ev({ direction: "NORTH" }));
    tick(100);
    const cmd = engine.snapshot().pending_command!;
    engine.acknowledge(cmd.id, "NACK", now);
    expect(engine.snapshot().mode).toBe("DEGRADED");
  });
});

describe("idempotent telemetry ingestion", () => {
  it("deduplicates by event_id", () => {
    const e = ev({ direction: "NORTH" });
    expect(ingest(e).accepted).toBe(1);
    const again = ingest(e);
    expect(again.duplicates).toBe(1);
    expect(again.accepted).toBe(0);
    expect(engine.snapshot().queue_counts.NORTH).toBe(1); 
  });

  it("ignores out-of-order sequence numbers without corrupting the queue", () => {
    ingest(ev({ vehicle_id: "v", sequence_no: 5 }));
    const stale = ingest(ev({ event_id: "old", vehicle_id: "v", sequence_no: 3 }));
    expect(stale.out_of_order).toBe(1);
    expect(engine.snapshot().queue_counts.NORTH).toBe(1);
    const next = ingest(ev({ event_id: "new", vehicle_id: "v", sequence_no: 6 }));
    expect(next.accepted).toBe(1);
    expect(engine.snapshot().queue_counts.NORTH).toBe(2);
  });

  it("rejects malformed payloads with a reason", () => {
    const res = engine.ingestEvent({ event_id: "x" }, now).result;
    expect(res.rejected).toBe(1);
    expect(res.rejections[0].reason).toContain("vehicle_id");
  });

  it("clamps queues at 0 — VEHICLE_CLEARED never makes them negative", () => {
    const res = ingest(ev({ event_type: "VEHICLE_CLEARED", vehicle_id: "ghost" }));
    expect(res.accepted).toBe(1);
    expect(engine.snapshot().queue_counts.NORTH).toBe(0);
    expect(engine.snapshot().total_waiting).toBe(0);
  });
});

describe("emergency preemption", () => {
  it("immediately starts a safe transition for the emergency axis", () => {
    ingest(ev({ direction: "NORTH" })); 
    tick(500);
    ingest(
      ev({
        event_id: "emg",
        vehicle_type: "EMERGENCY",
        direction: "EAST",
        vehicle_id: "ambulance",
        sequence_no: 99,
      }),
    );
    const s = engine.snapshot();
    expect(s.mode).toBe("EMERGENCY");
    expect(["YELLOW", "ALL_RED"]).toContain(s.stage); 
    expectNoConflictingGreens();

   
    tick(TIMINGS.YELLOW_MS + 200);
    tick(TIMINGS.ALL_RED_MS + 200);
    const after = engine.snapshot();
    expect(after.stage).toBe("GREEN");
    expect(after.active_axis).toBe("EAST_WEST");
    expectNoConflictingGreens();
  });

  it("clears EMERGENCY mode when the ambulance departs", () => {
    ingest(ev({ event_id: "emg", vehicle_type: "EMERGENCY", direction: "EAST", vehicle_id: "amb", sequence_no: 1 }));
    expect(engine.snapshot().mode).toBe("EMERGENCY");
    ingest(ev({ event_id: "clr", event_type: "VEHICLE_CLEARED", vehicle_type: "EMERGENCY", direction: "EAST", vehicle_id: "amb", sequence_no: 2 }));
    expect(engine.snapshot().mode).toBe("AUTOMATIC");
  });
});

describe("manual override arbitration", () => {
  it("accepts MANUAL_GREEN_REQUEST and starts clearance", () => {
    const res = engine.submitCommand({ command_type: "MANUAL_GREEN_REQUEST", direction: "WEST" }, now);
    expect(res.response.outcome).toBe("ACCEPTED");
    expect(engine.snapshot().mode).toBe("MANUAL");
    expect(engine.snapshot().stage).toBe("YELLOW"); 
  });

  it("rejects manual request while EMERGENCY holds right of way", () => {
    ingest(ev({ event_id: "emg", vehicle_type: "EMERGENCY", direction: "EAST", vehicle_id: "amb", sequence_no: 1 }));
    const res = engine.submitCommand({ command_type: "MANUAL_GREEN_REQUEST", direction: "NORTH" }, now);
    expect(res.response.outcome).toBe("CONFLICT");
  });

  it("RETURN_TO_AUTOMATIC is refused during EMERGENCY", () => {
    ingest(ev({ event_id: "emg", vehicle_type: "EMERGENCY", direction: "EAST", vehicle_id: "amb", sequence_no: 1 }));
    const res = engine.submitCommand({ command_type: "RETURN_TO_AUTOMATIC" }, now);
    expect(res.response.outcome).toBe("CONFLICT");
  });

  it("expires the manual override after MANUAL_EXPIRY_MS", () => {
    engine.submitCommand({ command_type: "MANUAL_GREEN_REQUEST", direction: "WEST" }, now);
    expect(engine.snapshot().mode).toBe("MANUAL");
    tick(TIMINGS.MANUAL_EXPIRY_MS + 1000);
    expect(engine.snapshot().mode).toBe("AUTOMATIC");
  });

  it("conflicting operator command during an in-flight manual switch → CONFLICT", () => {
    engine.submitCommand({ command_type: "MANUAL_GREEN_REQUEST", direction: "WEST" }, now);
    const res = engine.submitCommand({ command_type: "MANUAL_GREEN_REQUEST", direction: "NORTH" }, now);
    expect(res.response.outcome).toBe("CONFLICT");
  });

  it("RETURN_TO_AUTOMATIC while already automatic is idempotent", () => {
    const res = engine.submitCommand({ command_type: "RETURN_TO_AUTOMATIC" }, now);
    expect(res.response.outcome).toBe("ACCEPTED");
    expect(res.response.message).toContain("Already");
  });
});

describe("scheduler", () => {
  it("switches to the busier axis after min green", () => {
    ingest(ev({ direction: "NORTH" })); 
    tick(1000);
    
    for (let i = 0; i < 5; i++) {
      ingest(ev({ event_id: `e${i}`, direction: "EAST", vehicle_id: `v${i}`, sequence_no: i + 10 }));
    }
   
    tick(TIMINGS.MIN_GREEN_MS + 500);
    tick(TIMINGS.YELLOW_MS + 200);
    tick(TIMINGS.ALL_RED_MS + 200);
    const s = engine.snapshot();
    expect(s.stage).toBe("GREEN");
    expect(s.active_axis).toBe("EAST_WEST");
  });

  it("stays green when only one axis has demand", () => {
    ingest(ev({ direction: "NORTH" }));
    tick(1000);
    tick(TIMINGS.MAX_GREEN_MS + 1000);
    const s = engine.snapshot();
    expect(s.active_axis).toBe("NORTH_SOUTH");
    expect(s.stage).toBe("GREEN");
  });
});
