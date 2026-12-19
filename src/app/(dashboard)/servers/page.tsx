"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Plus, Server, ArrowRight, RefreshCw, Star, GitCompare } from "lucide-react";
import MetricBar, { formatRelative } from "@/components/metrics/MetricBar";

type ServerInfo = {
    id: string;
    name: string;
    hostname: string;
    ip: string;
    os: string;
    status: string;
    notes?: string | null;
    tags: string[];
    isFavorite?: boolean;
    activeAlerts: number;
    monitoringStatus: string | null;
    lastNovaRunAt: string | null;
    metrics: { cpu: number; ram: number; disk: number; sampledAt: string } | null;
};

export default function ServersPage() {
    const [servers, setServers] = useState<ServerInfo[]>([]);
    const [loading, setLoading] = useState(true);
    const [refreshing, setRefreshing] = useState(false);
    const [onlyFav, setOnlyFav] = useState(false);
    const [tagFilter, setTagFilter] = useState("");
    const [selected, setSelected] = useState<string[]>([]);

    const load = useCallback(async (silent = false) => {
        if (!silent) setLoading(true);
        else setRefreshing(true);
        try {
            const res = await fetch("/api/servers");
            if (res.ok) {
                const data = await res.json();
                setServers(Array.isArray(data) ? data : []);
            }
        } finally {
            setLoading(false);
            setRefreshing(false);
        }
    }, []);

    useEffect(() => {
        load();
        const t = setInterval(() => load(true), 30_000);
        return () => clearInterval(t);
    }, [load]);

    const allTags = useMemo(() => {
        const s = new Set<string>();
        for (const srv of servers) for (const t of srv.tags || []) s.add(t);
        return [...s].sort();
    }, [servers]);

    const visible = useMemo(() => {
        return servers.filter((s) => {
            if (onlyFav && !s.isFavorite) return false;
            if (tagFilter && !(s.tags || []).includes(tagFilter)) return false;
            return true;
        });
    }, [servers, onlyFav, tagFilter]);

    const toggleFav = async (e: React.MouseEvent, id: string, current: boolean) => {
        e.preventDefault();
        e.stopPropagation();
        await fetch(`/api/servers/${id}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ isFavorite: !current }),
        });
        await load(true);
    };

    const toggleSelect = (e: React.MouseEvent, id: string) => {
        e.preventDefault();
        e.stopPropagation();
        setSelected((prev) => {
            if (prev.includes(id)) return prev.filter((x) => x !== id);
            if (prev.length >= 4) return prev;
            return [...prev, id];
        });
    };

    return (
        <div className="max-w-6xl mx-auto space-y-8 animate-in fade-in duration-500">
            <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
                <div>
                    <h1 className="text-3xl font-bold tracking-tight text-white mb-2 font-display">Nodos</h1>
                    <p className="text-slate-400">Flota monitorizada · favoritos, tags y comparar</p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                    {selected.length > 0 && (
                        <Link
                            href={`/compare?ids=${selected.join(",")}`}
                            className="px-3 py-2 rounded-lg border border-sky-500/40 bg-sky-500/15 text-sky-200 text-sm flex items-center gap-2 font-medium"
                        >
                            <GitCompare className="w-4 h-4" /> Comparar ({selected.length})
                        </Link>
                    )}
                    <button
                        type="button"
                        onClick={() => load(true)}
                        disabled={refreshing}
                        className="px-3 py-2 rounded-lg border border-white/10 bg-white/[0.03] text-slate-300 hover:text-white hover:bg-white/[0.06] transition-colors text-sm flex items-center gap-2 disabled:opacity-50"
                    >
                        <RefreshCw className={`w-4 h-4 ${refreshing ? "animate-spin" : ""}`} />
                        Actualizar
                    </button>
                    <Link
                        href="/servers/new"
                        className="px-4 py-2 bg-sky-600 hover:bg-sky-500 text-white rounded-lg shadow-lg shadow-sky-500/20 flex items-center gap-2 transition-colors font-medium border border-sky-500/40"
                    >
                        <Plus className="w-5 h-5" />
                        Añadir Servidor
                    </Link>
                </div>
            </div>

            <div className="flex flex-wrap gap-2 items-center">
                <button
                    type="button"
                    onClick={() => setOnlyFav((v) => !v)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold border ${
                        onlyFav ? "border-amber-500/40 bg-amber-500/15 text-amber-200" : "border-white/10 text-slate-400"
                    }`}
                >
                    Solo favoritos
                </button>
                <select
                    value={tagFilter}
                    onChange={(e) => setTagFilter(e.target.value)}
                    className="px-3 py-1.5 rounded-lg text-xs bg-black/40 border border-white/10 text-slate-300"
                >
                    <option value="">Todos los tags</option>
                    {allTags.map((t) => (
                        <option key={t} value={t}>
                            {t}
                        </option>
                    ))}
                </select>
            </div>

            {loading ? (
                <div className="flex justify-center items-center h-64">
                    <div className="w-8 h-8 border-2 border-sky-500 rounded-full border-t-transparent animate-spin" />
                </div>
            ) : visible.length === 0 ? (
                <div className="glass-card rounded-2xl p-12 flex flex-col items-center justify-center text-center border border-dashed border-slate-700">
                    <div className="w-16 h-16 bg-slate-800/50 rounded-full flex items-center justify-center mb-4 border border-white/10">
                        <Server className="w-8 h-8 text-slate-400" />
                    </div>
                    <h3 className="text-xl font-semibold text-white mb-2">No hay servidores</h3>
                    <p className="text-slate-400 max-w-sm mb-6">
                        Ajusta filtros o añade el primer nodo.
                    </p>
                    <Link
                        href="/servers/new"
                        className="px-6 py-3 bg-white/5 hover:bg-white/10 border border-white/10 text-white rounded-lg flex items-center gap-2 transition-colors font-medium"
                    >
                        <Plus className="w-5 h-5" />
                        Configurar Primer Servidor
                    </Link>
                </div>
            ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-5">
                    {visible.map((server) => {
                        const online = server.status === "ACTIVE";
                        const m = server.metrics;
                        const isSel = selected.includes(server.id);
                        return (
                            <Link
                                key={server.id}
                                href={`/servers/${server.id}`}
                                className={`group block rounded-2xl border bg-gradient-to-b from-white/[0.04] to-white/[0.015] hover:border-sky-500/35 transition-all shadow-[0_12px_40px_-18px_rgba(0,0,0,0.8)] p-5 flex flex-col gap-4 min-h-[260px] ${
                                    isSel ? "border-sky-500/50" : "border-white/10"
                                }`}
                            >
                                <div className="flex items-start justify-between gap-3">
                                    <div className="min-w-0">
                                        <h3 className="font-semibold tracking-tight text-white text-lg truncate group-hover:text-sky-200 transition-colors">
                                            {server.name}
                                        </h3>
                                        <p className="text-xs text-slate-500 mt-1 line-clamp-2">
                                            {server.notes?.trim() || `${server.os} · ${server.ip}`}
                                        </p>
                                    </div>
                                    <div className="flex items-center gap-1.5 shrink-0">
                                        <button
                                            type="button"
                                            title="Favorito"
                                            onClick={(e) => toggleFav(e, server.id, Boolean(server.isFavorite))}
                                            className="p-1.5 rounded-lg border border-white/10 hover:border-amber-500/40"
                                        >
                                            <Star
                                                className={`w-3.5 h-3.5 ${server.isFavorite ? "fill-amber-400 text-amber-400" : "text-slate-500"}`}
                                            />
                                        </button>
                                        <button
                                            type="button"
                                            title="Seleccionar para comparar"
                                            onClick={(e) => toggleSelect(e, server.id)}
                                            className={`px-2 py-1 rounded-lg text-[10px] font-bold border ${
                                                isSel
                                                    ? "border-sky-500/50 bg-sky-500/20 text-sky-200"
                                                    : "border-white/10 text-slate-500"
                                            }`}
                                        >
                                            Cmp
                                        </button>
                                        <span
                                            className={`px-2.5 py-1 text-[10px] font-bold tracking-widest uppercase rounded-full border ${
                                                online
                                                    ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/30"
                                                    : "bg-rose-500/15 text-rose-300 border-rose-500/30"
                                            }`}
                                        >
                                            {online ? "Online" : "Offline"}
                                        </span>
                                    </div>
                                </div>

                                <div className="space-y-3 flex-1">
                                    <MetricBar label="CPU" pct={m?.cpu} valueLabel={m ? `${Math.round(m.cpu)}%` : "sin datos"} />
                                    <MetricBar label="Memoria" pct={m?.ram} valueLabel={m ? `${Math.round(m.ram)}%` : "sin datos"} />
                                    <MetricBar label="Disco /" pct={m?.disk} valueLabel={m ? `${Math.round(m.disk)}%` : "sin datos"} />
                                </div>

                                {(server.tags?.length > 0 || server.activeAlerts > 0) && (
                                    <div className="flex flex-wrap gap-2">
                                        {server.activeAlerts > 0 && (
                                            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-medium border border-rose-500/30 bg-rose-500/10 text-rose-300">
                                                {server.activeAlerts} alerta{server.activeAlerts === 1 ? "" : "s"}
                                            </span>
                                        )}
                                        {server.tags.slice(0, 4).map((tag) => (
                                            <span
                                                key={tag}
                                                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-medium border border-emerald-500/25 bg-emerald-500/10 text-emerald-300/90"
                                            >
                                                {tag}
                                            </span>
                                        ))}
                                    </div>
                                )}

                                <div className="pt-3 border-t border-white/10 flex items-center justify-between gap-3 text-[11px] text-slate-500 font-mono">
                                    <span className="truncate">{server.ip}</span>
                                    <span className="shrink-0">{formatRelative(m?.sampledAt || server.lastNovaRunAt)}</span>
                                    <span className="shrink-0 text-sky-400/80 group-hover:text-sky-300 inline-flex items-center gap-1 font-sans font-semibold">
                                        Ver <ArrowRight className="w-3 h-3" />
                                    </span>
                                </div>
                            </Link>
                        );
                    })}
                </div>
            )}
        </div>
    );
}
