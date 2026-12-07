"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import toast from "react-hot-toast";
import IntersectionView from "@/components/IntersectionView";
import ControlPanel from "@/components/ControlPanel";
import AuditHistory from "@/components/AuditHistory";
import JunctionManager from "@/components/JunctionManager";
import { api, getMode, OfflineError } from "@/lib/api";
import { usePolling } from "@/lib/usePolling";
import type { AuditEntry, HistoryQuery, JunctionSummary } from "@/lib/types";

const POLL_MS = 1200;

export default function OperatorConsole() {
  const [activeId, setActiveId] = useState<string | null>(null);
  const [historyQuery, setHistoryQuery] = useState<HistoryQuery>({ limit: 200 });
  const [bannerDismissed, setBannerDismissed] = useState(false);

  const junctionsPoll = usePolling(() => api.listJunctions(), POLL_MS * 2);
  const junctions: JunctionSummary[] = junctionsPoll.data ?? [];

  useEffect(() => {
    if (!activeId && junctions.length > 0) setActiveId(junctions[0].id);
  }, [junctions, activeId]);

  const snapPoll = usePolling(
    useCallback(async () => (activeId ? api.getJunction(activeId) : null), [activeId]),
    POLL_MS,
    [activeId],
  );

  const historyPoll = usePolling(
    useCallback(
      async () => (activeId ? api.getHistory(activeId, historyQuery) : ([] as AuditEntry[])),
      [activeId, historyQuery],
    ),
    POLL_MS * 2,
    [activeId, historyQuery],
  );

  const offline = useMemo(
    () => junctionsPoll.error !== null || snapPoll.error !== null || getMode() === "demo",
    [junctionsPoll.error, snapPoll.error],
  );

  const refreshAll = useCallback(() => {
    junctionsPoll.refresh();
    snapPoll.refresh();
    historyPoll.refresh();
  
  }, []);

  
  useEffect(() => {
    api
      .listJunctions()
      .catch((err) => {
        if (err instanceof OfflineError) toast("Backend unreachable — demo mode engaged", { icon: "🔌", duration: 4000 });
      })
      .finally(() => refreshAll());
    
  }, []);

  const snap = snapPoll.data;
  const dangerMode = snap?.mode === "DEGRADED" || snap?.mode === "FAIL_SAFE";
  const showBanner = offline && !bannerDismissed;

  return (
    <main className="mx-auto flex max-w-7xl flex-col gap-4 p-4">
      
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-hmi-border pb-3">
        <div>
          <h1 className="text-lg font-black tracking-[0.2em] text-hmi-accent">FACTORY TRAFFIC &amp; BAY INTERLOCK</h1>
          <p className="text-[11px] tracking-widest text-hmi-muted">OPERATOR CONSOLE — EVENT-DRIVEN · CONCURRENCY-SAFE · FAULT-TOLERANT</p>
        </div>
        <div className="flex items-center gap-3 text-[11px]">
          <span className={`rounded border px-2 py-1 font-bold ${offline ? "border-hmi-warn/50 text-hmi-warn" : "border-hmi-ok/50 text-hmi-ok"}`}>
            {offline ? "DEMO MODE (backend offline)" : "LIVE API"}
          </span>
          <button
            onClick={refreshAll}
            className="rounded border border-hmi-border px-2 py-1 text-hmi-muted transition hover:border-hmi-accent hover:text-hmi-accent"
          >
            ⟳ REFRESH
          </button>
        </div>
      </header>

      {showBanner && (
        <div className="flex items-start justify-between gap-3 rounded border border-hmi-warn/50 bg-hmi-warn/10 px-4 py-3 text-xs text-hmi-warn">
          <span>
            <strong>Backend unreachable.</strong> Requests are being served by the built-in demo adapter so the console
            stays operable. Start the Express server on <code className="text-hmi-text">localhost:4000</code> for live
            mode — state shown here is simulated and will not persist.
          </span>
          <button onClick={() => setBannerDismissed(true)} className="font-bold hover:text-hmi-text">
            ✕
          </button>
        </div>
      )}

      {dangerMode && snap && (
        <div className="rounded border border-hmi-danger/60 bg-hmi-danger/10 px-4 py-3 text-xs font-bold text-hmi-danger hmi-pulse">
          ⚠ JUNCTION {snap.mode}: desired ≠ actual signals — all-red fail-safe engaged. Check the PLC link (ACK / NACK /
          OFFLINE simulation) and re-issue a command to recover.
        </div>
      )}

      
      <JunctionManager
        junctions={junctions}
        activeId={activeId}
        onSelect={setActiveId}
        onCreated={(j) => {
          setActiveId(j.id);
          refreshAll();
        }}
        onDeleted={(id) => {
          const remaining = junctions.filter((j) => j.id !== id);
          setActiveId(remaining.length > 0 ? remaining[0].id : null);
          refreshAll();
        }}
        busy={junctionsPoll.loading}
      />

      {snapPoll.error && (
        <div className="rounded border border-hmi-danger/50 bg-hmi-danger/10 px-4 py-3 text-xs text-hmi-danger">
          Failed to load junction state: {snapPoll.error}
        </div>
      )}

      {!snap && snapPoll.loading && (
        <div className="rounded-lg border border-hmi-border bg-hmi-panel p-10 text-center text-sm text-hmi-muted hmi-pulse">
          Loading live intersection…
        </div>
      )}

      {snap && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-5">
          <div className="lg:col-span-3">
            <IntersectionView snap={snap} />
          </div>
          <div className="flex flex-col gap-4 lg:col-span-2">
            <ControlPanel snap={snap} onChanged={refreshAll} />
          </div>
        </div>
      )}

      <AuditHistory
        rows={historyPoll.data ?? []}
        loading={historyPoll.loading}
        error={historyPoll.error}
        onFilter={setHistoryQuery}
      />

      <footer className="pb-6 text-center text-[10px] tracking-widest text-hmi-muted">
        REFRESHES EVERY {POLL_MS / 1000}s · THE SIGNAL LOGIC LIVES OUTSIDE REACT, SO IT WORKS THE SAME IN THE BROWSER,
        ON THE SERVER AND IN TESTS · THIS SCREEN NEVER CHANGES A SIGNAL BY ITSELF — IT ONLY ASKS
      </footer>
    </main>
  );
}
