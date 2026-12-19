"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Bell } from "lucide-react";

type Item = {
    id: string;
    title: string;
    body?: string | null;
    href?: string | null;
    readAt?: string | null;
    createdAt: string;
};

export default function NotificationsBell() {
    const [open, setOpen] = useState(false);
    const [items, setItems] = useState<Item[]>([]);
    const [unread, setUnread] = useState(0);

    const load = useCallback(async () => {
        try {
            // Solo no leídos en la campana; los leídos viven en /notifications (Avisos)
            const res = await fetch("/api/notifications?unread=1&limit=12");
            if (!res.ok) return;
            const d = await res.json();
            setItems(d.items || []);
            setUnread(d.unreadCount || 0);
        } catch {
            /* ignore */
        }
    }, []);

    useEffect(() => {
        load();
        const t = setInterval(load, 45_000);
        return () => clearInterval(t);
    }, [load]);

    const markAll = async () => {
        await fetch("/api/notifications/read-all", { method: "POST" });
        await load();
    };

    const markOne = async (id: string) => {
        await fetch(`/api/notifications/${id}`, { method: "PATCH" });
        await load();
    };

    return (
        <div className="relative">
            <button
                type="button"
                className="relative w-10 h-10 rounded-xl flex items-center justify-center border"
                style={{ borderColor: "var(--dd-border)", background: "var(--dd-bg-elev)" }}
                aria-label="Avisos"
                onClick={() => setOpen((o) => !o)}
            >
                <Bell className="w-4 h-4" />
                {unread > 0 && (
                    <span className="absolute -top-1 -right-1 min-w-[1.1rem] h-[1.1rem] px-1 rounded-full text-[9px] font-bold flex items-center justify-center text-white bg-sky-500">
                        {unread > 99 ? "99+" : unread}
                    </span>
                )}
            </button>
            {open && (
                <>
                    <button type="button" className="fixed inset-0 z-40" aria-label="Cerrar" onClick={() => setOpen(false)} />
                    <div
                        className="absolute right-0 mt-2 z-50 w-[min(22rem,calc(100vw-2rem))] rounded-2xl border shadow-2xl overflow-hidden"
                        style={{ background: "var(--dd-bg-elev)", borderColor: "var(--dd-border)" }}
                    >
                        <div className="flex items-center justify-between px-3 py-2 border-b" style={{ borderColor: "var(--dd-border)" }}>
                            <p className="text-xs font-bold uppercase tracking-wider" style={{ color: "var(--dd-muted)" }}>
                                Avisos nuevos
                            </p>
                            {items.length > 0 && (
                                <button type="button" className="text-[10px] font-semibold text-sky-500" onClick={markAll}>
                                    Marcar leídos
                                </button>
                            )}
                        </div>
                        <ul className="max-h-80 overflow-y-auto">
                            {items.length === 0 && (
                                <li className="px-4 py-6 text-sm text-center" style={{ color: "var(--dd-muted)" }}>
                                    No hay avisos nuevos
                                </li>
                            )}
                            {items.map((it) => (
                                <li key={it.id} className="border-b last:border-0" style={{ borderColor: "var(--dd-border)" }}>
                                    <Link
                                        href={it.href || "/notifications"}
                                        className="block px-3 py-2.5 hover:bg-black/5"
                                        onClick={() => {
                                            markOne(it.id);
                                            setOpen(false);
                                        }}
                                    >
                                        <p className="text-sm font-semibold">{it.title}</p>
                                        {it.body && (
                                            <p className="text-[11px] mt-0.5 line-clamp-2" style={{ color: "var(--dd-muted)" }}>
                                                {it.body}
                                            </p>
                                        )}
                                    </Link>
                                </li>
                            ))}
                        </ul>
                        <div className="px-3 py-2 border-t text-center" style={{ borderColor: "var(--dd-border)" }}>
                            <Link href="/notifications" className="text-xs font-semibold text-sky-500" onClick={() => setOpen(false)}>
                                Ver todos en Avisos
                            </Link>
                        </div>
                    </div>
                </>
            )}
        </div>
    );
}
