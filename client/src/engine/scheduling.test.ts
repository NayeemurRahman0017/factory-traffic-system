
import { describe, expect, it } from "vitest";
import { scoreAxis, selectNextAxis, starvationBonus, VEHICLE_PRIORITY, WEIGHTS } from "@/engine/scheduling";
import type { Direction, Vehicle } from "@/lib/types";

const NOW = 1_700_000_000_000;

function v(type: Vehicle["vehicle_type"], arrivedAgoMs: number, id = "x"): Vehicle {
  return { vehicle_id: id, vehicle_type: type, direction: "NORTH", arrived_at: NOW - arrivedAgoMs };
}

function queues(ns: Vehicle[] = [], ew: Vehicle[] = []): Record<Direction, Vehicle[]> {
  return { NORTH: ns, SOUTH: [], EAST: ew, WEST: [] };
}

describe("VEHICLE_PRIORITY", () => {
  it("orders EMERGENCY > TRUCK > FORKLIFT > EMPLOYEE_VEHICLE", () => {
    expect(VEHICLE_PRIORITY.EMERGENCY).toBeGreaterThan(VEHICLE_PRIORITY.TRUCK);
    expect(VEHICLE_PRIORITY.TRUCK).toBeGreaterThan(VEHICLE_PRIORITY.FORKLIFT);
    expect(VEHICLE_PRIORITY.FORKLIFT).toBeGreaterThan(VEHICLE_PRIORITY.EMPLOYEE_VEHICLE);
  });
});

describe("scoreAxis", () => {
  it("returns 0 for an empty axis", () => {
    expect(scoreAxis(queues(), "NORTH_SOUTH", NOW)).toBe(0);
  });

  it("grows with queue size", () => {
    const one = scoreAxis(queues([v("FORKLIFT", 0)]), "NORTH_SOUTH", NOW);
    const three = scoreAxis(queues([v("FORKLIFT", 0), v("FORKLIFT", 0, "b"), v("FORKLIFT", 0, "c")]), "NORTH_SOUTH", NOW);
    expect(three).toBeGreaterThan(one);
  });

  it("weights an EMERGENCY vehicle above three trucks", () => {
    const emergency = scoreAxis(queues([v("EMERGENCY", 0)]), "NORTH_SOUTH", NOW);
    const trucks = scoreAxis(
      queues([v("TRUCK", 0), v("TRUCK", 0, "b"), v("TRUCK", 0, "c")]),
      "NORTH_SOUTH",
      NOW,
    );
    expect(emergency).toBeGreaterThan(trucks);
  });

  it("adds wait time", () => {
    const fresh = scoreAxis(queues([v("TRUCK", 0)]), "NORTH_SOUTH", NOW);
    const waiting = scoreAxis(queues([v("TRUCK", 10_000)]), "NORTH_SOUTH", NOW);
    expect(waiting - fresh).toBeCloseTo(WEIGHTS.W_WAIT * 10, 5);
  });

  it("caps wait contribution", () => {
    const base = WEIGHTS.W_QUEUE * 1 + WEIGHTS.W_PRI * VEHICLE_PRIORITY.TRUCK;
    const a = scoreAxis(queues([v("TRUCK", WEIGHTS.WAIT_CAP * 1000)]), "NORTH_SOUTH", NOW);
    const b = scoreAxis(queues([v("TRUCK", 600_000)]), "NORTH_SOUTH", NOW);
    expect(a - base).toBeCloseTo(WEIGHTS.W_WAIT * WEIGHTS.WAIT_CAP + starvationBonus(WEIGHTS.WAIT_CAP), 5);
    expect(b).toBe(a);
  });
});

describe("starvationBonus", () => {
  it("is 0 below 30 s", () => {
    expect(starvationBonus(0)).toBe(0);
    expect(starvationBonus(29)).toBe(0);
  });

  it("escalates after 30 s and caps at 200", () => {
    expect(starvationBonus(30)).toBe(50);
    expect(starvationBonus(45)).toBe(75);
    expect(starvationBonus(600)).toBe(WEIGHTS.STARVE_CAP);
  });

  it("eventually outweighs a single truck (anti-starvation guarantee)", () => {
    
    const starved = starvationBonus(90);
    const freshTruck = WEIGHTS.W_QUEUE * 1 + WEIGHTS.W_PRI * VEHICLE_PRIORITY.TRUCK + WEIGHTS.W_WAIT * 0;
    expect(starved).toBeGreaterThan(freshTruck);
  });
});

describe("selectNextAxis", () => {
  it("returns null when nothing is waiting", () => {
    expect(selectNextAxis(queues(), null, NOW)).toBeNull();
  });

  it("picks the axis with more demand", () => {
    expect(selectNextAxis(queues([v("FORKLIFT", 0)]), "EAST_WEST", NOW)).toBe("NORTH_SOUTH");
    expect(selectNextAxis(queues([], [v("FORKLIFT", 0)]), "NORTH_SOUTH", NOW)).toBe("EAST_WEST");
  });

  it("keeps the current axis on ties (no flapping)", () => {
    expect(selectNextAxis(queues([v("FORKLIFT", 0)], [v("FORKLIFT", 0, "e")]), "NORTH_SOUTH", NOW)).toBe("NORTH_SOUTH");
    expect(selectNextAxis(queues([v("FORKLIFT", 0)], [v("FORKLIFT", 0, "e")]), "EAST_WEST", NOW)).toBe("EAST_WEST");
  });

  it("stays on the current axis if the other side is empty", () => {
    expect(selectNextAxis(queues([v("TRUCK", 0)], []), "NORTH_SOUTH", NOW)).toBe("NORTH_SOUTH");
  });
});
