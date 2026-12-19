"use client";

import { Suspense, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import { GitCompare, Loader2 } from "lucide-react";
import { TelemetryAreaChart, type HistoryPoint } from "@/components/metrics/TelemetryCharts";

type Live = {
    id: string;
    name: string;
    cpuPct?: number | null;
    ramPct?: number | null;
    diskPct?: number | null;
};

function CompareInner() {
    const sp = useSearchParams();
    const ids = useMemo(
        () =>
            (sp.get("ids") || "")
                .split(",")
                .map((x) => x.trim())
                .filter(Boolean)
                .slice(0, 4),
        [sp]
    );
    const [rows, setRows] = useState<{ live: Live; history: HistoryPoint[] }[]>([]);
    const [loading, setLoading] = useState(true);

    useEffect(() => {
        if (!ids.length) {
            setLoading(false);
            setRows([]);
            return;
        }
        let cancelled = false;
        (async () => {
            setLoading(true);
            const out: { live: Live; history: HistoryPoint[] }[] = [];
            for (const id of ids) {
                const [sRes, mRes, hRes] = await Promise.all([
                    fetch(`/api/servers/${id}`),
                    fetch(`/api/servers/${id}/metrics`),
                    fetch(`/api/servers/${id}/metrics/history`),
                ]);
                const server = sRes.ok ? await sRes.json() : { id, name: id };
                const metrics = mRes.ok ? await mRes.json() : {};
                const history = hRes.ok ? await hRes.json() : [];
                out.push({
                    live: {
                        id,
                        name: server.name || id,
                        cpuPct: metrics.cpuPct,
                        ramPct: metrics.ramPct,
                        diskPct: metrics.diskPct,
                    },
                    history: Array.isArray(history) ? history : [],
                });
            }
            if (!cancelled) {
                setRows(out);
                setLoading(false);
            }
        })();
        return () => {
            cancelled = true;
        };
    }, [ids]);

    if (!ids.length) {
        return (
            <div className="glass-card rounded-2xl p-10 text-center text-slate-400">
                Selecciona hasta 4 nodos en <Link href="/servers" className="text-sky-400">Nodos</Link> y pulsa Comparar.
            </div>
        );
    }

    if (loading) {
        return (
            <div className="glass-card rounded-2xl p-10 flex justify-center">
                <Loader2 className="w-6 h-6 animate-spin text-slate-400" />
            </div>
        );
    }

    return (
        <div className="space-y-4">
            <div className="flex justify-end">
                <a
                    href={`/api/export/metrics?ids=${ids.join(",")}`}
                    className="dd-btn dd-btn-ghost text-xs"
                >
                    Export CSV 24h
                </a>
            </div>
            <div className={`grid gap-4 ${rows.length === 1 ? "grid-cols-1" : "lg:grid-cols-2"}`}>
                {rows.map((r) => (
                    <div key={r.live.id} className="glass-card rounded-2xl p-5 space-y-4">
                        <div className="flex justify-between gap-2">
                            <Link href={`/servers/${r.live.id}`} className="font-display font-semibold text-white hover:text-sky-300">
                                {r.live.name}
                            </Link>
                        </div>
                        <div className="grid grid-cols-3 gap-2 text-center">
                            {[
                                ["CPU", r.live.cpuPct],
                                ["RAM", r.live.ramPct],
                                ["Disco", r.live.diskPct],
                            ].map(([label, v]) => (
                                <div key={label as string} className="rounded-xl bg-black/20 border border-white/5 p-3">
                                    <p className="text-[10px] uppercase tracking-widest text-slate-500">{label as string}</p>
                                    <p className="text-xl font-display font-semibold text-white mt-1">
                                        {typeof v === "number" ? `${Math.round(v)}%` : "—"}
                                    </p>
                                </div>
                            ))}
                        </div>
                        <TelemetryAreaChart data={r.history} height={180} compact />
                    </div>
                ))}
            </div>
        </div>
    );
}

export default function ComparePage() {
    return (
        <div className="max-w-6xl mx-auto space-y-6 animate-in fade-in duration-500">
            <div>
                <h1 className="text-3xl font-bold tracking-tight text-white mb-2 font-display flex items-center gap-2">
                    <GitCompare className="w-7 h-7 text-sky-400" /> Comparar nodos
                </h1>
                <p className="text-slate-400">CPU, RAM y disco en vivo + historial 24h.</p>
            </div>
            <Suspense
                fallback={
                    <div className="glass-card rounded-2xl p-10 flex justify-center">
                        <Loader2 className="w-6 h-6 animate-spin text-slate-400" />
                    </div>
                }
            >
                <CompareInner />
            </Suspense>
        </div>
    );
}
