"use client";

import { useState } from "react";
import toast from "react-hot-toast";
import type { JunctionSummary } from "@/lib/types";
import { api } from "@/lib/api";

interface Props {
  junctions: JunctionSummary[];
  activeId: string | null;
  onSelect: (id: string) => void;
  onCreated: (j: JunctionSummary) => void;
  onDeleted: (id: string) => void;
  busy?: boolean;
}

export default function JunctionManager({ junctions, activeId, onSelect, onCreated, onDeleted, busy }: Props) {
  const [name, setName] = useState("");
  const [creating, setCreating] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const remove = async (j: JunctionSummary) => {
    if (deletingId) return;
    if (!window.confirm(`Delete "${j.name}"? Its queues, commands and audit history are removed permanently.`)) return;
    setDeletingId(j.id);
    try {
      await api.deleteJunction(j.id);
      toast.success(`Deleted ${j.name}`);
      onDeleted(j.id);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Delete failed");
    } finally {
      setDeletingId(null);
    }
  };

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    if (creating) return;
    const trimmed = name.trim();
    if (trimmed.length < 2) {
      toast.error("Junction name must be at least 2 characters");
      return;
    }
    setCreating(true);
    try {
      const j = await api.createJunction(trimmed);
      toast.success(`Created ${j.name}`);
      setName("");
      onCreated(j);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Create failed");
    } finally {
      setCreating(false);
    }
  };

  return (
    <section className="rounded-lg border border-hmi-border bg-hmi-panel p-4">
      <h2 className="mb-2 text-sm font-bold tracking-widest text-hmi-accent">JUNCTIONS</h2>
      <div className="mb-3 flex flex-wrap gap-2">
        {junctions.map((j) => (
          <span key={j.id} className="inline-flex overflow-hidden rounded border border-hmi-border bg-hmi-panel-2">
            <button
              type="button"
              disabled={busy || deletingId !== null}
              onClick={() => onSelect(j.id)}
              className={`px-3 py-1.5 text-xs font-bold transition disabled:opacity-40 ${
                j.id === activeId
                  ? "bg-hmi-accent/10 text-hmi-accent"
                  : "text-hmi-muted hover:text-hmi-text"
              }`}
            >
              {j.name}
              <span className="ml-2 font-normal text-hmi-muted">({j.total_waiting})</span>
            </button>
            <button
              type="button"
              aria-label={`Delete ${j.name}`}
              title={`Delete ${j.name}`}
              disabled={busy || deletingId !== null}
              onClick={() => void remove(j)}
              className="border-l border-hmi-border px-2 py-1.5 text-xs font-bold text-hmi-muted transition hover:bg-hmi-danger/15 hover:text-hmi-danger disabled:opacity-40"
            >
              {deletingId === j.id ? "…" : "✕"}
            </button>
          </span>
        ))}
        {junctions.length === 0 && <span className="text-xs text-hmi-muted">No junctions yet.</span>}
      </div>
      <form onSubmit={create} className="flex flex-wrap gap-2">
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="e.g. Junction B — Bay Spur"
          disabled={creating}
          className="min-w-50 flex-1 rounded border border-hmi-border bg-hmi-panel-2 px-3 py-1.5 text-xs text-hmi-text placeholder:text-hmi-muted focus:border-hmi-accent focus:outline-none disabled:opacity-40"
        />
        <button
          type="submit"
          disabled={creating || busy}
          className="rounded border border-hmi-ok/60 bg-hmi-ok/10 px-3 py-1.5 text-xs font-bold text-hmi-ok transition hover:bg-hmi-ok/20 disabled:cursor-not-allowed disabled:opacity-40"
        >
          {creating ? "CREATING…" : "+ NEW JUNCTION"}
        </button>
      </form>
    </section>
  );
}
