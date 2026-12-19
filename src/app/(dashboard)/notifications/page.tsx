"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Bell, CheckCheck, Loader2, Trash2 } from "lucide-react";

type Item = {
    id: string;
    type: string;
    title: string;
    body?: string | null;
    href?: string | null;
    readAt?: string | null;
    createdAt: string;
    server?: { id: string; name: string } | null;
};

export default function NotificationsPage() {
    const [items, setItems] = useState<Item[]>([]);
    const [loading, setLoading] = useState(true);
    const [busy, setBusy] = useState<string | null>(null);

    const load = useCallback(async () => {
        setLoading(true);
        const res = await fetch("/api/notifications?limit=100");
        const d = await res.json().catch(() => ({}));
        setItems(d.items || []);
        setLoading(false);
    }, []);

    useEffect(() => {
        load();
    }, [load]);

    const markAll = async () => {
        setBusy("mark-all");
        try {
            await fetch("/api/notifications/read-all", { method: "POST" });
            await load();
        } finally {
            setBusy(null);
        }
    };

    const markOne = async (id: string) => {
        setBusy(`read-${id}`);
        try {
            await fetch(`/api/notifications/${id}`, { method: "PATCH" });
            await load();
        } finally {
            setBusy(null);
        }
    };

    const deleteOne = async (id: string) => {
        if (!confirm("¿Borrar este aviso?")) return;
        setBusy(`del-${id}`);
        try {
            const res = await fetch(`/api/notifications/${id}`, { method: "DELETE" });
            if (res.ok) setItems((prev) => prev.filter((x) => x.id !== id));
            else await load();
        } finally {
            setBusy(null);
        }
    };

    const deleteAll = async () => {
        if (!confirm("¿Borrar todos los avisos? Esta acción no se puede deshacer.")) return;
        setBusy("del-all");
        try {
            const res = await fetch("/api/notifications", { method: "DELETE" });
            if (res.ok) setItems([]);
            else await load();
        } finally {
            setBusy(null);
        }
    };

    const unreadCount = items.filter((i) => !i.readAt).length;

    return (
        <div className="max-w-3xl mx-auto space-y-6 animate-in fade-in duration-500">
            <div className="flex flex-wrap items-end justify-between gap-3">
                <div>
                    <h1 className="text-3xl font-bold tracking-tight mb-2 font-display flex items-center gap-2" style={{ color: "var(--dd-ink)" }}>
                        <Bell className="w-7 h-7 text-sky-500" /> Avisos
                    </h1>
                    <p style={{ color: "var(--dd-muted)" }}>
                        Historial de alertas NOVA y fallos de tareas. Los leídos salen de la campana y quedan aquí.
                    </p>
                </div>
                <div className="flex flex-wrap gap-2">
                    {unreadCount > 0 && (
                        <button type="button" onClick={markAll} disabled={!!busy} className="dd-btn dd-btn-ghost">
                            <CheckCheck className="w-4 h-4" />
                            {busy === "mark-all" ? "…" : "Marcar todos leídos"}
                        </button>
                    )}
                    {items.length > 0 && (
                        <button
                            type="button"
                            onClick={deleteAll}
                            disabled={!!busy}
                            className="dd-btn dd-btn-ghost"
                            style={{ color: "var(--dd-danger)" }}
                        >
                            <Trash2 className="w-4 h-4" />
                            {busy === "del-all" ? "…" : "Borrar todos"}
                        </button>
                    )}
                </div>
            </div>

            {loading ? (
                <div className="glass-card rounded-2xl p-10 flex justify-center" style={{ color: "var(--dd-muted)" }}>
                    <Loader2 className="w-6 h-6 animate-spin" />
                </div>
            ) : items.length === 0 ? (
                <div className="glass-card rounded-2xl p-10 text-center" style={{ color: "var(--dd-muted)" }}>
                    Sin avisos.
                </div>
            ) : (
                <ul className="space-y-2">
                    {items.map((it) => (
                        <li
                            key={it.id}
                            className={`glass-card rounded-xl px-4 py-3 ${it.readAt ? "opacity-75" : ""}`}
                        >
                            <div className="flex justify-between gap-3">
                                <div className="min-w-0">
                                    <p className="text-[10px] uppercase tracking-widest font-bold" style={{ color: "var(--dd-muted)" }}>
                                        {it.readAt ? "Leído" : "Nuevo"} · {it.type}
                                        {it.server ? ` · ${it.server.name}` : ""}
                                    </p>
                                    <p className="font-medium mt-0.5" style={{ color: "var(--dd-ink)" }}>
                                        {it.title}
                                    </p>
                                    {it.body && (
                                        <p className="text-xs mt-1 whitespace-pre-wrap line-clamp-4" style={{ color: "var(--dd-muted)" }}>
                                            {it.body}
                                        </p>
                                    )}
                                </div>
                                <div className="text-right shrink-0 space-y-2">
                                    <p className="text-[10px]" style={{ color: "var(--dd-muted)" }}>
                                        {new Date(it.createdAt).toLocaleString("es-ES")}
                                    </p>
                                    <div className="flex flex-col items-end gap-1">
                                        {it.href && (
                                            <Link
                                                href={it.href}
                                                className="text-xs text-sky-500 font-semibold"
                                                onClick={() => {
                                                    if (!it.readAt) markOne(it.id);
                                                }}
                                            >
                                                Abrir
                                            </Link>
                                        )}
                                        {!it.readAt && (
                                            <button
                                                type="button"
                                                className="text-xs font-semibold text-sky-500 disabled:opacity-40"
                                                disabled={!!busy}
                                                onClick={() => markOne(it.id)}
                                            >
                                                {busy === `read-${it.id}` ? "…" : "Marcar leído"}
                                            </button>
                                        )}
                                        <button
                                            type="button"
                                            className="text-xs font-semibold disabled:opacity-40"
                                            style={{ color: "var(--dd-danger)" }}
                                            disabled={!!busy}
                                            onClick={() => deleteOne(it.id)}
                                        >
                                            {busy === `del-${it.id}` ? "…" : "Borrar"}
                                        </button>
                                    </div>
                                </div>
                            </div>
                        </li>
                    ))}
                </ul>
            )}
        </div>
    );
}
