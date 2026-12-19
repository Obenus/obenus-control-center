"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { HardDrive, Loader2, RefreshCw } from "lucide-react";

type Row = {
    id: string;
    name: string;
    ip: string;
    os: string;
    status: string;
    osPendingUpdates: number | null;
    osRebootRequired: boolean;
    osDiskCritical: boolean;
    osInventoryAt: string | null;
};

export default function InventoryPage() {
    const [items, setItems] = useState<Row[]>([]);
    const [loading, setLoading] = useState(true);
    const [probing, setProbing] = useState<string | null>(null);

    const load = useCallback(async () => {
        setLoading(true);
        const res = await fetch("/api/inventory");
        const d = await res.json().catch(() => ({}));
        setItems(d.items || []);
        setLoading(false);
    }, []);

    useEffect(() => {
        load();
    }, [load]);

    const probe = async (id: string) => {
        setProbing(id);
        await fetch(`/api/servers/${id}/inventory`, { method: "POST" });
        await load();
        setProbing(null);
    };

    return (
        <div className="max-w-6xl mx-auto space-y-6 animate-in fade-in duration-500">
            <div>
                <h1 className="text-3xl font-bold tracking-tight text-white mb-2 font-display flex items-center gap-2">
                    <HardDrive className="w-7 h-7 text-sky-400" /> Inventario OS
                </h1>
                <p className="text-slate-400">Updates pendientes, reinicio requerido y disco crítico (≥90%).</p>
            </div>

            <div className="glass-card rounded-2xl overflow-hidden">
                {loading ? (
                    <div className="p-10 flex justify-center">
                        <Loader2 className="w-6 h-6 animate-spin text-slate-400" />
                    </div>
                ) : (
                    <div className="overflow-x-auto">
                        <table className="w-full text-left text-sm">
                            <thead>
                                <tr className="border-b border-white/5 text-[10px] uppercase tracking-widest text-slate-500">
                                    <th className="px-4 py-3">Nodo</th>
                                    <th className="px-4 py-3">Updates</th>
                                    <th className="px-4 py-3">Reboot</th>
                                    <th className="px-4 py-3">Disco</th>
                                    <th className="px-4 py-3">Muestreo</th>
                                    <th className="px-4 py-3" />
                                </tr>
                            </thead>
                            <tbody>
                                {items.map((r) => (
                                    <tr key={r.id} className="border-b border-white/5">
                                        <td className="px-4 py-3">
                                            <Link href={`/servers/${r.id}`} className="font-semibold text-white hover:text-sky-300">
                                                {r.name}
                                            </Link>
                                            <p className="text-[11px] text-slate-500 font-mono">
                                                {r.os} · {r.ip}
                                            </p>
                                        </td>
                                        <td className="px-4 py-3">
                                            {r.osPendingUpdates == null ? (
                                                <span className="text-slate-500">—</span>
                                            ) : (
                                                <span className={r.osPendingUpdates > 0 ? "text-amber-400 font-semibold" : "text-emerald-400"}>
                                                    {r.osPendingUpdates}
                                                </span>
                                            )}
                                        </td>
                                        <td className="px-4 py-3">
                                            {r.osRebootRequired ? (
                                                <span className="text-amber-400 font-bold text-xs uppercase">Sí</span>
                                            ) : (
                                                <span className="text-slate-500 text-xs">No</span>
                                            )}
                                        </td>
                                        <td className="px-4 py-3">
                                            {r.osDiskCritical ? (
                                                <span className="text-red-400 font-bold text-xs uppercase">Crítico</span>
                                            ) : (
                                                <span className="text-slate-500 text-xs">OK</span>
                                            )}
                                        </td>
                                        <td className="px-4 py-3 text-xs text-slate-500">
                                            {r.osInventoryAt ? new Date(r.osInventoryAt).toLocaleString("es-ES") : "Nunca"}
                                        </td>
                                        <td className="px-4 py-3 text-right">
                                            <button
                                                type="button"
                                                className="dd-btn dd-btn-ghost text-xs"
                                                disabled={probing === r.id}
                                                onClick={() => probe(r.id)}
                                            >
                                                {probing === r.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
                                                Escanear
                                            </button>
                                        </td>
                                    </tr>
                                ))}
                                {items.length === 0 && (
                                    <tr>
                                        <td colSpan={6} className="px-4 py-10 text-center text-slate-500">
                                            No hay nodos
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
