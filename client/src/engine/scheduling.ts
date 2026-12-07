
import type { Axis, Direction, Vehicle, VehicleType } from "@/lib/types";

export const WEIGHTS = {
  W_QUEUE: 2,
  W_PRI: 1,
  W_WAIT: 0.5,
  WAIT_CAP: 120,
  STARVE_AFTER_S: 30,
  STARVE_BASE: 50,
  STARVE_STEP: 25,
  STARVE_STEP_S: 15,
  STARVE_CAP: 200,
} as const;

export const VEHICLE_PRIORITY: Record<VehicleType, number> = {
  EMERGENCY: 100,
  TRUCK: 30,
  FORKLIFT: 10,
  EMPLOYEE_VEHICLE: 5,
};

export const AXIS_DIRECTIONS: Record<Axis, Direction[]> = {
  NORTH_SOUTH: ["NORTH", "SOUTH"],
  EAST_WEST: ["EAST", "WEST"],
};

export function oppositeAxis(axis: Axis): Axis {
  return axis === "NORTH_SOUTH" ? "EAST_WEST" : "NORTH_SOUTH";
}

export function axisOfDirection(direction: Direction): Axis {
  return direction === "NORTH" || direction === "SOUTH" ? "NORTH_SOUTH" : "EAST_WEST";
}

export function priorityPoints(vehicles: Vehicle[]): number {
  return vehicles.reduce((sum, v) => sum + VEHICLE_PRIORITY[v.vehicle_type], 0);
}

export function starvationBonus(maxWaitSeconds: number): number {
  if (maxWaitSeconds < WEIGHTS.STARVE_AFTER_S) return 0;
  const steps = Math.floor((maxWaitSeconds - WEIGHTS.STARVE_AFTER_S) / WEIGHTS.STARVE_STEP_S);
  return Math.min(WEIGHTS.STARVE_CAP, WEIGHTS.STARVE_BASE + WEIGHTS.STARVE_STEP * steps);
}


export function scoreAxis(queues: Record<Direction, Vehicle[]>, axis: Axis, now: number): number {
  const vehicles = AXIS_DIRECTIONS[axis].flatMap((d) => queues[d] ?? []);
  if (vehicles.length === 0) return 0;

  const queueCount = vehicles.length;
  const pri = priorityPoints(vehicles);
  const oldest = Math.min(...vehicles.map((v) => v.arrived_at));
  const waitSeconds = Math.min(WAITS_CAP(), (now - oldest) / 1000);

  return (
    WEIGHTS.W_QUEUE * queueCount +
    WEIGHTS.W_PRI * pri +
    WEIGHTS.W_WAIT * waitSeconds +
    starvationBonus(waitSeconds)
  );
}

function WAITS_CAP(): number {
  return WEIGHTS.WAIT_CAP;
}


export function selectNextAxis(
  queues: Record<Direction, Vehicle[]>,
  currentAxis: Axis | null,
  now: number,
): Axis | null {
  const ns = scoreAxis(queues, "NORTH_SOUTH", now);
  const ew = scoreAxis(queues, "EAST_WEST", now);
  if (ns === 0 && ew === 0) return null;
  if (currentAxis === "NORTH_SOUTH" && ew === 0) return "NORTH_SOUTH";
  if (currentAxis === "EAST_WEST" && ns === 0) return "EAST_WEST";
  if (ns > ew) return "NORTH_SOUTH";
  if (ew > ns) return "EAST_WEST";
 
  return currentAxis ?? "NORTH_SOUTH";
}
