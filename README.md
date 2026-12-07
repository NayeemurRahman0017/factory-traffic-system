# Factory Floor Traffic & Bay Interlock System

Event-driven backend + operator console for a factory-floor intersection (Junction A / Bay A, with Bay B and more created dynamically). Forklifts, AGVs, trucks and emergency vehicles share narrow corridors; the system schedules signal phases safely, preempts for emergencies, accepts operator overrides, and tracks what the controller was *told* to do versus what it *confirmed* doing.

```
client/   Next.js 16 · React 19 · TypeScript · Tailwind 4 · Vitest  →  Operator Console + the domain engine
server/   Express 5 · Prisma 7 · PostgreSQL · Zod (installed)        →  REST transport, registry, persistence
docs/     API.md (REST contract) · project-queries.sql (PostgreSQL helper queries)
```

## Quick start

```bash
# 1. Backend (needs PostgreSQL; without it the API runs in-memory and says so at boot)
cd server
npm install
# create server/.env:   DATABASE_URL=postgresql://USER:PASS@localhost:5432/factory_traffic_system
#                       PORT=4000            (optional, default 4000)
#                       TRAFFIC_SIM=0        (optional, disables the background traffic simulator)
npx prisma generate && npx prisma db push     # no migrations folder is committed, so use db push
npm run dev                                   # http://localhost:4000

# 2. Console
cd ../client
npm install
cp .env.example .env.local                    # NEXT_PUBLIC_API_BASE_URL=http://localhost:4000
npm run dev                                   # http://localhost:3000
npm test                                      # 35 Vitest tests (engine + scheduling), no HTTP/browser needed
```

If the backend is unreachable, the console automatically falls back to an in-browser **demo adapter** (same engine, simulated backend) and shows a banner, so the UI is always demonstrable.

---

## 1. Architecture & Concurrency Strategy

### Layers

| Layer | Where | Responsibility |
|---|---|---|
| **Transport** | `server/src/index.ts` | Express REST API. Validates the shape of requests and maps them to registry calls. No scheduling or safety logic. MQTT is not implemented. |
| **Domain engine** | `client/src/engine/junction.ts`, `scheduling.ts` | Framework-agnostic TypeScript: state machine, scoring, safety invariants, telemetry validation/dedupe, arbitration. No HTTP, no DB, no timers, no clock. Time enters only through `tick(now)`, `ingestEvent(raw, now)`, `submitCommand(req, now)`, `acknowledge(id, ack, now)`. Fully unit-testable. |
| **Registry** | `server/src/registry.ts` | One `JunctionEngine` per junction, per-junction serialisation, command idempotency, in-memory audit history, persistence hooks. |
| **Persistence** | `server/src/db.ts`, `prisma/schema.prisma` | PostgreSQL via Prisma. Telemetry events and audit log are written through hooks. |
| **Controller adapter** | `registry.tickAll` + `POST /api/controller/ack` | Simulates the PLC. A pending command is auto-ACKed after 500 ms; the ack endpoint lets a controller (or test) answer ACK / NACK / OFFLINE / DELAYED explicitly. |
| **Console** | `client/src/components`, `lib/` | Live intersection, control/simulation panel, audit history, junction manager. Polling client with live→demo fallback. |

The engine is **shared by both sides**: the server imports it through a TypeScript path alias (`@/* → ../client/src/*`), and the client's demo adapter runs the same code. There is one implementation of the safety rules, not two.

No junction ID is hardcoded in the engine or UI: junctions are created at runtime (`POST /api/junctions`), listed, switched, and deleted. The server seeds "Bay A Intersection" and "Bay B Crossing" on first boot only.

### Race-condition prevention

1. **Per-junction mailbox (actor-style).** Every mutation (telemetry ingest, operator command, controller ack, scheduler tick) goes through `registry.run(id, fn)`, a promise chain per junction. Jobs for one junction run strictly one after another. The engine methods are synchronous, so a job can never be interleaved with another. Events arriving milliseconds apart are applied in arrival order against consistent state. Different junctions run independently.
2. **Optimistic concurrency.** Every snapshot carries a monotonically increasing `version`. A command may send `If-Match: <version>`. If the junction changed in the meantime it returns outcome `CONFLICT` (the operator saw stale state) and nothing is applied.
3. **Idempotent commands.** `request_id` on a command: a replay returns the stored original response (cache of the last ~500 request ids per junction), so a retried HTTP call can't issue a second manual switch.
4. **Idempotent telemetry.** Dedupe by `event_id` (set per engine) and guard by per-vehicle `sequence_no`: stale/out-of-order events are counted and ignored, never applied twice. The database upserts by `event_id` as well.
5. **Queues can't go negative.** Queues are arrays; a clear for a vehicle that isn't queued is recorded as `QUEUE_CLAMPED` and changes nothing.
6. **No blocking calls.** There is no `sleep()` anywhere. Timers are one 100 ms scheduler (`setInterval → registry.tickAll`) that enqueues `tick(now)` on each mailbox; stage durations are deadlines (`transitionDueAt`) compared against `now`.
7. **Client side.** Polling is serialised (no overlapping fetches) and pauses when the tab is hidden; the one-click **Concurrent Stress Test** fires telemetry + manual command + return-to-automatic + ack concurrently with `Promise.allSettled` so the serialisation can be observed.

---

## 2. Scheduling & State Machine

### Scoring formula (`scheduling.ts`, weights exported as `WEIGHTS`)

An *axis* is NORTH_SOUTH or EAST_WEST; its score covers both directions' queues:

```
score(axis) = 2 × queueCount
            + 1 × priorityPoints                  EMERGENCY 100 · TRUCK 30 · FORKLIFT 10 · EMPLOYEE_VEHICLE 5
            + 0.5 × waitSeconds                   wait of the OLDEST vehicle on the axis, capped at 120 s
            + starvationBonus(waitSeconds)        0 below 30 s; then min(200, 50 + 25 × ⌊(wait − 30) / 15⌋)
score(empty axis) = 0
```

The starvation term escalates so a permanently busy high-priority axis cannot starve the other one forever (after roughly 45 s of waiting the bonus alone outweighs a fresh truck on the other axis). Wait time is measured from the server's receive time, not the event's `timestamp`.

### Arbitration (automatic mode)

- A green phase is held at least `MIN_GREEN` = 5 s.
- After that the scheduler yields to the other axis when `otherScore ≥ myScore` (ties yield, which gives deterministic round-robin and no flapping).
- After `MAX_GREEN` = 30 s it yields whenever the other axis has any waiting vehicle.
- With nothing waiting, the current phase just stays green. Cold start with no current axis and equal scores picks NORTH_SOUTH.

### State machine

```
   GREEN(axis) ──▶ YELLOW (5 s) ──▶ ALL_RED (2 s) ──▶ GREEN(next axis)     direct GREEN→GREEN is not possible
```

Stages are `GREEN | YELLOW | ALL_RED`; **modes** are `AUTOMATIC | MANUAL | EMERGENCY | DEGRADED | FAIL_SAFE`. If a new target arrives while a clearance is already running, the target is changed (`CLEARANCE_RETARGET`) instead of starting a second one.

| Constant | Value | | Constant | Value |
|---|---|---|---|---|
| YELLOW | 5 s | | COMMAND_TIMEOUT | 5 s |
| ALL_RED | 2 s | | MANUAL_EXPIRY | 60 s |
| MIN_GREEN | 5 s | | DIVERGED → DEGRADED | 3 s |
| MAX_GREEN | 30 s | | DIVERGED → FAIL_SAFE | 8 s |

### The four invariants (all covered by `junction.test.ts`)

1. **No conflicting greens.** Signals are always built per axis (`axisSignals`), so NS and EW are never green together.
2. **Mandatory clearance.** GREEN → YELLOW (5 s) → ALL_RED (2 s) → GREEN, including for emergency preemption and manual requests.
3. **No direct state writes.** The only mutators are `ingestEvent`, `submitCommand`, `acknowledge`, `tick`. Clients send intents (`MANUAL_GREEN_REQUEST`, `RETURN_TO_AUTOMATIC`); `snapshot()` returns copies.
4. **Desired vs actual.** `desired_signals` changes when the engine decides; `actual_signals` changes **only** on a controller ACK. A command that isn't ACKed within 5 s becomes `TIMED_OUT`; divergence enters DEGRADED and, if it persists, FAIL_SAFE.

### Emergency preemption and operator arbitration

- **Emergency arrival** (`VEHICLE_ARRIVED` with type EMERGENCY): mode becomes EMERGENCY and a safe clearance toward the emergency axis starts immediately (no waiting for MIN_GREEN). If that axis is already green, it simply holds. When the emergency vehicle's `VEHICLE_CLEARED` arrives, mode returns to AUTOMATIC.
- **Manual request during EMERGENCY:** refused with `CONFLICT`. `RETURN_TO_AUTOMATIC` is also refused until the emergency clears.
- **Emergency arriving during MANUAL:** emergency wins; the manual override is **cancelled** (its expiry is cleared), not suspended. After the emergency clears the junction is AUTOMATIC.
- **Conflicting operator commands:** while a manual switch to one axis is in flight (command pending), a manual request for the other axis returns `CONFLICT`. A repeat request for the already-active manual axis is an idempotent `ACCEPTED`. `RETURN_TO_AUTOMATIC` while already automatic is a no-op `ACCEPTED`.
- **Manual expiry:** a manual override lasts 60 s, then the engine writes `MANUAL_EXPIRED` and returns to AUTOMATIC. While in MANUAL, the scheduler does not switch phases.

---

## 3. Crash Recovery Protocol

### What is persisted (PostgreSQL)

| Table | Content | Written |
|---|---|---|
| `Junction` | id, name | on create (upsert) |
| `TelemetryEvent` | every accepted event (`id` = `event_id`, vehicle, type, direction, `sequenceNo`, `occurredAt`) | after each accepted event |
| `AuditLog` | every audit record (type, direction, mode, description, metadata, time) | after each record |
| `bay_interlocks` | one row per junction/bay (lock columns exist, see §5) | on junction create |

Writes happen **after** the in-memory change, fire-and-forget (`safePersist`), so a database outage never blocks the control loop: it logs a warning and the API keeps running in memory.

### What happens on restart (implemented)

`restoreFromDb()` in `server/src/index.ts`:
1. Load all junctions and re-create their engines (`registry.adopt`).
2. Re-seed the in-memory audit history from the newest 500 `AuditLog` rows.
3. **Replay all persisted telemetry events** in `occurredAt` order through the normal ingest path (with persistence hooks muted so nothing is double-written). Because ingest is idempotent, replay is safe, and queues, vehicle sequence numbers, the seen-event set and any active emergency are re-derived.
4. Resume the scheduler.

The engine starts from the safe cold state: all signals RED, no active axis, controller ONLINE. The first replayed or new arrival grants a green directly because the signals begin all-red (`actual = desired` bootstrap), and every later transition goes through YELLOW → ALL_RED. If PostgreSQL is not reachable at boot, the server starts empty and in-memory.

### Mid-transition crash: handling

- **Implemented:** a crash during YELLOW/ALL_RED/GREEN restarts at the all-red cold state described above. This is the safe direction (the intersection is never restored to a green it can't confirm), but stage, mode and desired/actual signals are *not* restored, and the replay uses restart time as the arrival time, so wait times (and therefore starvation credit) start over.
- **Target protocol (not implemented yet):** persist `mode`, `stage`, `desiredPhase`, `actualPhase`, `transitionDueAt`, `manualExpiresAt`, `version` in the `Junction` row (columns already exist in the schema) on every transition; on boot treat `actual` as *unknown*, command ALL_RED, hold it for at least `ALL_RED_MS`, and only resume scheduling after a controller ACK; restore a persisted FAIL_SAFE as FAIL_SAFE; keep a persisted manual expiry so a restart can't extend an override.

### Related fault handling at runtime

- A command not ACKed within 5 s → `TIMED_OUT`; desired ≠ actual → DEGRADED; ≥ 8 s of divergence → FAIL_SAFE (all desired signals red, scheduler stops).
- NACK or OFFLINE → command rejected, junction DEGRADED. A late ACK for an expired command is reported as "No such pending command" and audited (`ACK_UNKNOWN`).
- The audit log records rejected, duplicate and out-of-order events, timeouts and mode changes.

---

## 4. Assumptions / Questions / Requirement Issues

**Assumptions**
1. `direction` (NORTH/SOUTH/EAST/WEST) is part of every telemetry event: the brief's field list omits it but queues are per direction.
2. `sequence_no` is per vehicle: the stale rule is "≤ last seen for that vehicle", and a clear for a vehicle that isn't queued is clamped at 0.
3. Vehicles leave a queue only by a `VEHICLE_CLEARED` event; there is no throughput model. The built-in traffic simulator (`TRAFFIC_SIM`) generates arrivals every ~2.2 s and clears every ~1.6 s so the console has live data.
4. One junction = one controller; the simulated controller auto-ACKs after 500 ms.
5. Queues' wait time is measured from server receive time.
6. Polling every 1.2 s is acceptable for the HMI (no SSE/WebSocket).
7. The "bay interlock" is modelled as junction/phase interlocking plus a `bay_interlocks` table; there is no separate bay-lock state machine yet.

**Ambiguities / trade-offs**
- **FAIL_SAFE drops signals directly to red.** `enterFailSafe` sets desired to all-red without passing through YELLOW from a green phase. That deliberately overrides invariant 2 in the one case where waiting 5 s for yellow is itself the risk; this is a judgement call that should be confirmed.
- **FAIL_SAFE exit is under-specified.** The documentation says a controller ACK restores trust, but a FAIL_SAFE junction has no pending command to acknowledge, so in the current code it is left by an operator `MANUAL_GREEN_REQUEST` or an emergency arrival. An explicit reset/recovery command should be added.
- **Emergency cancels manual** (rather than suspending it), to keep the state machine simple and the emergency path unconditional.
- **Controller fault injection works against the demo adapter only.** In live mode the server auto-ACKs after 500 ms, so ACK/NACK/OFFLINE/DELAYED can only be exercised by calling `POST /api/controller/ack` within that window; the console's "arm next response" control applies to demo mode.
- **Persistence is asynchronous and not transactional** with the in-memory change; if the process dies between the two, the last event may be lost.
- **Audit immutability is by convention**: the API has no update/delete for audit rows, but the table has no database-level protection and `DELETE /api/junctions/:id` removes a junction's audit rows.
- **Schema notes:** `TelemetryEvent` has `@@unique([vehicleId, sequenceNo])` (not scoped by junction); `VehicleSequence` and `ControllerCommand` models and the `Junction` state columns exist but aren't written yet.
- **API documentation drift:** `docs/API.md` still describes a single-event telemetry body, an `ack` field and `409` on version mismatch. The server actually accepts `{ "events": [...] }`, uses `junction_id`, `command_id` and `response` for acks, returns `{ "error": "message" }`, and reports a version mismatch as outcome `CONFLICT` in a `200` response. The history endpoint does not support `before`.

**Questions for the reviewer**
1. Must FAIL_SAFE survive a restart, and should the manual-override expiry be persisted?
2. Is `sequence_no` unique per vehicle globally or per junction?
3. Should a conflicting command be an HTTP `409` or a domain outcome in a `200`?
4. What retention and immutability requirements apply to the audit log?

---

## 5. Implementation Status & Next Steps

| Area | Status | Notes |
|---|---|---|
| Domain engine: state machine, 4 invariants, scoring, starvation guard | ✅ Done | `client/src/engine/` |
| Engine tests | ✅ 35 tests | 22 engine + 13 scheduling (`npm test` in `client/`) |
| REST API: telemetry, commands, ack, history, junction create/list/get/delete | ✅ Done | `server/src/index.ts` |
| Idempotent ingest (event_id, sequence_no, clamp, validation) | ✅ Done | engine + DB upsert |
| Per-junction serialisation, `If-Match`, `request_id` idempotency | ✅ Done | `registry.ts` |
| Non-blocking scheduler / timers | ✅ Done | 100 ms tick, deadline based |
| Emergency preemption, manual override, expiry, conflict policy | ✅ Done | |
| Desired vs actual, command timeout, DEGRADED / FAIL_SAFE | ✅ Done | exit path from FAIL_SAFE is partial (see §4) |
| PostgreSQL persistence: events, audit, junctions | ✅ Done | async, best effort |
| Crash recovery by replaying telemetry | 🟡 Partial | mode/stage/desired/actual are not persisted (§3) |
| Operator console: live view, desired vs actual, queues, mode, controller | ✅ Done | |
| Control panel + one-click Concurrent Stress Test | ✅ Done | |
| Filterable audit history (event type / direction / mode) | ✅ Done | server-side filters + limit |
| Junction switching / creation / deletion | ✅ Done | |
| Loading, disabled and error states; demo fallback | ✅ Done | |
| Controller fault injection against the live backend | 🟡 Partial | demo mode only (§4) |
| Bay interlock locking (`bay_interlocks`) | 🟡 Schema only | `locked_by` / `locked_at` never set by code |
| Backend automated tests | ❌ Not started | `server` has no test files |
| MQTT transport | ❌ Not started | optional |
| Authentication / authorisation | ❌ Not started | |

**Next steps (in order):**
1. Persist full junction state (mode, stage, desired/actual, `transitionDueAt`, manual expiry) and restore it on boot with the "actual = unknown → command ALL_RED → wait for ACK" protocol.
2. Add an explicit FAIL_SAFE reset command and decide the FAIL_SAFE-from-GREEN transition rule.
3. Make persistence transactional per mailbox job (outbox or write-ahead event log).
4. Server-side tests (HTTP, concurrency, restart/recovery) and a live controller simulator with selectable ACK/NACK/OFFLINE/DELAYED.
5. Update `docs/API.md` to match the implemented contract; use Zod (already a dependency) for request validation.
6. Switch the console to SSE for push updates; add MQTT ingestion; implement real bay locking.
7. Database-level append-only audit protection and `before`-cursor history paging.

---

## 6. AI / Tool Usage

- **OpenCode AI agent:** Organised the code of the project.
- **Claude (Anthropic):** used to create plan of the project.
