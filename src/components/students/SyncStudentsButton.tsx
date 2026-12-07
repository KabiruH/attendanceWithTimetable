"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

type SyncResult = {
  fetched: number;
  created: number;
  updated: number;
  unchanged: number;
  missing: number;
  durationMs: number;
};

export function SyncStudentsButton({ onSynced }: { onSynced?: () => void }) {
  const router = useRouter();
  const [syncing, setSyncing] = useState(false);
  const [result, setResult] = useState<SyncResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function handleSync() {
    setSyncing(true);
    setError(null);
    setResult(null);
    try {
      const res = await fetch("/api/students/sync", { method: "POST" });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error ?? "Sync failed");
      setResult(body);
      onSynced?.();
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Sync failed");
    } finally {
      setSyncing(false);
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <button
        onClick={handleSync}
        disabled={syncing}
        className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-60"
      >
        {syncing ? "Syncing from ERP…" : "Sync students from ERP"}
      </button>

      {result && (
        <p className="text-sm text-gray-600">
          {result.fetched.toLocaleString()} read from ERP · {result.created} new ·{" "}
          {result.updated} updated · {result.missing} no longer in ERP ·{" "}
          {(result.durationMs / 1000).toFixed(1)}s
        </p>
      )}
      {error && <p className="text-sm text-red-600">{error}</p>}
    </div>
  );
}