"use client";

import { useCallback, useEffect, useState } from "react";
import { ClipboardList, Loader2, Search } from "lucide-react";

type Row = {
    id: string;
    action: string;
    entity: string;
    entityId?: string | null;
    details?: string | null;
    ipAddress?: string | null;
    createdAt: string;
    user?: { id: string; name: string; email: string } | null;
};

export default function AuditPage() {
    const [items, setItems] = useState<Row[]>([]);
    const [q, setQ] = useState("");
    const [action, setAction] = useState("");
    const [loading, setLoading] = useState(true);

    const load = useCallback(async () => {
        setLoading(true);
        const params = new URLSearchParams({ limit: "100" });
        if (q.trim()) params.set("q", q.trim());
        if (action.trim()) params.set("action", action.trim().toUpperCase());
        const res = await fetch(`/api/audit?${params}`);
        const d = await res.json().catch(() => ({}));
        setItems(d.items || []);
        setLoading(false);
    }, [q, action]);

    useEffect(() => {
        load();
    }, [load]);

    return (
        <div className="max-w-6xl mx-auto space-y-6 animate-in fade-in duration-500">
            <div>
                <h1 className="text-3xl font-bold tracking-tight text-white mb-2 font-display flex items-center gap-2">
                    <ClipboardList className="w-7 h-7 text-sky-400" /> Auditoría
                </h1>
                <p className="text-slate-400">Quién hizo qué y cuándo. Los usuarios ven solo su actividad.</p>
            </div>

            <form
                className="glass-card rounded-2xl p-4 flex flex-wrap gap-3 items-end"
                onSubmit={(e) => {
                    e.preventDefault();
                    load();
                }}
            >
                <label className="flex-1 min-w-[12rem] space-y-1">
                    <span className="text-[10px] uppercase tracking-widest font-bold text-slate-500">Buscar</span>
                    <div className="relative">
                        <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" />
                        <input
                            value={q}
                            onChange={(e) => setQ(e.target.value)}
                            className="w-full pl-9 pr-3 py-2.5 rounded-xl bg-black/40 border border-white/10 text-sm text-slate-200"
                            placeholder="detalle, entidad…"
                        />
                    </div>
                </label>
                <label className="w-48 space-y-1">
                    <span className="text-[10px] uppercase tracking-widest font-bold text-slate-500">Acción</span>
                    <input
                        value={action}
                        onChange={(e) => setAction(e.target.value)}
                        className="w-full px-3 py-2.5 rounded-xl bg-black/40 border border-white/10 text-sm text-slate-200 font-mono"
                        placeholder="LOGIN_OK"
                    />
                </label>
                <button type="submit" className="dd-btn dd-btn-primary">
                    Filtrar
                </button>
            </form>

            <div className="glass-card rounded-2xl overflow-hidden">
                {loading ? (
                    <div className="p-10 flex justify-center text-slate-400">
                        <Loader2 className="w-6 h-6 animate-spin" />
                    </div>
                ) : (
                    <div className="overflow-x-auto">
                        <table className="w-full text-left text-sm">
                            <thead>
                                <tr className="border-b border-white/5 text-[10px] uppercase tracking-widest text-slate-500">
                                    <th className="px-4 py-3">Fecha</th>
                                    <th className="px-4 py-3">Usuario</th>
                                    <th className="px-4 py-3">Acción</th>
                                    <th className="px-4 py-3">Entidad</th>
                                    <th className="px-4 py-3">Detalle</th>
                                </tr>
                            </thead>
                            <tbody>
                                {items.map((r) => (
                                    <tr key={r.id} className="border-b border-white/5 hover:bg-white/[0.02]">
                                        <td className="px-4 py-3 text-xs text-slate-400 whitespace-nowrap">
                                            {new Date(r.createdAt).toLocaleString("es-ES")}
                                        </td>
                                        <td className="px-4 py-3 text-xs">{r.user?.email || "—"}</td>
                                        <td className="px-4 py-3 font-mono text-xs text-sky-300">{r.action}</td>
                                        <td className="px-4 py-3 text-xs">
                                            {r.entity}
                                            {r.entityId ? <span className="text-slate-500"> · {r.entityId.slice(0, 8)}</span> : null}
                                        </td>
                                        <td className="px-4 py-3 text-xs text-slate-400 max-w-md truncate" title={r.details || ""}>
                                            {r.details || "—"}
                                        </td>
                                    </tr>
                                ))}
                                {items.length === 0 && (
                                    <tr>
                                        <td colSpan={5} className="px-4 py-10 text-center text-slate-500">
                                            Sin resultados
                                        </td>
                                    </tr>
                                )}
                            </tbody>
                        </table>
                    </div>
                )}
            </div>
        </div>
    );
}
