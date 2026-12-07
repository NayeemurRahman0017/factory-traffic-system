# REST API Contract (Frontend ↔ Backend)

Base URL: `NEXT_PUBLIC_API_BASE_URL` (default `/api`). All bodies JSON.
The frontend client (`client/src/lib/api.ts`) is written against exactly this
contract; the demo adapter (`client/src/lib/demoAdapter.ts`) implements the same
semantics in-browser.

## Conventions

- **ETag / versioning:** every junction snapshot carries `version` (monotonic
  integer). Clients send `If-Match: <version>` on commands; `409` on mismatch.
- **Idempotency:** `POST /commands` accepts `request_id` (client-generated);
  replays return the original response. Telemetry is idempotent by `event_id`.
- **Errors:** `{ "error": { "code": string, "message": string } }` with proper
  HTTP status (400 validation, 401 auth, 404 unknown, 409 conflict, 422 domain
  rejection, 503 controller offline).

## Endpoints

### `GET /api/junctions`
List junction summaries for the switcher.
```json
[{ "id": "j1", "name": "Bay A Intersection", "mode": "AUTOMATIC",
   "total_waiting": 7, "controller_status": "ONLINE" }]
```

### `POST /api/junctions`
Create a junction. Body: `{ "name": "Bay C Crossing" }` → `201` + summary.

### `DELETE /api/junctions/:id`
Delete a junction. The engine stops serving it immediately, then all of its rows
(AuditLog, TelemetryEvent, VehicleSequence, ControllerCommand, Junction) are
removed in one transaction. → `{ "ok": true, "deleted": "<id>" }`, or `404` if unknown.

### `GET /api/junctions/:id`
Full snapshot — the payload polled by the console every 1.2 s.
```json
{
  "id": "j1", "name": "Bay A Intersection",
  "mode": "AUTOMATIC", "stage": "GREEN", "active_axis": "NORTH_SOUTH",
  "desired_signals": { "NORTH": "GREEN", "SOUTH": "GREEN", "EAST": "RED", "WEST": "RED" },
  "actual_signals":  { "NORTH": "GREEN", "SOUTH": "GREEN", "EAST": "RED", "WEST": "RED" },
  "signals_diverged": false,
  "queues": { "NORTH": [{ "vehicle_id": "v1", "vehicle_type": "TRUCK", "direction": "NORTH", "arrived_at": 1700000000000 }],
              "SOUTH": [], "EAST": [], "WEST": [] },
  "queue_counts": { "NORTH": 1, "SOUTH": 0, "EAST": 0, "WEST": 0 },
  "total_waiting": 1,
  "controller_status": "ONLINE",
  "pending_command": { "id": "cmd_1", "junction_id": "j1", "type": "PHASE_CHANGE",
                       "desired_phase": "EAST_WEST", "issued_at": 1700000000000,
                       "expires_at": 1700000005000, "status": "PENDING" },
  "last_ack_at": null, "manual_expires_at": null, "transition_due_at": null,
  "version": 42, "updated_at": 1700000000500
}
```

### `POST /api/junctions/:id/commands`
Operator command. Body:
```json
{ "command_type": "MANUAL_GREEN_REQUEST", "direction": "WEST", "request_id": "uuid" }
{ "command_type": "RETURN_TO_AUTOMATIC",   "request_id": "uuid" }
```
Response `200`:
```json
{ "outcome": "ACCEPTED | REJECTED | CONFLICT",
  "message": "Manual green WEST accepted — clearance sequence started",
  "command": { "...ControllerCommand..." } }
```
`409` when `version` mismatch; `422` for invalid direction.

### `GET /api/junctions/:id/history`
Audit trail with filters: `?event_type=&direction=&mode=&limit=&before=`
```json
[{ "id": "a1", "junction_id": "j1", "event_type": "EMERGENCY_PREEMPT",
   "direction": "EAST", "mode": "EMERGENCY",
   "description": "Emergency amb-1 — safe transition to EAST_WEST",
   "metadata": { "axis": "EAST_WEST" }, "created_at": 1700000000000 }]
```

### `POST /api/telemetry/events`
Ingest one vehicle event (edge gateway → backend). Body:
```json
{ "event_id": "evt_1", "junction_id": "j1", "vehicle_id": "v1",
  "vehicle_type": "TRUCK", "direction": "NORTH",
  "event_type": "VEHICLE_ARRIVED | VEHICLE_CLEARED",
  "sequence_no": 3, "timestamp": "2026-12-07T10:00:00.000Z" }
```
Response `200`:
```json
{ "accepted": 1, "duplicates": 0, "out_of_order": 0, "rejected": 0, "rejections": [] }
```
`400` with `rejections[]` for malformed payloads. Duplicate `event_id` →
`duplicates: 1`; stale `sequence_no` → `out_of_order: 1`; `VEHICLE_CLEARED`
for an empty queue is clamped (`accepted: 1`, queue stays 0).

### `POST /api/controller/ack`
Controller feedback for a previously issued command.
Body: `{ "command_id": "cmd_1", "ack": "ACK | NACK | OFFLINE | DELAYED" }`
Response `200`: `{ "ok": true, "message": "ACK applied — actual signals now match desired" }`
Unknown/expired command → `404`-style `{ "ok": false, "message": "No such pending command" }`.
A `DELAYED`/late ACK is still applied (actual snaps to desired) and audited.

## Polling model

- `GET /api/junctions/:id` every **1.2 s** per selected junction
  (`usePolling`, serialised, paused when the tab is hidden).
- Command responses are applied immediately; the next poll reconciles.
- Network failure → the client retries on the next tick; if the API is
  unreachable entirely it switches to the demo adapter (UI shows a banner).
