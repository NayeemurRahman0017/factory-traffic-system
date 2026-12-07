# Factory Floor Traffic & Bay Interlock System — Frontend

Operator console for a factory-floor intersection: live signal state (desired vs
actual), queue telemetry, manual/emergency control, audit history and
junction management. **Frontend only** (per assessment scope) — the backend is
specified as a design plan in [`docs/BACKEND_PLAN.md`](docs/BACKEND_PLAN.md)
(design documents, no code) and the HTTP contract in [`docs/API.md`](docs/API.md).

## Quick start

Repository layout: **`client/`** = this frontend (Next.js) · **`server/`** =
backend (Express + Prisma, plan-only per assessment scope) · **`docs/`** =
API contract + backend design plan.

```bash
cd client
npm install
npm run dev      # http://localhost:3000 — runs in DEMO mode (simulated backend)
npm test         # npx vitest run — 35 tests (engine + scheduling)
npm run build    # production build (TypeScript checked)
```

Point the console at a real backend with `NEXT_PUBLIC_API_BASE_URL` (see
`.env.example`). When the backend is unreachable the client **automatically
falls back to the in-browser demo adapter** and shows a demo-mode banner.

Stack: **Next.js 16 (App Router) · React 19 · TypeScript · Tailwind CSS 4 ·
Vitest · React Hot Toast · ES Modules**. Custom HMI theme (graphite +
signal-amber `@theme` in `client/src/app/globals.css`) — no default Tailwind palette.

---

## 1. Architecture & Concurrency

```
client/src/
├── app/                    # Next.js App Router shell (console page, layout, theme)
├── components/             # IntersectionView · ControlPanel · AuditHistory · JunctionManager
├── engine/                 # ★ framework-agnostic domain engine (pure TS)
│   ├── junction.ts         #   state machine + safety invariants (JunctionEngine)
│   ├── scheduling.ts       #   deterministic scoring / arbitration
│   └── *.test.ts           #   Vitest suites (no HTTP, no browser, injected clock)
└── lib/
    ├── types.ts            # shared domain + API types (mirror docs/API.md)
    ├── api.ts              # REST client with live → demo fallback
    ├── demoAdapter.ts      # in-browser simulated backend (500 ms tick)
    └── usePolling.ts       # 1.2 s polling loop, pauses when tab is hidden
```

**Layering rule:** the engine knows nothing about React, HTTP or timers —
time enters only through `tick(now)` / `ingestEvent(raw, now)` /
`submitCommand(req, now)` / `acknowledge(id, ack, now)`. The UI and the demo
adapter are interchangeable *transports* around the same engine, which is why
the same code that powers demo mode runs verbatim on the real backend later.

**Concurrency model:**

- **Single-writer engine.** All state transitions happen inside `JunctionEngine`;
  outside code may only submit *intents*. `version` increments on every mutation
  so the UI can discard stale poll responses.
- **Polling, not sockets.** `usePolling` fetches snapshots every 1.2 s; requests
  are serialised (no overlapping in-flight fetch) and pause when
  `document.hidden`, so a background tab never queues up stale writes.
- **Idempotent ingest.** Telemetry is deduped by `event_id` and guarded per
  vehicle by `sequence_no` (out-of-order events are counted and ignored, never
  double-applied) — safe to retry over an unreliable network.
- **Command deadline.** Every controller command carries `expires_at`
  (5 s). Divergence between `desired_signals` and `actual_signals` past the
  deadline drives DEGRADED → FAIL_SAFE (see §3).
- **ES Modules everywhere** (`"type": "module"`, `import`/`export` only).

## 2. Scheduling & State Machine

### Scoring formula (`client/src/engine/scheduling.ts`, weights exported as `WEIGHTS`)

```
score(axis) = W_QUEUE(2)   × queueCount
            + W_PRI(1)     × priorityPoints          # EMERGENCY 100 · TRUCK 30 · FORKLIFT 10 · EMPLOYEE 5
            + W_WAIT(0.5)  × waitSeconds             # capped at WAIT_CAP = 120 s
            + starvationBonus(waitSeconds)           # 0 <30 s → 50 + 25·⌊(t−30)/15⌋, cap 200
```

The escalating starvation term guarantees a permanently busy high-priority
axis can never starve a low-priority one (after ~45 s the bonus alone outweighs
a fresh truck on the other axis). Arbitration: after **MIN_GREEN (5 s)** yield
to the other axis when its score is ≥ the current one (ties switch →
deterministic round-robin, no flapping); after **MAX_GREEN (30 s)** yield
whenever the other axis has any demand. Tie-break with no current axis:
`NORTH_SOUTH` (deterministic).

### State machine (`client/src/engine/junction.ts`)

```
            ┌────────── AUTOMATIC (scheduler arbitrates) ──────────┐
            │                                                     │
   operator │   GREEN ──5 s──▶ YELLOW ──2 s──▶ ALL_RED ──▶ GREEN   │
   request  │    ▲                                    │           │
            └────┘         (mandatory clearance, never GREEN→GREEN)│
                     MANUAL (60 s expiry) · EMERGENCY (preemption) │
                     DEGRADED (desired ≠ actual ≤ 8 s)             │
                     FAIL_SAFE (everything red, awaiting ACK) ◀────┘
```

**Four safety invariants** (asserted in `junction.test.ts`):

1. **No conflicting greens** — NORTH/SOUTH and EAST/WEST are never green together.
2. **Mandatory clearance** — GREEN → YELLOW (5 s) → ALL_RED (2 s) → GREEN; direct GREEN→GREEN is forbidden (even emergency preemption and manual overrides run the clearance).
3. **No direct state writes** — outside code submits intents only; snapshots are deep copies.
4. **desired vs actual** — `desired_signals` change when the engine decides a phase; `actual_signals` change only on controller ACK.

Modes: `AUTOMATIC | MANUAL | EMERGENCY | DEGRADED | FAIL_SAFE`.
Emergency preemption takes priority over manual requests; `RETURN_TO_AUTOMATIC`
is refused while an emergency vehicle is queued; manual overrides auto-expire
after 60 s; a conflicting operator command during an in-flight manual switch
returns `CONFLICT`.

**Timings** (exported as `TIMINGS`): YELLOW 5 s · ALL_RED 2 s · MIN_GREEN 5 s ·
MAX_GREEN 30 s · COMMAND_TIMEOUT 5 s · MANUAL_EXPIRY 60 s ·
DIVERGED_DEGRADED 3 s · DIVERGED_FAIL_SAFE 8 s.

**UI features:** live intersection with desired-vs-actual signal heads, per
direction queues, mode/controller badges; operator panel (arrivals, clearances,
emergency, manual override, ACK/NACK/OFFLINE simulation, **1-click Concurrent
Stress Test** firing 4–5 rapid mixed events); filterable audit history;
junction switch/create; loading skeletons, disabled buttons and error banners
throughout.

## 3. Crash Recovery

- **Engine state is rebuildable.** The engine holds no irreplaceable data:
  on restart the backend replays persisted telemetry events + commands (both
  idempotent) into a fresh `JunctionEngine` and re-derives queues, stage and
  mode. `event_id` dedup and per-vehicle `sequence_no` make replay safe.
- **Command deadline → DEGRADED → FAIL_SAFE.** A command with no ACK within 5 s
  marks the command `TIMED_OUT` and the junction DEGRADED (desired ≠ actual).
  Divergence ≥ 3 s keeps it degraded; ≥ 8 s enters **FAIL_SAFE**: all signals
  red, scheduler suspended, only a controller ACK restores trust. Delayed ACKs
  after the deadline are still applied (actual snaps back to desired) but the
  incident stays in the audit log.
- **Polling survives outages.** A failed poll shows the error banner but the
  next tick retries; if the API is unreachable entirely the console switches to
  the demo adapter so the operator UI never goes blank (clearly badged).
- **Non-blocking drivers.** The demo backend is driven by a 500 ms
  `setTimeout` chain and the UI by `usePolling` — no blocking `sleep()`
  anywhere, so a hung request can never freeze the state machine.
- **Audit trail is append-only** — every transition (including rejected and
  duplicate events, timeouts, mode changes) is recorded with metadata, giving a
  full forensic trail for post-incident review.

## 4. Assumptions / Questions

**Assumptions made**

1. Scope is **frontend only**; `server/` (Express + Prisma scaffold) is left
   untouched and documented as a plan (`docs/BACKEND_PLAN.md`) with no code.
2. A real intersection controller is simulated by the ACK/NACK/OFFLINE controls
   and the demo adapter; "bay interlock" is modelled as vehicle clearance
   telemetry (`VEHICLE_CLEARED`) rather than a separate interlock state.
3. One junction is controlled by exactly one controller at a time (no
   multi-controller handover).
4. Queues are per direction (NORTH/SOUTH/EAST/WEST); an axis score sums both
   of its directions.
5. The initial state after creation is all-red until the first demand; the
   first grant bootstraps `actual = desired` (controller starts in sync).
6. Polling (1.2 s) is acceptable for HMI freshness; no WebSockets/SSE per the
   assessment's REST + polling requirement.

**Open questions for the reviewer**

1. Should FAIL_SAFE persist across a backend restart (safety state must be
   persisted) or may replay re-derive it from the last known divergence?
2. Is manual-override expiry (60 s) a hard requirement, and should expiry be
   persisted so a restart can't extend an override?
3. Should the audit history be immutable (append-only, no retention cap) and
   for how long?
4. Concurrency test: the assessment mentions "Concurrent Stress Test" — is a
   server-side race (two operators issuing commands simultaneously) expected to
   be arbitrated by optimistic `version` checking or by row locks?
5. Are factory vehicles' `sequence_no` values globally unique per vehicle, or
   per vehicle **per junction** (schema currently unique per `(vehicleId, sequenceNo)`)?

## 5. Implementation Status

| Area | Status | Notes |
|---|---|---|
| Project scaffold (Next 16, TS, Tailwind 4, Vitest, ESM) | ✅ Done | `npm run build` clean |
| Domain engine: state machine + 4 safety invariants | ✅ Done | `client/src/engine/junction.ts` |
| Scheduling formula + starvation guard | ✅ Done | `client/src/engine/scheduling.ts` |
| Engine test suites | ✅ Done | **35/35 passing** (`npm test`) |
| Live intersection view (desired vs actual, queues, mode) | ✅ Done | `IntersectionView.tsx` |
| Operator control panel (ACK/NACK/OFFLINE, emergency, manual) | ✅ Done | `ControlPanel.tsx` |
| Concurrent Stress Test (4–5 rapid events, 1 click) | ✅ Done | in `ControlPanel.tsx` |
| Filterable audit history | ✅ Done | `AuditHistory.tsx` |
| Junction switching / creation | ✅ Done | `JunctionManager.tsx` |
| Loading states, disabled buttons, error banners | ✅ Done | across all components |
| Demo-mode fallback (no backend needed) | ✅ Done | `demoAdapter.ts` + banner |
| Custom HMI theme (no default Tailwind colours) | ✅ Done | `globals.css` `@theme` |
| Backend (Express/Prisma/PostgreSQL) | 📋 Plan only | `docs/BACKEND_PLAN.md` — no code, per requirements |
| Real controller integration | ⏳ Not in scope | contract defined in `docs/API.md` |

## 6. AI / Tool Usage

- **AI assistant (OpenCode agent)** was used to scaffold the repository, write
  the domain engine, components and tests, and iterate until `vitest` (35/35)
  and `next build` passed. Design decisions (weights, timings, invariants,
  fail-safe ladder) are documented above so the code can be reviewed without
  trusting the AI.
- **Manual verification by the AI:** repeated `npx vitest run` and
  `npm run build` cycles; failing assertions were used to tighten engine
  behaviour (cold-start green grant, scheduler tie-breaking, manual-expiry
  settling, divergence windows).
- **Tools:** Next.js/React/Tailwind/Vitest documentation, repo file reads and
  targeted edits. No code was copied from external projects; the safety
  invariants and scoring formula are original to this submission.
- **Transparency:** the demo adapter is clearly badged in the UI so nobody
  mistakes simulated telemetry for live factory data.
