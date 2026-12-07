
import type {
  Axis,
  CommandRequest,
  CommandResponse,
  ControllerAckResponse,
  ControllerCommand,
  ControllerStatus,
  Direction,
  IngestResult,
  JunctionMode,
  JunctionSnapshot,
  SignalColor,
  SignalPhase,
  TelemetryEvent,
  Vehicle,
} from "@/lib/types";
import {
  AXIS_DIRECTIONS,
  axisOfDirection,
  oppositeAxis,
  scoreAxis,
  selectNextAxis,
} from "@/engine/scheduling";

export const TIMINGS = {
  YELLOW_MS: 5_000,
  ALL_RED_MS: 2_000,
  MIN_GREEN_MS: 5_000,
  MAX_GREEN_MS: 30_000,
  COMMAND_TIMEOUT_MS: 5_000,
  MANUAL_EXPIRY_MS: 60_000,
  
  DIVERGED_DEGRADED_MS: 3_000,
  DIVERGED_FAIL_SAFE_MS: 8_000,
} as const;

type Stage = "GREEN" | "YELLOW" | "ALL_RED";

interface EngineState {
  mode: JunctionMode;
  stage: Stage;
  activeAxis: Axis | null;
  pendingAxis: Axis | null;
  desired: Record<Direction, SignalColor>;
  actual: Record<Direction, SignalColor>;
  queues: Record<Direction, Vehicle[]>;
 
  seqByVehicle: Record<string, number>;
 
  seenEvents: Set<string>;
  pendingCommand: ControllerCommand | null;
  controllerStatus: ControllerStatus;
  lastAckAt: number | null;
  divergedSince: number | null;
  manualExpiresAt: number | null;
  transitionDueAt: number | null; 
  greenStartedAt: number | null;
  version: number;
  updatedAt: number;
 
  emergencyAxis: Axis | null;
  emergencyVehicleId: string | null;
  
  manualDirection: Direction | null;
}

export interface AuditRecord {
  event_type: string;
  direction: Direction | null;
  mode: JunctionMode | null;
  description: string;
  metadata: Record<string, unknown> | null;
}

export interface EngineOptions {
  id: string;
  name: string;
  now: number;
}

const RED: SignalColor = "RED";
const GREEN: SignalColor = "GREEN";
const YELLOW: SignalColor = "YELLOW";

function blankSignals(): Record<Direction, SignalColor> {
  return { NORTH: RED, SOUTH: RED, EAST: RED, WEST: RED };
}

function axisSignals(axis: Axis, color: SignalColor): Record<Direction, SignalColor> {
  const next = blankSignals();
  for (const d of AXIS_DIRECTIONS[axis]) next[d] = color;
  return next;
}

function mergeSignals(base: Record<Direction, SignalColor>, patch: Record<Direction, SignalColor>): Record<Direction, SignalColor> {
  return { ...base, ...patch };
}

let commandCounter = 0;
function nextCommandId(junctionId: string): string {
  commandCounter += 1;
  return `cmd_${junctionId}_${commandCounter}_${Date.now().toString(36)}`;
}

export class JunctionEngine {
  readonly id: string;
  readonly name: string;
  private s: EngineState;
  private audit: AuditRecord[] = [];

  constructor(opts: EngineOptions) {
    this.id = opts.id;
    this.name = opts.name;
    this.s = {
      mode: "AUTOMATIC",
      stage: "GREEN",
      activeAxis: null,
      pendingAxis: null,
      desired: blankSignals(),
      actual: blankSignals(),
      queues: { NORTH: [], SOUTH: [], EAST: [], WEST: [] },
      seqByVehicle: {},
      seenEvents: new Set(),
      pendingCommand: null,
      controllerStatus: "ONLINE",
      lastAckAt: null,
      divergedSince: null,
      manualExpiresAt: null,
      transitionDueAt: null,
      greenStartedAt: null,
      version: 0,
      updatedAt: opts.now,
      emergencyAxis: null,
      emergencyVehicleId: null,
      manualDirection: null,
    };
    this.record("ENGINE_CREATED", null, "AUTOMATIC", `Junction ${this.name} initialised`, null, opts.now);
  }

 
  ingestEvent(raw: unknown, now: number): { result: IngestResult; records: AuditRecord[] } {
    const before = this.audit.length;
    const result = this.applyEvent(raw, now);
    const records = this.audit.splice(before);
    return { result, records };
  }

  
  submitCommand(req: CommandRequest, now: number): { response: CommandResponse; records: AuditRecord[] } {
    const before = this.audit.length;
    const response = this.applyCommand(req, now);
    const records = this.audit.splice(before);
    return { response, records };
  }

  
  acknowledge(commandId: string, ack: ControllerAckResponse, now: number): { ok: boolean; message: string; records: AuditRecord[] } {
    const before = this.audit.length;
    const out = this.applyAck(commandId, ack, now);
    const records = this.audit.splice(before);
    return { ...out, records };
  }

  
  setControllerStatus(status: ControllerStatus, now: number): AuditRecord[] {
    const before = this.audit.length;
    if (this.s.controllerStatus === status) return [];
    this.s.controllerStatus = status;
    if (status === "OFFLINE") {
      this.record("CONTROLLER_OFFLINE", null, this.s.mode, "Controller reported OFFLINE", null, now);
      this.enterDegraded("controller offline", now);
    } else if (status === "ONLINE") {
      this.record("CONTROLLER_ONLINE", null, this.s.mode, "Controller back ONLINE", null, now);
    }
    this.touch(now);
    return this.audit.splice(before);
  }

  
  tick(now: number): AuditRecord[] {
    const before = this.audit.length;
    this.advance(now);
    this.touch(now);
    return this.audit.splice(before);
  }

 

  snapshot(): JunctionSnapshot {
    const s = this.s;
    const queue_counts = {
      NORTH: s.queues.NORTH.length,
      SOUTH: s.queues.SOUTH.length,
      EAST: s.queues.EAST.length,
      WEST: s.queues.WEST.length,
    };
    const diverged = (Object.keys(s.desired) as Direction[]).some((d) => s.desired[d] !== s.actual[d]);
    return {
      id: this.id,
      name: this.name,
      mode: s.mode,
      stage: s.stage,
      active_axis: s.activeAxis,
      desired_signals: { ...s.desired },
      actual_signals: { ...s.actual },
      signals_diverged: diverged,
      queues: {
        NORTH: [...s.queues.NORTH],
        SOUTH: [...s.queues.SOUTH],
        EAST: [...s.queues.EAST],
        WEST: [...s.queues.WEST],
      },
      queue_counts,
      total_waiting: queue_counts.NORTH + queue_counts.SOUTH + queue_counts.EAST + queue_counts.WEST,
      controller_status: s.controllerStatus,
      pending_command: s.pendingCommand ? { ...s.pendingCommand } : null,
      last_ack_at: s.lastAckAt,
      manual_expires_at: s.manualExpiresAt,
      transition_due_at: s.transitionDueAt,
      version: s.version,
      updated_at: s.updatedAt,
    };
  }

  

  private touch(now: number): void {
    this.s.version += 1;
    this.s.updatedAt = now;
  }

  private record(
    event_type: string,
    direction: Direction | null,
    mode: JunctionMode,
    description: string,
    metadata: Record<string, unknown> | null,
    now: number,
  ): void {
    void now;
    this.audit.push({ event_type, direction, mode, description, metadata });
  }

  private validateEvent(raw: unknown): { event: TelemetryEvent } | { error: string } {
    if (typeof raw !== "object" || raw === null) return { error: "payload must be an object" };
    const e = raw as Partial<TelemetryEvent>;
    if (typeof e.event_id !== "string" || e.event_id.length === 0) return { error: "event_id is required" };
    if (typeof e.vehicle_id !== "string" || e.vehicle_id.length === 0) return { error: "vehicle_id is required" };
    if (e.vehicle_type !== "EMERGENCY" && e.vehicle_type !== "TRUCK" && e.vehicle_type !== "FORKLIFT" && e.vehicle_type !== "EMPLOYEE_VEHICLE")
      return { error: "vehicle_type must be EMERGENCY|TRUCK|FORKLIFT|EMPLOYEE_VEHICLE" };
    if (e.direction !== "NORTH" && e.direction !== "SOUTH" && e.direction !== "EAST" && e.direction !== "WEST")
      return { error: "direction must be NORTH|SOUTH|EAST|WEST" };
    if (e.event_type !== "VEHICLE_ARRIVED" && e.event_type !== "VEHICLE_CLEARED") return { error: "event_type must be VEHICLE_ARRIVED|VEHICLE_CLEARED" };
    if (typeof e.sequence_no !== "number" || !Number.isInteger(e.sequence_no) || e.sequence_no < 0)
      return { error: "sequence_no must be a non-negative integer" };
    if (typeof e.timestamp !== "string" || Number.isNaN(Date.parse(e.timestamp))) return { error: "timestamp must be ISO-8601" };
    return { event: e as TelemetryEvent };
  }

  private applyEvent(raw: unknown, now: number): IngestResult {
    const empty: IngestResult = { accepted: 0, duplicates: 0, out_of_order: 0, rejected: 0, rejections: [] };
    const v = this.validateEvent(raw);
    if ("error" in v) {
      this.record("EVENT_REJECTED", null, this.s.mode, `Malformed telemetry: ${v.error}`, { error: v.error }, now);
      return { ...empty, rejected: 1, rejections: [{ event_id: String((raw as { event_id?: string })?.event_id ?? "?"), reason: v.error }] };
    }
    const e = v.event;

    
    if (this.s.seenEvents.has(e.event_id)) {
      this.record("EVENT_DUPLICATE", e.direction, this.s.mode, `Duplicate event ${e.event_id} ignored`, { event_id: e.event_id }, now);
      return { ...empty, duplicates: 1 };
    }
    this.s.seenEvents.add(e.event_id);

   
    const lastSeq = this.s.seqByVehicle[e.vehicle_id];
    if (lastSeq !== undefined && e.sequence_no <= lastSeq) {
      this.s.seqByVehicle[e.vehicle_id] = Math.max(lastSeq, e.sequence_no);
      this.record("EVENT_OUT_OF_ORDER", e.direction, this.s.mode, `Stale sequence ${e.sequence_no} ≤ ${lastSeq} for ${e.vehicle_id} ignored`, { event_id: e.event_id }, now);
      return { ...empty, out_of_order: 1 };
    }
    this.s.seqByVehicle[e.vehicle_id] = e.sequence_no;

    if (e.event_type === "VEHICLE_ARRIVED") {
      const vehicle: Vehicle = { vehicle_id: e.vehicle_id, vehicle_type: e.vehicle_type, direction: e.direction, arrived_at: now };
      this.s.queues[e.direction].push(vehicle);
      this.record("VEHICLE_ARRIVED", e.direction, this.s.mode, `${e.vehicle_type} ${e.vehicle_id} arrived ${e.direction}`, { event_id: e.event_id }, now);
     
      if (this.s.activeAxis === null && this.s.stage === "GREEN") {
        const target = selectNextAxis(this.s.queues, null, now);
        if (target) {
          this.grantGreen(now, target);
          
          this.s.actual = { ...this.s.desired };
        }
      }
      if (e.vehicle_type === "EMERGENCY") this.preempt(e.direction, e.vehicle_id, now);
      this.touch(now);
      return { ...empty, accepted: 1 };
    }

    
    const queue = this.s.queues[e.direction];
    const idx = queue.findIndex((x) => x.vehicle_id === e.vehicle_id);
    if (idx === -1) {
      this.record("QUEUE_CLAMPED", e.direction, this.s.mode, `Clear for ${e.vehicle_id} but queue already empty — clamped at 0`, { event_id: e.event_id }, now);
      this.touch(now);
      return { ...empty, accepted: 1 };
    }
    queue.splice(idx, 1);
    this.record("VEHICLE_CLEARED", e.direction, this.s.mode, `${e.vehicle_id} cleared ${e.direction} (queue=${queue.length})`, { event_id: e.event_id }, now);
    if (this.s.emergencyVehicleId === e.vehicle_id) {
      this.s.emergencyAxis = null;
      this.s.emergencyVehicleId = null;
      this.record("EMERGENCY_CLEARED", e.direction, this.s.mode, "Emergency vehicle cleared — resuming normal arbitration", null, now);
      if (this.s.mode === "EMERGENCY") this.s.mode = "AUTOMATIC";
    }
    this.touch(now);
    return { ...empty, accepted: 1 };
  }

  
  private preempt(direction: Direction, vehicleId: string, now: number): void {
    const axis = axisOfDirection(direction);
    this.s.emergencyAxis = axis;
    this.s.emergencyVehicleId = vehicleId;
    this.s.mode = "EMERGENCY";
    this.s.manualExpiresAt = null;
    this.record("EMERGENCY_PREEMPT", direction, "EMERGENCY", `Emergency ${vehicleId} — safe transition to ${axis}`, { axis }, now);
    if (this.s.activeAxis === axis && this.s.stage === "GREEN") return; // already green for them
    this.beginClearance(axis, now, "EMERGENCY");
  }

  private applyCommand(req: CommandRequest, now: number): CommandResponse {
    if (!req || (req.command_type !== "MANUAL_GREEN_REQUEST" && req.command_type !== "RETURN_TO_AUTOMATIC")) {
      this.record("COMMAND_REJECTED", null, this.s.mode, "Unknown command_type", { req }, now);
      return { outcome: "REJECTED", message: "command_type must be MANUAL_GREEN_REQUEST or RETURN_TO_AUTOMATIC", command: null };
    }

    if (req.command_type === "RETURN_TO_AUTOMATIC") {
      if (this.s.mode === "AUTOMATIC") {
        
        return { outcome: "ACCEPTED", message: "Already in AUTOMATIC", command: null };
      }
      if (this.s.mode === "EMERGENCY") {
        this.record("COMMAND_CONFLICT", null, this.s.mode, "RETURN_TO_AUTOMATIC refused during EMERGENCY", null, now);
        return { outcome: "CONFLICT", message: "Emergency vehicle has right of way — wait until it clears", command: null };
      }
      this.s.mode = "AUTOMATIC";
      this.s.manualExpiresAt = null;
      this.s.manualDirection = null;
      this.record("MODE_CHANGE", null, "AUTOMATIC", "Operator returned junction to AUTOMATIC", null, now);
      this.touch(now);
      return { outcome: "ACCEPTED", message: "Junction back in AUTOMATIC", command: null };
    }

    
    if (req.direction !== "NORTH" && req.direction !== "SOUTH" && req.direction !== "EAST" && req.direction !== "WEST") {
      this.record("COMMAND_REJECTED", null, this.s.mode, "MANUAL_GREEN_REQUEST missing/invalid direction", { req }, now);
      return { outcome: "REJECTED", message: "direction must be NORTH|SOUTH|EAST|WEST", command: null };
    }
    if (this.s.mode === "EMERGENCY") {
      this.record("COMMAND_CONFLICT", req.direction, this.s.mode, "Manual request refused during EMERGENCY", null, now);
      return { outcome: "CONFLICT", message: "Emergency vehicle has right of way — manual request refused", command: null };
    }
    const requestedAxis = axisOfDirection(req.direction);
    if (this.s.mode === "MANUAL" && this.s.activeAxis === requestedAxis && this.s.stage === "GREEN") {
      
      return { outcome: "ACCEPTED", message: "Manual green already active on that axis", command: this.s.pendingCommand };
    }
    if (this.s.mode === "MANUAL" && this.s.activeAxis !== requestedAxis && this.s.pendingCommand?.type === "MANUAL_GREEN_REQUEST") {
      
      this.record("COMMAND_CONFLICT", req.direction, this.s.mode, `Manual ${this.s.activeAxis} switch in flight — conflicting request refused`, null, now);
      return { outcome: "CONFLICT", message: "Another manual switch is in progress — wait for it to complete", command: this.s.pendingCommand };
    }

    this.s.mode = "MANUAL";
    this.s.manualExpiresAt = now + TIMINGS.MANUAL_EXPIRY_MS;
    this.s.manualDirection = req.direction;
    this.record("MODE_CHANGE", req.direction, "MANUAL", `Operator requested manual green ${req.direction}`, { expires_in_ms: TIMINGS.MANUAL_EXPIRY_MS }, now);
    this.beginClearance(requestedAxis, now, "MANUAL_GREEN_REQUEST");
    this.touch(now);
    return { outcome: "ACCEPTED", message: `Manual green ${req.direction} accepted — clearance sequence started`, command: this.s.pendingCommand };
  }

  private applyAck(commandId: string, ack: ControllerAckResponse, now: number): { ok: boolean; message: string } {
    const cmd = this.s.pendingCommand;
    if (!cmd || cmd.id !== commandId) {
      this.record("ACK_UNKNOWN", null, this.s.mode, `Ack for unknown/expired command ${commandId}`, { commandId, ack }, now);
      return { ok: false, message: "No such pending command (expired or already settled)" };
    }

    if (ack === "OFFLINE") {
      cmd.status = "REJECTED";
      this.s.pendingCommand = null;
      this.record("CONTROLLER_OFFLINE", null, this.s.mode, "Controller responded OFFLINE", { commandId }, now);
      this.enterDegraded("controller OFFLINE", now);
      this.touch(now);
      return { ok: true, message: "Controller offline — junction DEGRADED" };
    }

    if (ack === "NACK") {
      cmd.status = "REJECTED";
      this.s.pendingCommand = null;
      this.record("CONTROLLER_NACK", null, this.s.mode, `Controller NACKed ${cmd.type}`, { commandId }, now);
      this.enterDegraded("controller NACK", now);
      this.touch(now);
      return { ok: true, message: "Controller rejected the command — junction DEGRADED" };
    }

    
    cmd.status = "ACKNOWLEDGED";
    this.s.pendingCommand = null;
    this.s.lastAckAt = now;
    this.s.divergedSince = null;
    this.s.actual = { ...this.s.desired };
    if (this.s.controllerStatus === "DEGRADED") this.s.controllerStatus = "ONLINE";
    if (this.s.mode === "DEGRADED" || this.s.mode === "FAIL_SAFE") {
      this.s.mode = this.s.manualExpiresAt && this.s.manualExpiresAt > now ? "MANUAL" : this.s.emergencyAxis ? "EMERGENCY" : "AUTOMATIC";
    }
    this.record("CONTROLLER_ACK", null, this.s.mode, `Controller ACKed ${cmd.type} — actual = desired`, { commandId }, now);
    this.touch(now);
    return { ok: true, message: "ACK applied — actual signals now match desired" };
  }

  private enterDegraded(reason: string, now: number): void {
    if (this.s.mode !== "FAIL_SAFE" && this.s.mode !== "EMERGENCY") this.s.mode = "DEGRADED";
    this.s.controllerStatus = "DEGRADED";
    this.s.divergedSince = this.s.divergedSince ?? now;
    this.record("MODE_CHANGE", null, this.s.mode, `DEGRADED: ${reason}`, null, now);
  }

  private enterFailSafe(reason: string, now: number): void {
    if (this.s.mode === "FAIL_SAFE") return;
    this.s.mode = "FAIL_SAFE";
   
    this.s.desired = blankSignals();
    this.s.pendingCommand = null;
    this.s.transitionDueAt = null;
    this.s.activeAxis = null;
    this.record("MODE_CHANGE", null, "FAIL_SAFE", `FAIL_SAFE: ${reason}`, null, now);
  }

 
  private beginClearance(targetAxis: Axis, now: number, trigger: string): void {
    if (this.s.stage === "YELLOW" || this.s.stage === "ALL_RED") {
      
      this.s.pendingAxis = targetAxis;
      this.record("CLEARANCE_RETARGET", null, this.s.mode, `Clearance retargeted to ${targetAxis} (${trigger})`, null, now);
      return;
    }
   
    this.s.stage = "YELLOW";
    this.s.pendingAxis = targetAxis;
    this.s.desired = axisSignals(this.s.activeAxis ?? targetAxis, YELLOW);
    this.s.transitionDueAt = now + TIMINGS.YELLOW_MS;
    this.s.greenStartedAt = null;
    this.record("PHASE_TRANSITION", null, this.s.mode, `${trigger}: GREEN → YELLOW (${TIMINGS.YELLOW_MS} ms)`, { targetAxis }, now);
    this.issueCommand(targetAxis, now);
    this.touch(now);
  }

  private issueCommand(axis: Axis, now: number): void {
    const phase: SignalPhase = axis;
    const cmd: ControllerCommand = {
      id: nextCommandId(this.id),
      junction_id: this.id,
      type: this.s.mode === "MANUAL" ? "MANUAL_GREEN_REQUEST" : "PHASE_CHANGE",
      desired_phase: phase,
      issued_at: now,
      expires_at: now + TIMINGS.COMMAND_TIMEOUT_MS,
      status: "PENDING",
    };
   
    if (cmd.type === "MANUAL_GREEN_REQUEST") cmd.direction = this.s.manualDirection ?? AXIS_DIRECTIONS[axis][0];
    this.s.pendingCommand = cmd;
    this.record("COMMAND_ISSUED", cmd.direction ?? null, this.s.mode, `Command ${cmd.id} → controller (desired=${phase})`, { commandId: cmd.id }, now);
  }

 
  private advance(now: number): void {
    const s = this.s;

    
    if (s.mode === "MANUAL" && s.manualExpiresAt !== null && now >= s.manualExpiresAt) {
      s.mode = "AUTOMATIC";
      s.manualExpiresAt = null;
      s.manualDirection = null;
      if (s.pendingCommand?.type === "MANUAL_GREEN_REQUEST") {
        s.pendingCommand.status = "REJECTED";
        s.pendingCommand = null;
      }
      this.record("MANUAL_EXPIRED", null, "AUTOMATIC", "Manual override expired — back to AUTOMATIC", null, now);
    }

   
    if (s.pendingCommand && now >= s.pendingCommand.expires_at) {
      const cmd = s.pendingCommand;
      cmd.status = "TIMED_OUT";
      s.pendingCommand = null;
      this.record("COMMAND_TIMEOUT", cmd.direction ?? null, s.mode, `Command ${cmd.id} timed out with no ACK`, { commandId: cmd.id }, now);
      const diverged = (Object.keys(s.desired) as Direction[]).some((d) => s.desired[d] !== s.actual[d]);
      if (diverged) {
        
        s.divergedSince = now;
        this.enterDegraded("command timeout (desired ≠ actual)", now);
      }
      this.touch(now);
     
    }

    
    if (s.divergedSince !== null && s.pendingCommand === null) {
      const divergedFor = now - s.divergedSince;
      if (divergedFor >= TIMINGS.DIVERGED_FAIL_SAFE_MS) {
        this.enterFailSafe(`desired/actual diverged for ${divergedFor} ms`, now);
        return;
      }
      if (
        divergedFor >= TIMINGS.DIVERGED_DEGRADED_MS &&
        s.mode !== "DEGRADED" &&
        s.mode !== "FAIL_SAFE" &&
        s.mode !== "EMERGENCY"
      ) {
        this.enterDegraded("signals diverged beyond tolerance", now);
      }
    }

    
    if (s.transitionDueAt !== null && now >= s.transitionDueAt) {
      if (s.stage === "YELLOW") {
        s.stage = "ALL_RED";
        s.desired = blankSignals();
        s.transitionDueAt = now + TIMINGS.ALL_RED_MS;
        this.record("PHASE_TRANSITION", null, s.mode, `YELLOW → ALL_RED (${TIMINGS.ALL_RED_MS} ms)`, null, now);
        this.touch(now);
        return;
      }
      if (s.stage === "ALL_RED") {
        this.grantGreen(now);
        return;
      }
    }

    
    if (
      (s.mode === "AUTOMATIC" || s.mode === "DEGRADED") &&
      s.stage === "GREEN" &&
      s.activeAxis !== null &&
      s.transitionDueAt === null
    ) {
      const heldFor = s.greenStartedAt !== null ? now - s.greenStartedAt : 0;
      if (heldFor >= TIMINGS.MIN_GREEN_MS) {
        const other = oppositeAxis(s.activeAxis);
        const otherScore = scoreAxis(s.queues, other, now);
        const myScore = scoreAxis(s.queues, s.activeAxis, now);
        const otherDemand = this.axisHasDemand(other) || otherScore > 0;
        
        const shouldSwitch = heldFor >= TIMINGS.MAX_GREEN_MS ? otherDemand : otherDemand && otherScore >= myScore;
        if (shouldSwitch) this.beginClearance(other, now, "SCHEDULER");
      }
    }
  }

  private axisHasDemand(axis: Axis): boolean {
    return AXIS_DIRECTIONS[axis].some((d) => this.s.queues[d].length > 0);
  }

 
  private grantGreen(now: number, forceAxis?: Axis): void {
    const s = this.s;
    const target = s.pendingAxis ?? forceAxis ?? s.activeAxis ?? (selectNextAxis(s.queues, null, now) ?? undefined);
    s.pendingAxis = null;
    if (!target) {
     
      s.stage = "ALL_RED";
      s.activeAxis = null;
      s.transitionDueAt = now + TIMINGS.ALL_RED_MS;
      this.s.desired = blankSignals();
      this.touch(now);
      return;
    }
    s.stage = "GREEN";
    s.activeAxis = target;
    s.greenStartedAt = now;
    s.transitionDueAt = null; 
    s.desired = axisSignals(target, GREEN);
    
    this.issueCommand(target, now);
    this.record("PHASE_TRANSITION", null, s.mode, `ALL_RED → GREEN ${target}`, { target }, now);
    this.touch(now);
  }
}
