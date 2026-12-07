

export type Direction = "NORTH" | "SOUTH" | "EAST" | "WEST";
export type Axis = "NORTH_SOUTH" | "EAST_WEST";
export type SignalColor = "GREEN" | "YELLOW" | "RED";
export type SignalPhase = "NORTH_SOUTH" | "EAST_WEST" | "ALL_RED";


export type VehicleType = "EMERGENCY" | "TRUCK" | "FORKLIFT" | "EMPLOYEE_VEHICLE";
export type TelemetryEventType = "VEHICLE_ARRIVED" | "VEHICLE_CLEARED";
export type JunctionMode = "AUTOMATIC" | "MANUAL" | "EMERGENCY" | "DEGRADED" | "FAIL_SAFE";
export type ControllerStatus = "ONLINE" | "OFFLINE" | "DEGRADED";
export type CommandType = "MANUAL_GREEN_REQUEST" | "RETURN_TO_AUTOMATIC";
export type CommandOutcome = "ACCEPTED" | "REJECTED" | "CONFLICT";
export type ControllerAckResponse = "ACK" | "NACK" | "OFFLINE" | "DELAYED";

export interface TelemetryEvent {
  event_id: string;
  junction_id: string;
  vehicle_id: string;
  vehicle_type: VehicleType;
  direction: Direction;
  event_type: TelemetryEventType;
  sequence_no: number;
  timestamp: string; 
}

export interface Vehicle {
  vehicle_id: string;
  vehicle_type: VehicleType;
  direction: Direction;
  arrived_at: number; 
}

export interface ControllerCommand {
  id: string;
  junction_id: string;
  type: "PHASE_CHANGE" | "MANUAL_GREEN_REQUEST";
  direction?: Direction;
  desired_phase: SignalPhase;
  issued_at: number;
  expires_at: number;
  status: "PENDING" | "ACKNOWLEDGED" | "REJECTED" | "TIMED_OUT";
}

export interface JunctionSnapshot {
  id: string;
  name: string;
  mode: JunctionMode;
  stage: "GREEN" | "YELLOW" | "ALL_RED";
  active_axis: Axis | null;
  desired_signals: Record<Direction, SignalColor>;
  actual_signals: Record<Direction, SignalColor>;
  signals_diverged: boolean;
  queues: Record<Direction, Vehicle[]>;
  queue_counts: Record<Direction, number>;
  total_waiting: number;
  controller_status: ControllerStatus;
  pending_command: ControllerCommand | null;
  last_ack_at: number | null;
  manual_expires_at: number | null;
  transition_due_at: number | null;
  version: number;
  updated_at: number;
}

export interface JunctionSummary {
  id: string;
  name: string;
  mode: JunctionMode;
  total_waiting: number;
  controller_status: ControllerStatus;
}

export interface AuditEntry {
  id: string;
  junction_id: string;
  event_type: string;
  direction: Direction | null;
  mode: JunctionMode | null;
  description: string;
  metadata: Record<string, unknown> | null;
  created_at: number;
}

export interface IngestResult {
  accepted: number;
  duplicates: number;
  out_of_order: number;
  rejected: number;
  rejections: Array<{ event_id: string; reason: string }>;
}

export interface CommandRequest {
  command_type: CommandType;
  direction?: Direction;
  
  request_id?: string;
}

export interface CommandResponse {
  outcome: CommandOutcome;
  message: string;
  command: ControllerCommand | null;
}

export interface HistoryQuery {
  event_type?: string;
  direction?: Direction;
  mode?: JunctionMode;
  limit?: number;
}

export type ConnectionMode = "live" | "demo" | "unknown";
