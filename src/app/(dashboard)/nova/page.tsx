"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
    Activity,
    AlertTriangle,
    CheckCircle2,
    Download,
    FileUp,
    Loader2,
    Radar,
    RefreshCw,
    Server,
    ShieldAlert,
    Upload,
} from "lucide-react";

type NovaRow = {
    serverId: string;
    name: string;
    hostname: string;
    ip: string;
    os: string;
    installStatus: string;
    installStatusLabel: string;
    installedVersion: string | null;
    installedSha256: string | null;
    officialVersion: string;
    officialSha256: string;
    lastCheckedAt: string | null;
    monitoringStatus: string;
    activeAlerts: number;
    alertsDetail?: Array<{ key: string; message?: string; count?: number; since?: string }>;
    lastRunAt?: string | null;
    lastError: string | null;
    locked: boolean;
    legacyDetected?: string[] | null;
    webHealth?: {
        present?: boolean;
        enabled?: boolean;
        domains?: number;
        incidents?: number;
        suspended?: boolean;
        durationMs?: number | null;
        avail24h?: number | null;
        coverage?: string;
        items?: Array<{ id: string; title?: string; domain?: string }>;
    } | null;
};

type PilotHold = {
    active: boolean;
    pilotServerName: string;
    version: string;
    holdUntil: string;
    reason: string;
};

type Summary = {
    total: number;
    installed: number;
    pendingInstall: number;
    pendingUpdate: number;
    errors: number;
    activeAlerts: number;
    lastGlobalCheck: string | null;
    officialVersion: string;
    officialSha256: string;
    officialSource?: string;
    officialUpdatedAt?: string | null;
};

const STATUS_STYLE: Record<string, string> = {
    INSTALLED: "bg-emerald-500/10 text-emerald-400 border-emerald-500/20",
    UPDATE_AVAILABLE: "bg-amber-500/10 text-amber-400 border-amber-500/20",
    NOT_INSTALLED: "bg-slate-500/10 text-slate-400 border-slate-500/20",
    INSTALLING: "bg-sky-500/10 text-sky-400 border-sky-500/20",
    UPDATING: "bg-sky-500/10 text-sky-400 border-sky-500/20",
    INSTALL_ERROR: "bg-red-500/10 text-red-400 border-red-500/20",
    CONNECTION_ERROR: "bg-red-500/10 text-red-400 border-red-500/20",
    UNKNOWN: "bg-slate-500/10 text-slate-500 border-slate-500/20",
};

/** Etiquetas cortas para caber en tabla sin scroll horizontal */
const STATUS_SHORT: Record<string, string> = {
    INSTALLED: "Actualizado",
    UPDATE_AVAILABLE: "Pend. update",
    NOT_INSTALLED: "Sin instalar",
    INSTALLING: "Instalando",
    UPDATING: "Actualizando",
    INSTALL_ERROR: "Error install",
    CONNECTION_ERROR: "Error SSH",
    UNKNOWN: "Desconocido",
};

function formatCheck(iso: string | null) {
    if (!iso) return "—";
    return new Date(iso).toLocaleString("es-ES", {
        timeZone: "Europe/Madrid",
        day: "2-digit",
        month: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
    });
}

export default function NovaPage() {
    const [rows, setRows] = useState<NovaRow[]>([]);
    const [summary, setSummary] = useState<Summary | null>(null);
    const [pilot, setPilot] = useState<PilotHold | null>(null);
    const [loading, setLoading] = useState(true);
    const [filter, setFilter] = useState("all");
    const [selected, setSelected] = useState<Set<string>>(new Set());
    const [busy, setBusy] = useState<string | null>(null);
    const [message, setMessage] = useState<string | null>(null);
    const [uploading, setUploading] = useState(false);
    const [expandedAlerts, setExpandedAlerts] = useState<string | null>(null);
    const fileRef = useRef<HTMLInputElement | null>(null);

    const load = useCallback(async () => {
        const res = await fetch("/api/nova");
        if (!res.ok) {
            setMessage(res.status === 403 ? "Solo administradores pueden gestionar NOVA" : "Error al cargar NOVA");
            setLoading(false);
            return;
        }
        const data = await res.json();
        setRows(data.servers || []);
        setSummary(data.summary || null);
        setPilot(data.pilot || null);
        setLoading(false);
    }, []);

    useEffect(() => {
        load();
        const t = setInterval(load, 8000);
        return () => clearInterval(t);
    }, [load]);

    const filtered = useMemo(() => {
        return rows.filter((r) => {
            if (filter === "all") return true;
            if (filter === "pending") return r.installStatus === "NOT_INSTALLED" || r.installStatus === "UNKNOWN";
            if (filter === "update") return r.installStatus === "UPDATE_AVAILABLE";
            if (filter === "errors") return r.installStatus === "INSTALL_ERROR" || r.installStatus === "CONNECTION_ERROR";
            if (filter === "ok") return r.installStatus === "INSTALLED";
            return true;
        });
    }, [rows, filter]);

    const toggle = (id: string) => {
        const next = new Set(selected);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        setSelected(next);
    };

    const runAction = async (action: string, serverIds?: string[]) => {
        setBusy(action);
        setMessage(null);
        const res = await fetch("/api/nova/actions", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                action,
                serverIds: serverIds || Array.from(selected),
                disableLegacy: action === "migrate",
            }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) setMessage(data.error || "No se pudo encolar la acción");
        else setMessage(`Acción «${action}» encolada correctamente`);
        setBusy(null);
        await load();
    };

    const uploadAgent = async (file: File | null) => {
        if (!file) return;
        setUploading(true);
        setMessage(null);
        const body = new FormData();
        body.append("file", file);
        body.append("refreshAfter", "true");
        const res = await fetch("/api/nova/agent", { method: "POST", body });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
            setMessage(data.error || "No se pudo subir el agente");
        } else {
            setMessage(data.message || `Versión ${data.version} publicada`);
            if (data.changed) {
                // Opcional: ofrecer despliegue
            }
        }
        setUploading(false);
        if (fileRef.current) fileRef.current.value = "";
        await load();
    };

    if (loading) {
        return (
            <div className="flex justify-center items-center h-[50vh]">
                <Loader2 className="w-8 h-8 animate-spin text-sky-400" />
            </div>
        );
    }

    return (
        <div className="max-w-[1600px] mx-auto space-y-8 animate-in fade-in duration-500">
            <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
                <div>
                    <h1 className="text-3xl font-bold tracking-tight text-white mb-2 font-display flex items-center gap-3">
                        <Radar className="w-8 h-8 text-sky-400" />
                        NOVA — Monitorización de servidores
                    </h1>
                    <p className="text-slate-400">
                        Gestión centralizada del agente autónomo. Versión oficial{" "}
                        <span className="text-sky-400 font-mono">{summary?.officialVersion}</span>
                        {" · "}
                        <span className="font-mono text-xs text-slate-500">{summary?.officialSha256?.slice(0, 12)}…</span>
                    </p>
                </div>
                <div className="flex flex-wrap gap-2">
                    <input
                        ref={fileRef}
                        type="file"
                        accept=".py,text/x-python,text/plain"
                        className="hidden"
                        onChange={(e) => uploadAgent(e.target.files?.[0] || null)}
                    />
                    <a
                        href="/api/nova/agent?download=1"
                        className="px-4 py-2 rounded-xl bg-white/5 border border-white/10 text-sm text-slate-200 hover:border-sky-500/40 flex items-center gap-2"
                        title={`Descargar agente oficial ${summary?.officialVersion || ""}`}
                    >
                        <Download className="w-4 h-4 text-sky-400" />
                        Descargar {summary?.officialVersion ? `v${summary.officialVersion}` : "agente"}
                    </a>
                    <button
                        type="button"
                        onClick={() => fileRef.current?.click()}
                        disabled={uploading || !!busy}
                        className="px-4 py-2 rounded-xl bg-emerald-600/80 border border-emerald-400/30 text-sm text-white hover:bg-emerald-500 flex items-center gap-2 disabled:opacity-50"
                        title="Publicar un nuevo obenus-nova.py como versión oficial"
                    >
                        <FileUp className={`w-4 h-4 ${uploading ? "animate-pulse" : ""}`} />
                        {uploading ? "Subiendo…" : "Subir nueva versión"}
                    </button>
                    <button
                        onClick={() => runAction("refresh_all")}
                        disabled={!!busy}
                        className="px-4 py-2 rounded-xl bg-white/5 border border-white/10 text-sm text-slate-200 hover:border-sky-500/40 flex items-center gap-2 disabled:opacity-50"
                    >
                        <RefreshCw className={`w-4 h-4 ${busy === "refresh_all" ? "animate-spin" : ""}`} />
                        Comprobar todos
                    </button>
                    <button
                        onClick={() => runAction("bulk_update")}
                        disabled={!!busy || Boolean(pilot?.active)}
                        title={pilot?.active ? pilot.reason : "Actualizar servidores pendientes"}
                        className="px-4 py-2 rounded-xl bg-indigo-600/80 border border-indigo-400/30 text-sm text-white hover:bg-indigo-500 flex items-center gap-2 disabled:opacity-50"
                    >
                        <Upload className="w-4 h-4" />
                        Actualización masiva
                    </button>
                    <Link
                        href="/settings#nova"
                        className="px-4 py-2 rounded-xl bg-slate-800 border border-slate-700 text-sm text-slate-200 hover:border-sky-500/40"
                    >
                        Configuración Telegram
                    </Link>
                </div>
            </div>

            {pilot?.active && (
                <div className="rounded-2xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-amber-100">
                    Piloto {pilot.version} en {pilot.pilotServerName}. El resto de servidores no se actualiza hasta completar la observación de 24 horas
                    {pilot.holdUntil ? ` (hasta ${new Date(pilot.holdUntil).toLocaleString("es-ES", { timeZone: "Europe/Madrid" })})` : ""}.
                </div>
            )}

            <div className="glass-card rounded-2xl px-4 py-3 text-xs text-slate-400 border border-white/5 flex flex-wrap gap-x-4 gap-y-1">
                <span>
                    Oficial: <span className="text-sky-300 font-mono">{summary?.officialVersion}</span>
                </span>
                <span className="font-mono text-slate-500">{summary?.officialSha256?.slice(0, 16)}…</span>
                <span>
                    Origen:{" "}
                    <span className="text-slate-300">
                        {summary?.officialSource === "database" ? "subida en NOVA" : "archivo del sistema"}
                    </span>
                </span>
                {summary?.officialUpdatedAt && (
                    <span>
                        Actualizado:{" "}
                        {new Date(summary.officialUpdatedAt).toLocaleString("es-ES", { timeZone: "Europe/Madrid" })}
                    </span>
                )}
            </div>

            {message && (
                <div className="glass-card rounded-2xl px-4 py-3 text-sm text-sky-200 border border-sky-500/20">
                    {message}
                </div>
            )}

            <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-7 gap-3">
                {[
                    { label: "Total", value: summary?.total ?? 0, icon: Server, color: "text-blue-400" },
                    { label: "Instalados", value: summary?.installed ?? 0, icon: CheckCircle2, color: "text-emerald-400" },
                    { label: "Pend. instalar", value: summary?.pendingInstall ?? 0, icon: Download, color: "text-slate-300" },
                    { label: "Pend. actualizar", value: summary?.pendingUpdate ?? 0, icon: Upload, color: "text-amber-400" },
                    { label: "Errores", value: summary?.errors ?? 0, icon: ShieldAlert, color: "text-red-400" },
                    { label: "Alertas activas", value: summary?.activeAlerts ?? 0, icon: AlertTriangle, color: "text-orange-400" },
                    { label: "Última check", value: summary?.lastGlobalCheck ? new Date(summary.lastGlobalCheck).toLocaleString("es-ES", { timeZone: "Europe/Madrid", hour: "2-digit", minute: "2-digit" }) : "—", icon: Activity, color: "text-sky-400" },
                ].map((s) => (
                    <div key={s.label} className="glass-card animated-border rounded-2xl p-4">
                        <div className="flex items-center justify-between mb-2">
                            <p className="text-[10px] uppercase tracking-widest text-slate-500 font-bold">{s.label}</p>
                            <s.icon className={`w-4 h-4 ${s.color}`} />
                        </div>
                        <p className="text-2xl font-display font-semibold text-white">{s.value}</p>
                    </div>
                ))}
            </div>

            <div className="flex flex-wrap items-center gap-2">
                {[
                    { id: "all", label: "Todos" },
                    { id: "ok", label: "Actualizados" },
                    { id: "pending", label: "Sin instalar" },
                    { id: "update", label: "Con actualización" },
                    { id: "errors", label: "Con errores" },
                ].map((f) => (
                    <button
                        key={f.id}
                        onClick={() => setFilter(f.id)}
                        className={`px-3 py-1.5 rounded-lg text-xs font-bold tracking-wide border ${
                            filter === f.id
                                ? "bg-sky-500/20 text-sky-300 border-sky-500/40"
                                : "bg-white/[0.02] text-slate-400 border-white/10 hover:border-white/20"
                        }`}
                    >
                        {f.label}
                    </button>
                ))}
                {selected.size > 0 && (
                    <div className="ml-auto flex gap-2">
                        <button
                            onClick={() => runAction("install", Array.from(selected))}
                            disabled={!!busy}
                            className="px-3 py-1.5 rounded-lg text-xs font-bold bg-emerald-500/20 text-emerald-300 border border-emerald-500/30"
                        >
                            Instalar ({selected.size})
                        </button>
                        <button
                            onClick={() => runAction("update", Array.from(selected))}
                            disabled={!!busy}
                            className="px-3 py-1.5 rounded-lg text-xs font-bold bg-indigo-500/20 text-indigo-300 border border-indigo-500/30"
                        >
                            Actualizar ({selected.size})
                        </button>
                        <button
                            onClick={() => runAction("refresh", Array.from(selected))}
                            disabled={!!busy}
                            className="px-3 py-1.5 rounded-lg text-xs font-bold bg-slate-500/20 text-slate-300 border border-slate-500/30"
                        >
                            Comprobar
                        </button>
                    </div>
                )}
            </div>

            <div className="glass-card animated-border rounded-3xl overflow-hidden">
                <table className="w-full table-fixed text-left border-collapse">
                    <colgroup>
                        <col className="w-[2.5%]" />
                        <col className="w-[22%]" />
                        <col className="w-[8%]" />
                        <col className="w-[14%]" />
                        <col className="w-[12%]" />
                        <col className="w-[10%]" />
                        <col className="w-[8%]" />
                        <col className="w-[6%]" />
                        <col className="w-[17.5%]" />
                    </colgroup>
                    <thead>
                        <tr className="border-b border-white/10 text-[10px] uppercase tracking-wider text-slate-500">
                            <th className="px-2 py-3"></th>
                            <th className="px-2 py-3 font-bold">Servidor</th>
                            <th className="px-2 py-3 font-bold">SO</th>
                            <th className="px-2 py-3 font-bold">Estado</th>
                            <th className="px-2 py-3 font-bold">Versión</th>
                            <th className="px-2 py-3 font-bold">Web</th>
                            <th className="px-2 py-3 font-bold">Check</th>
                            <th className="px-2 py-3 font-bold">Monitor</th>
                            <th className="px-2 py-3 font-bold">Alertas</th>
                            <th className="px-2 py-3 font-bold text-right">Acciones</th>
                        </tr>
                    </thead>
                    <tbody className="text-sm">
                        {filtered.length === 0 && (
                            <tr>
                                <td colSpan={10} className="py-16 text-center text-slate-600 text-xs uppercase tracking-widest">
                                    Sin servidores en este filtro
                                </td>
                            </tr>
                        )}
                        {filtered.map((r) => {
                            const statusLabel =
                                r.monitoringStatus === "legacy" && r.installStatus === "NOT_INSTALLED"
                                    ? "Legacy"
                                    : STATUS_SHORT[r.installStatus] || r.installStatusLabel;
                            const needsUpdate = r.installStatus === "UPDATE_AVAILABLE";
                            const shaTip = [
                                r.installedSha256 ? `SHA local: ${r.installedSha256}` : null,
                                r.officialSha256 ? `SHA oficial: ${r.officialSha256}` : null,
                            ]
                                .filter(Boolean)
                                .join("\n");
                            return (
                                <tr key={r.serverId} className="border-b border-white/5 hover:bg-white/[0.02]">
                                    <td className="px-2 py-2.5 align-middle">
                                        <input
                                            type="checkbox"
                                            checked={selected.has(r.serverId)}
                                            onChange={() => toggle(r.serverId)}
                                            className="rounded border-slate-600 bg-transparent"
                                        />
                                    </td>
                                    <td className="px-2 py-2.5 align-middle min-w-0">
                                        <div className="flex items-center gap-1.5 min-w-0">
                                            <Link
                                                href={`/servers/${r.serverId}`}
                                                className="font-semibold text-white hover:text-sky-300 truncate"
                                                title={r.name}
                                            >
                                                {r.name}
                                            </Link>
                                            {r.locked && (
                                                <span className="shrink-0 text-[9px] text-amber-400 font-bold">…</span>
                                            )}
                                        </div>
                                        <p
                                            className="text-[10px] text-slate-500 font-mono truncate"
                                            title={`${r.hostname} · ${r.ip}`}
                                        >
                                            {r.hostname}
                                            <span className="text-slate-600"> · </span>
                                            {r.ip}
                                        </p>
                                    </td>
                                    <td className="px-2 py-2.5 align-middle text-slate-400 uppercase text-[11px] truncate" title={r.os}>
                                        {r.os}
                                    </td>
                                    <td className="px-2 py-2.5 align-middle min-w-0">
                                        <span
                                            className={`inline-block max-w-full truncate px-1.5 py-0.5 text-[9px] uppercase font-bold tracking-wide rounded border ${STATUS_STYLE[r.installStatus] || STATUS_STYLE.UNKNOWN}`}
                                            title={r.installStatusLabel}
                                        >
                                            {statusLabel}
                                        </span>
                                        {r.lastError && (
                                            <p className="text-[9px] text-amber-400/90 mt-0.5 truncate" title={r.lastError}>
                                                {r.lastError}
                                            </p>
                                        )}
                                    </td>
                                    <td
                                        className="px-2 py-2.5 align-middle font-mono text-[11px] text-slate-300 whitespace-nowrap"
                                        title={shaTip || undefined}
                                    >
                                        {r.installedVersion || "—"}
                                        {needsUpdate && (
                                            <span className="text-amber-400"> → {r.officialVersion}</span>
                                        )}
                                    </td>
                                    <td className="px-2 py-2.5 align-middle text-[11px] text-slate-300">
                                        {r.webHealth?.present || r.webHealth?.enabled ? (
                                            <span title={(r.webHealth.items || []).map((item) => item.title || item.domain || item.id).join(" · ")}>
                                                {r.webHealth.enabled ? "Activo" : "Apagado"}
                                                {" · "}
                                                {r.webHealth.coverage || `${r.webHealth.domains ?? 0} dom.`}
                                                {r.webHealth.avail24h != null ? ` · ${r.webHealth.avail24h}%` : ""}
                                                {" · "}
                                                <span className={r.webHealth.incidents ? "text-amber-300" : "text-slate-400"}>
                                                    {r.webHealth.incidents ?? 0} inc.
                                                </span>
                                            </span>
                                        ) : (
                                            <span className="text-slate-600">—</span>
                                        )}
                                    </td>
                                    <td
                                        className="px-2 py-2.5 align-middle text-slate-500 text-[11px] whitespace-nowrap"
                                        title={
                                            r.lastCheckedAt
                                                ? new Date(r.lastCheckedAt).toLocaleString("es-ES", {
                                                      timeZone: "Europe/Madrid",
                                                  })
                                                : undefined
                                        }
                                    >
                                        {formatCheck(r.lastCheckedAt)}
                                    </td>
                                    <td className="px-2 py-2.5 align-middle text-[11px] uppercase tracking-wide text-slate-400 truncate" title={r.monitoringStatus}>
                                        {r.monitoringStatus}
                                        {r.monitoringStatus === "stale" && (
                                            <span className="block text-[9px] text-red-400 normal-case">sin latido</span>
                                        )}
                                    </td>
                                    <td className="px-2 py-2.5 align-middle text-white font-semibold text-sm">
                                        <button
                                            type="button"
                                            className="hover:text-sky-300"
                                            title="Ver alertas"
                                            onClick={() =>
                                                setExpandedAlerts(expandedAlerts === r.serverId ? null : r.serverId)
                                            }
                                        >
                                            {r.activeAlerts}
                                        </button>
                                        {expandedAlerts === r.serverId && (
                                            <div className="mt-1 text-[10px] font-normal text-slate-400 space-y-1 max-w-[14rem]">
                                                {(r.alertsDetail || []).length === 0 && <p>Sin detalle</p>}
                                                {(r.alertsDetail || []).slice(0, 5).map((a) => (
                                                    <p key={a.key} className="truncate text-amber-300/90" title={a.message}>
                                                        {a.message || a.key}
                                                    </p>
                                                ))}
                                            </div>
                                        )}
                                    </td>
                                    <td className="px-2 py-2.5 align-middle">
                                        <div className="flex justify-end gap-1">
                                            <button
                                                onClick={() => runAction("refresh", [r.serverId])}
                                                className="p-1.5 rounded bg-white/5 border border-white/10 text-slate-300 hover:border-sky-500/40"
                                                title="Comprobar"
                                            >
                                                <RefreshCw className="w-3.5 h-3.5" />
                                            </button>
                                            {r.installStatus === "NOT_INSTALLED" || r.installStatus === "UNKNOWN" ? (
                                                <button
                                                    onClick={() => runAction("install", [r.serverId])}
                                                    className="p-1.5 rounded bg-emerald-500/15 border border-emerald-500/30 text-emerald-300"
                                                    title="Instalar"
                                                >
                                                    <Download className="w-3.5 h-3.5" />
                                                </button>
                                            ) : (
                                                <button
                                                    onClick={() => runAction("update", [r.serverId])}
                                                    className="p-1.5 rounded bg-indigo-500/15 border border-indigo-500/30 text-indigo-300"
                                                    title="Actualizar"
                                                >
                                                    <Upload className="w-3.5 h-3.5" />
                                                </button>
                                            )}
                                            <button
                                                onClick={() => runAction("migrate", [r.serverId])}
                                                className="px-1.5 py-1 text-[9px] font-bold uppercase tracking-wide rounded bg-amber-500/10 border border-amber-500/20 text-amber-300"
                                                title="Migrar instalación antigua"
                                            >
                                                Mig
                                            </button>
                                        </div>
                                    </td>
                                </tr>
                            );
                        })}
                    </tbody>
                </table>
            </div>
        </div>
    );
}
