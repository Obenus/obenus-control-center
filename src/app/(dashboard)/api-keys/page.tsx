"use client";

import { useCallback, useEffect, useState } from "react";
import { Copy, KeyRound, Loader2, Plus, Trash2 } from "lucide-react";

const READ_SCOPES = [
    "servers:read",
    "metrics:read",
    "audit:read",
    "export:read",
    "notifications:read",
    "inventory:read",
    "security:read",
] as const;

type KeyRow = {
    id: string;
    name: string;
    keyPrefix: string;
    scopes: string;
    lastUsedAt?: string | null;
    expiresAt?: string | null;
    revokedAt?: string | null;
    createdAt: string;
};

export default function ApiKeysPage() {
    const [keys, setKeys] = useState<KeyRow[]>([]);
    const [name, setName] = useState("");
    const [secretOnce, setSecretOnce] = useState<string | null>(null);
    const [loading, setLoading] = useState(true);
    const [busy, setBusy] = useState(false);
    const [err, setErr] = useState<string | null>(null);

    const load = useCallback(async () => {
        setLoading(true);
        const res = await fetch("/api/account/api-keys");
        const d = await res.json().catch(() => []);
        setKeys(Array.isArray(d) ? d : []);
        setLoading(false);
    }, []);

    useEffect(() => {
        load();
    }, [load]);

    const create = async (e: React.FormEvent) => {
        e.preventDefault();
        setBusy(true);
        setErr(null);
        setSecretOnce(null);
        const res = await fetch("/api/account/api-keys", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ name, scopes: [...READ_SCOPES] }),
        });
        const d = await res.json().catch(() => ({}));
        setBusy(false);
        if (!res.ok) {
            setErr(d.error || "Error");
            return;
        }
        setSecretOnce(d.secret);
        setName("");
        await load();
    };

    const revoke = async (id: string) => {
        if (!confirm("¿Revocar esta API key?")) return;
        await fetch(`/api/account/api-keys/${id}`, { method: "DELETE" });
        await load();
    };

    return (
        <div className="max-w-3xl mx-auto space-y-6 animate-in fade-in duration-500">
            <div>
                <h1 className="text-3xl font-bold tracking-tight text-white mb-2 font-display flex items-center gap-2">
                    <KeyRound className="w-7 h-7 text-sky-400" /> API keys
                </h1>
                <p className="text-slate-400">
                    Tokens de <strong className="text-slate-300 font-semibold">solo lectura</strong> (Bearer{" "}
                    <code className="text-sky-300">occ_…</code>) para automatizar métricas, auditoría, exports e informes de seguridad.
                    El informe diario solo existe si ese día hubo fallos.
                </p>
            </div>

            <form onSubmit={create} className="glass-card animated-border rounded-2xl p-6 space-y-4">
                <h2 className="font-display font-semibold text-white">Crear key</h2>
                {err && <p className="text-xs text-red-400">{err}</p>}
                {secretOnce && (
                    <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 space-y-2">
                        <p className="text-xs text-amber-200 font-bold uppercase tracking-widest">Copia ahora — no se volverá a mostrar</p>
                        <div className="flex gap-2 items-center">
                            <code className="flex-1 text-xs break-all text-white font-mono">{secretOnce}</code>
                            <button
                                type="button"
                                className="dd-btn dd-btn-ghost"
                                onClick={() => navigator.clipboard.writeText(secretOnce)}
                            >
                                <Copy className="w-3.5 h-3.5" />
                            </button>
                        </div>
                    </div>
                )}
                <div className="flex flex-wrap gap-3">
                    <input
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        required
                        maxLength={80}
                        placeholder="Nombre (p.ej. CI métricas)"
                        className="flex-1 min-w-[12rem] px-4 py-2.5 rounded-xl bg-black/40 border border-white/10 text-sm text-slate-200"
                    />
                    <button type="submit" disabled={busy} className="dd-btn dd-btn-primary disabled:opacity-50">
                        {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />}
                        Crear
                    </button>
                </div>
                <p className="text-[11px] text-slate-500">Scopes: {READ_SCOPES.join(", ")}</p>
            </form>

            <div className="glass-card rounded-2xl overflow-hidden">
                {loading ? (
                    <div className="p-10 flex justify-center">
                        <Loader2 className="w-6 h-6 animate-spin text-slate-400" />
                    </div>
                ) : (
                    <ul className="divide-y divide-white/5">
                        {keys.map((k) => (
                            <li key={k.id} className="px-4 py-3 flex items-center justify-between gap-3">
                                <div>
                                    <p className="text-white font-medium">
                                        {k.name}{" "}
                                        {k.revokedAt && <span className="text-red-400 text-xs font-bold">REVOCADA</span>}
                                    </p>
                                    <p className="text-xs text-slate-500 font-mono">
                                        {k.keyPrefix}… · creada {new Date(k.createdAt).toLocaleDateString("es-ES")}
                                        {k.lastUsedAt ? ` · usada ${new Date(k.lastUsedAt).toLocaleString("es-ES")}` : ""}
                                    </p>
                                </div>
                                {!k.revokedAt && (
                                    <button type="button" className="dd-btn dd-btn-danger text-xs" onClick={() => revoke(k.id)}>
                                        <Trash2 className="w-3.5 h-3.5" /> Revocar
                                    </button>
                                )}
                            </li>
                        ))}
                        {keys.length === 0 && <li className="px-4 py-10 text-center text-slate-500">Sin keys todavía</li>}
                    </ul>
                )}
            </div>
        </div>
    );
}
