"use client";

import { useCallback, useEffect, useState } from "react";
import { Loader2, Radar, RefreshCw } from "lucide-react";
import { webHealthSupported } from "@/core/nova/webHealthConfig";

type Props = { serverId: string; isAdmin: boolean };

export default function NovaServerPanel({ serverId, isAdmin }: Props) {
    const [data, setData] = useState<any>(null);
    const [loading, setLoading] = useState(true);
    const [busy, setBusy] = useState<string | null>(null);
    const [msg, setMsg] = useState<string | null>(null);
    const [modules, setModules] = useState({ linux: true, docker: false, plesk: false, s3: false });
    const [thresholds, setThresholds] = useState({
        processIgnore: "" as string,
        processCriticalPct: 65,
        processHighPct: 50,
        processGrowthPct: 15,
        loadPerCpuThreshold: 1.5,
    });
    const [webDirty, setWebDirty] = useState(false);
    const [webForm, setWebForm] = useState({
        enabled: false,
        wordpressEnabled: false,
        httpFallback: false,
        minSeverity: "medium",
        httpIntervalSeconds: 300,
        logIntervalSeconds: 60,
        discoverIntervalSeconds: 3600,
        httpFailConfirm: 2,
        httpRecoverConfirm: 2,
        phpWarnThreshold: 20,
        remindSeconds: 3600,
        maxDomains: 0,
        authOkDomains: "",
        excludeDomains: "",
    });

    const load = useCallback(async (opts?: { refreshVersions?: boolean }) => {
        const qs = opts?.refreshVersions ? "?refreshVersions=1" : "";
        const res = await fetch(`/api/nova/servers/${serverId}${qs}`);
        if (res.ok) {
            const json = await res.json();
            setData(json);
            if (json.agent?.modules) setModules(json.agent.modules);
            const th = json.agent?.thresholds || {};
            setThresholds({
                processIgnore: Array.isArray(th.processIgnore) ? th.processIgnore.join(", ") : "",
                processCriticalPct: Number(th.processCriticalPct) || 65,
                processHighPct: Number(th.processHighPct) || 50,
                processGrowthPct: Number(th.processGrowthPct) || 15,
                loadPerCpuThreshold: Number(th.loadPerCpuThreshold) || 1.5,
            });
            const cfg = json.agent?.webHealth?.config;
            if (cfg && !webDirty) {
                setWebForm({
                    enabled: Boolean(cfg.enabled),
                    wordpressEnabled: Boolean(cfg.wordpressEnabled),
                    httpFallback: Boolean(cfg.httpFallback),
                    minSeverity: cfg.minSeverity || "medium",
                    httpIntervalSeconds: Number(cfg.httpIntervalSeconds) || 300,
                    logIntervalSeconds: Number(cfg.logIntervalSeconds) || 60,
                    discoverIntervalSeconds: Number(cfg.discoverIntervalSeconds) || 3600,
                    httpFailConfirm: Number(cfg.httpFailConfirm) || 2,
                    httpRecoverConfirm: Number(cfg.httpRecoverConfirm) || 2,
                    phpWarnThreshold: Number(cfg.phpWarnThreshold) || 20,
                    remindSeconds: Number.isFinite(Number(cfg.remindSeconds)) ? Number(cfg.remindSeconds) : 3600,
                    maxDomains: Number.isFinite(Number(cfg.maxDomains)) ? Number(cfg.maxDomains) : 0,
                    authOkDomains: Array.isArray(cfg.authOkDomains) ? cfg.authOkDomains.join(", ") : "",
                    excludeDomains: Array.isArray(cfg.excludeDomains) ? cfg.excludeDomains.join(", ") : "",
                });
            }
        }
        setLoading(false);
    }, [serverId, webDirty]);

    useEffect(() => {
        load();
        const t = setInterval(load, 6000);
        return () => clearInterval(t);
    }, [load]);

    const action = async (name: string) => {
        if (!isAdmin) return;
        if (name === "repair_private_tmp") {
            const ok = window.confirm(
                "Reparar PrivateTmp en este servidor?\n\n" +
                    "• Solo reinicia unidades con tmp privado roto (confirmado).\n" +
                    "• No toca SSH, red, dbus ni firewall (denylist).\n" +
                    "• No es automático: solo este clic.\n" +
                    "• Requiere NOVA ≥ 1.4.1."
            );
            if (!ok) return;
        }
        setBusy(name);
        setMsg(null);
        const res = await fetch("/api/nova/actions", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action: name, serverId, disableLegacy: name === "migrate" }),
        });
        setMsg(
            res.ok
                ? name === "repair_private_tmp"
                    ? "Reparación PrivateTmp encolada"
                    : `Acción ${name} encolada`
                : "Error al encolar"
        );
        setBusy(null);
        await load();
    };

    const saveModules = async () => {
        if (!isAdmin) return;
        setBusy("modules");
        await fetch(`/api/nova/servers/${serverId}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                modules,
                thresholds: {
                    processIgnore: thresholds.processIgnore
                        .split(/[,;\s]+/)
                        .map((x) => x.trim())
                        .filter(Boolean),
                    processCriticalPct: Number(thresholds.processCriticalPct),
                    processHighPct: Number(thresholds.processHighPct),
                    processGrowthPct: Number(thresholds.processGrowthPct),
                    loadPerCpuThreshold: Number(thresholds.loadPerCpuThreshold),
                },
            }),
        });
        setMsg("Módulos/umbrales guardados y sincronización encolada");
        setBusy(null);
        await load();
    };

    const saveWebHealth = async () => {
        if (!isAdmin) return;
        setBusy("webhealth");
        setMsg(null);
        const res = await fetch(`/api/nova/servers/${serverId}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                webHealth: {
                    ...webForm,
                    authOkDomains: webForm.authOkDomains,
                    excludeDomains: webForm.excludeDomains,
                },
            }),
        });
        const json = await res.json().catch(() => ({}));
        setMsg(res.ok ? "Opciones de Web Health guardadas y sincronización encolada" : json.error || "No se pudo guardar Web Health");
        if (res.ok) setWebDirty(false);
        setBusy(null);
        await load();
    };

    const dockerAppAction = async (
        action:
            | "dry-run"
            | "apply"
            | "setup-compose"
            | "enable-compose-auto"
            | "disable-compose-auto",
        app: { app: string; profile: string; container?: string }
    ) => {
        if (!isAdmin) return;
        if (action === "apply" || action === "enable-compose-auto") {
            const ok = window.confirm(
                action === "apply"
                    ? `Actualizar ${app.app} (${app.profile})?\n\n` +
                          "• Backup previo de datos/DB si aplica\n" +
                          "• Health-check post-update\n" +
                          "• Rollback automático si falla\n" +
                          "• Aviso Telegram OK/FAIL"
                    : `Activar auto-update compose de ${app.app} vía OCC?\n\n` +
                          "• Requiere layout canónico /opt/.../compose.yaml\n" +
                          "• Se DESACTIVA el cron local del servidor\n" +
                          `• Retardo de ESTA app: ${appDelay(app.app)}d\n` +
                          "• OCC lanza updates a las 04:45 UTC"
            );
            if (!ok) return;
        }
        setBusy(`docker-${action}-${app.app}`);
        setMsg(null);
        const res = await fetch("/api/nova/docker-apps", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                serverId,
                action,
                app: app.app,
                profile: app.profile,
                container: app.container,
                delayDays: appDelay(app.app),
            }),
        });
        setMsg(res.ok ? `Acción Docker «${action}» encolada` : "Error al encolar Docker app");
        setBusy(null);
        await load();
    };

    const appCfg = (appName: string) => data?.dockerAutoUpdates?.[appName] || {};

    const appDelay = (appName: string) =>
        Number(appCfg(appName).delayDays) || Number(data?.dockerAutoUpdates?.delayDays) || 3;

    const toggleDockerAuto = async (
        app: { app: string; profile: string; container?: string },
        enable: boolean
    ) => {
        if (!isAdmin) return;
        const delay = appDelay(app.app);
        if (enable) {
            const ok = window.confirm(
                `Activar auto-update de ${app.app} (${app.profile}) vía OCC?\n\n` +
                    `• Cron OCC 04:45 UTC\n` +
                    `• Retardo de ESTA app: ${delay} día(s)\n` +
                    "• Backup + health-check + rollback\n" +
                    "• Desactiva cron/scripts locales\n" +
                    "• Telegram OK / pendiente / FAIL"
            );
            if (!ok) return;
        }
        setBusy(`docker-auto-${app.app}`);
        setMsg(null);
        const useComposeManager =
            app.profile === "compose" && ["fleet", "n8n", "rustdesk"].includes(app.app);
        const action = useComposeManager
            ? enable
                ? "enable-compose-auto"
                : "disable-compose-auto"
            : enable
              ? "enable-docker-auto"
              : "disable-docker-auto";
        const res = await fetch("/api/nova/docker-apps", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                serverId,
                action,
                app: app.app,
                profile: app.profile,
                container: app.container,
                delayDays: delay,
            }),
        });
        setMsg(
            res.ok
                ? enable
                    ? `Auto-update ${app.app} ON (retardo ${delay}d)`
                    : `Auto-update ${app.app} OFF`
                : "Error al cambiar auto-update"
        );
        setBusy(null);
        await load();
    };

    const saveAppDelayDays = async (app: { app: string; profile: string; container?: string }) => {
        if (!isAdmin) return;
        const raw = window.prompt(
            `Retardo para ${app.app} en este servidor (días, 1–30)`,
            String(appDelay(app.app))
        );
        if (raw === null) return;
        const delayDays = Number(raw);
        if (!Number.isFinite(delayDays) || delayDays < 1 || delayDays > 30) {
            setMsg("Retardo inválido (1–30)");
            return;
        }
        setBusy(`delay-${app.app}`);
        setMsg(null);
        const res = await fetch("/api/nova/docker-apps", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                serverId,
                action: "set-delay",
                app: app.app,
                profile: app.profile,
                container: app.container,
                delayDays,
            }),
        });
        setMsg(res.ok ? `Retardo ${app.app}: ${delayDays}d` : "Error al guardar retardo");
        setBusy(null);
        await load();
    };

    const muteAlert = async (key: string, minutes: number) => {
        if (!isAdmin) return;
        setBusy(`mute-${key}`);
        const res = await fetch(`/api/nova/servers/${serverId}/mute`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ key, minutes }),
        });
        setMsg(res.ok ? `Silenciada ${key} (${minutes} min)` : "Error al silenciar");
        setBusy(null);
        await load();
    };

    const ackAlert = async (key: string) => {
        if (!isAdmin) return;
        setBusy(`ack-${key}`);
        const res = await fetch(`/api/nova/servers/${serverId}/ack`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ key }),
        });
        setMsg(res.ok ? `Ack ${key}` : "Error al acusar");
        setBusy(null);
        await load();
    };

    if (loading) {
        return (
            <div className="glassmorphism rounded-2xl p-8 flex justify-center">
                <Loader2 className="w-6 h-6 animate-spin text-sky-400" />
            </div>
        );
    }

    const agent = data?.agent;
    const webSupported = webHealthSupported(agent?.installedVersion);
    const hasPrivateTmpAlerts = (agent?.alertsDetail || []).some(
        (al: { key?: string }) => String(al?.key || "").startsWith("private_tmp_")
    );

    return (
        <div className="glassmorphism rounded-2xl border border-white/5 shadow-2xl overflow-hidden">
            <div className="p-6 border-b border-white/5 bg-black/20 flex items-center justify-between">
                <h2 className="text-lg font-semibold text-white flex items-center gap-2">
                    <Radar className="w-5 h-5 text-sky-400" /> NOVA
                </h2>
                <button
                    onClick={() => action("refresh")}
                    disabled={!isAdmin || !!busy}
                    className="text-xs px-3 py-1.5 rounded-lg bg-white/5 border border-white/10 text-slate-300 flex items-center gap-1 disabled:opacity-40"
                >
                    <RefreshCw className={`w-3.5 h-3.5 ${busy === "refresh" ? "animate-spin" : ""}`} />
                    Comprobar
                </button>
            </div>

            <div className="p-6 space-y-6">
                {msg && <p className="text-xs text-sky-300 bg-sky-500/10 border border-sky-500/20 rounded-lg px-3 py-2">{msg}</p>}

                <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-sm">
                    <div className="bg-black/30 rounded-xl p-3 border border-white/5">
                        <p className="text-[10px] uppercase text-slate-500 mb-1">Estado</p>
                        <p className="text-white font-medium">{agent?.installStatusLabel || "Sin datos"}</p>
                    </div>
                    <div className="bg-black/30 rounded-xl p-3 border border-white/5">
                        <p className="text-[10px] uppercase text-slate-500 mb-1">Versión</p>
                        <p className="text-white font-mono text-xs">{agent?.installedVersion || "—"} / {data?.officialVersion}</p>
                    </div>
                    <div className="bg-black/30 rounded-xl p-3 border border-white/5">
                        <p className="text-[10px] uppercase text-slate-500 mb-1">SHA-256</p>
                        <p className="text-slate-300 font-mono text-[10px] truncate" title={agent?.installedSha256 || ""}>
                            {agent?.installedSha256 ? `${agent.installedSha256.slice(0, 16)}…` : "—"}
                        </p>
                    </div>
                    <div className="bg-black/30 rounded-xl p-3 border border-white/5">
                        <p className="text-[10px] uppercase text-slate-500 mb-1">Alertas</p>
                        <p className="text-white font-semibold">{agent?.activeAlerts ?? 0}</p>
                    </div>
                </div>

                {agent?.lastError && (
                    <p className="text-xs text-red-400 bg-red-500/10 border border-red-500/20 rounded-lg px-3 py-2">{agent.lastError}</p>
                )}

                {data?.pilot?.active && (
                    <p className="text-xs text-amber-100 bg-amber-500/10 border border-amber-500/20 rounded-lg px-3 py-2">
                        Piloto {data.pilot.version} en {data.pilot.pilotServerName}. Esta ficha puede actualizarse solo si es el servidor piloto.
                    </p>
                )}

                <div className="rounded-xl border border-white/5 bg-black/20 p-3 space-y-3">
                    <p className="text-[10px] uppercase tracking-widest text-slate-500 font-bold">Web Health</p>
                    {webSupported || agent?.webHealth?.present || agent?.webHealth?.enabled || agent?.webHealth?.config ? (
                        <>
                            <div className="grid grid-cols-2 md:grid-cols-4 gap-2 text-xs">
                                <div className="rounded-lg border border-white/5 px-3 py-2">
                                    <p className="text-[10px] uppercase text-slate-500">Estado</p>
                                    <p className="text-white">{agent?.webHealth?.enabled ? "Activo" : "Desactivado"}{agent?.webHealth?.suspended ? " · pausa" : ""}</p>
                                </div>
                                <div className="rounded-lg border border-white/5 px-3 py-2">
                                    <p className="text-[10px] uppercase text-slate-500">Cobertura</p>
                                    <p className="text-white">{agent?.webHealth?.coverage || `${agent?.webHealth?.monitored ?? 0}/${agent?.webHealth?.domains ?? 0}`}</p>
                                    <p className="text-[10px] text-slate-500">{agent?.webHealth?.skipped ?? 0} omitidos</p>
                                </div>
                                <div className="rounded-lg border border-white/5 px-3 py-2">
                                    <p className="text-[10px] uppercase text-slate-500">Muestras OK</p>
                                    <p className="text-white">{agent?.webHealth?.avail24h != null ? `${agent?.webHealth?.avail24h}% / 24h` : "sin datos"}</p>
                                    <p className="text-[10px] text-slate-500">{agent?.webHealth?.avail7d != null ? `${agent?.webHealth?.avail7d}% / 7d` : "7d sin datos"}</p>
                                </div>
                                <div className="rounded-lg border border-white/5 px-3 py-2">
                                    <p className="text-[10px] uppercase text-slate-500">Incidencias</p>
                                    <p className="text-white">{agent?.webHealth?.incidents ?? 0}{agent?.webHealth?.durationMs != null ? ` · ${agent?.webHealth?.durationMs} ms` : ""}</p>
                                </div>
                            </div>
                            {!agent?.webHealth?.domainRows?.length && (
                                <p className="text-xs text-slate-500">Pulsa Comprobar para cargar los dominios y las muestras de este servidor.</p>
                            )}
                            {(agent?.webHealth?.domainRows || []).length > 0 && (
                                <div className="max-h-56 overflow-y-auto border border-white/5 rounded-lg">
                                    <table className="w-full text-[11px]">
                                        <thead className="text-slate-500 uppercase">
                                            <tr>
                                                <th className="text-left px-2 py-1.5 font-bold">Dominio</th>
                                                <th className="text-left px-2 py-1.5 font-bold">HTTP</th>
                                                <th className="text-left px-2 py-1.5 font-bold">Detalle</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {(agent?.webHealth?.domainRows || []).map((row: any) => (
                                                <tr key={row.name} className="border-t border-white/5">
                                                    <td className="px-2 py-1.5 text-slate-200">
                                                        {row.name}
                                                        {row.wordpress ? <span className="text-slate-500"> · WP</span> : null}
                                                        {row.php ? <span className="text-slate-500"> · PHP {row.php}</span> : null}
                                                    </td>
                                                    <td className={`px-2 py-1.5 ${row.ok === false ? "text-amber-300" : "text-slate-300"}`}>
                                                        {!row.monitor ? "omitido" : row.ok === true ? `OK ${row.status || ""}` : row.ok === false ? `Fallo ${row.status || ""}` : "sin muestra"}
                                                    </td>
                                                    <td className="px-2 py-1.5 text-slate-500 truncate max-w-[12rem]" title={row.error || row.skipReason || ""}>
                                                        {row.monitor ? (row.error || (row.ms != null ? `${row.ms} ms` : "—")) : (row.skipReason || "no monitorizado")}
                                                    </td>
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>
                            )}
                            {(agent?.webHealth?.items || []).length > 0 && (
                                <div className="space-y-1">
                                    {(agent?.webHealth?.items || []).map((item: any) => (
                                        <p key={item.id} className="text-xs text-amber-200">
                                            {item.title || item.id}
                                            {item.domain ? ` · ${item.domain}` : ""}
                                        </p>
                                    ))}
                                </div>
                            )}
                            {(agent?.webHealth?.history || []).length > 0 && (
                                <div className="space-y-1">
                                    <p className="text-[10px] uppercase text-slate-500">Últimas resueltas</p>
                                    {(agent?.webHealth?.history || []).map((item: any) => (
                                        <p key={`${item.id}-${item.resolvedAt || ""}`} className="text-xs text-slate-400">
                                            {item.title || item.id}
                                            {item.domain ? ` · ${item.domain}` : ""}
                                        </p>
                                    ))}
                                </div>
                            )}
                            {isAdmin && webSupported && agent?.webHealth?.config && (
                                <div className="space-y-2 pt-1">
                                    <p className="text-[10px] uppercase tracking-widest text-slate-500 font-bold">Opciones de este servidor</p>
                                    <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
                                        {[
                                            ["enabled", "Activar Web Health"],
                                            ["wordpressEnabled", "Auditoría WordPress"],
                                            ["httpFallback", "Permitir HTTP si falla HTTPS"],
                                        ].map(([key, label]) => (
                                            <label key={key} className="flex items-center gap-2 text-xs text-slate-300 bg-white/[0.02] border border-white/5 rounded-lg px-3 py-2">
                                                <input
                                                    type="checkbox"
                                                    checked={Boolean((webForm as any)[key])}
                                                    onChange={(e) => {
                                                        setWebDirty(true);
                                                        setWebForm({ ...webForm, [key]: e.target.checked });
                                                    }}
                                                />
                                                {label}
                                            </label>
                                        ))}
                                    </div>
                                    <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
                                        <label className="text-[10px] text-slate-500">
                                            Severidad mínima
                                            <select
                                                value={webForm.minSeverity}
                                                onChange={(e) => {
                                                    setWebDirty(true);
                                                    setWebForm({ ...webForm, minSeverity: e.target.value });
                                                }}
                                                className="mt-1 w-full bg-black/40 border border-white/10 rounded-lg px-2 py-1.5 text-xs text-slate-200"
                                            >
                                                <option value="info">Informativo</option>
                                                <option value="medium">Medio</option>
                                                <option value="high">Alto</option>
                                                <option value="critical">Crítico</option>
                                            </select>
                                        </label>
                                        {(
                                            [
                                                ["httpIntervalSeconds", "HTTP cada s"],
                                                ["logIntervalSeconds", "Logs cada s"],
                                                ["discoverIntervalSeconds", "Descubrir cada s"],
                                                ["httpFailConfirm", "Fallos para abrir"],
                                                ["httpRecoverConfirm", "OK para recuperar"],
                                                ["phpWarnThreshold", "Umbral avisos PHP"],
                                                ["remindSeconds", "Recordatorio s"],
                                                ["maxDomains", "Máx. dominios (0 = todos)"],
                                            ] as const
                                        ).map(([key, label]) => (
                                            <label key={key} className="text-[10px] text-slate-500">
                                                {label}
                                                <input
                                                    type="number"
                                                    value={(webForm as any)[key]}
                                                    onChange={(e) => {
                                                        setWebDirty(true);
                                                        setWebForm({ ...webForm, [key]: e.target.value });
                                                    }}
                                                    className="mt-1 w-full bg-black/40 border border-white/10 rounded-lg px-2 py-1.5 text-xs text-slate-200 font-mono"
                                                />
                                            </label>
                                        ))}
                                    </div>
                                    <label className="text-[10px] text-slate-500 block">
                                        Dominios con 401/403 esperado
                                        <input
                                            value={webForm.authOkDomains}
                                            onChange={(e) => {
                                                setWebDirty(true);
                                                setWebForm({ ...webForm, authOkDomains: e.target.value });
                                            }}
                                            placeholder="non.ejemplo.es"
                                            className="mt-1 w-full bg-black/40 border border-white/10 rounded-lg px-2 py-1.5 text-xs text-slate-200 font-mono"
                                        />
                                    </label>
                                    <label className="text-[10px] text-slate-500 block">
                                        Dominios excluidos
                                        <input
                                            value={webForm.excludeDomains}
                                            onChange={(e) => {
                                                setWebDirty(true);
                                                setWebForm({ ...webForm, excludeDomains: e.target.value });
                                            }}
                                            className="mt-1 w-full bg-black/40 border border-white/10 rounded-lg px-2 py-1.5 text-xs text-slate-200 font-mono"
                                        />
                                    </label>
                                    <button
                                        onClick={saveWebHealth}
                                        disabled={!!busy || agent?.locked}
                                        className="px-4 py-2 text-xs font-bold rounded-lg bg-sky-500/20 border border-sky-500/30 text-sky-300 disabled:opacity-40"
                                    >
                                        {busy === "webhealth" ? "Guardando…" : "Guardar opciones de Web Health"}
                                    </button>
                                    <p className="text-[10px] text-slate-500">Los cambios se aplican solo a este servidor. El resto de la flota no se modifica.</p>
                                </div>
                            )}
                            {isAdmin && webSupported && !agent?.webHealth?.config && (
                                <p className="text-xs text-slate-500">Pulsa Comprobar para cargar las opciones actuales de Web Health antes de guardar.</p>
                            )}
                        </>
                    ) : (
                        <p className="text-xs text-slate-500">Este agente no incluye Web Health. Hace falta Nova 1.5 o superior.</p>
                    )}
                </div>

                {isAdmin && (
                    <div className="flex flex-wrap gap-2">
                        {[
                            ["install", "Instalar"],
                            ["update", "Actualizar"],
                            ["reinstall", "Reinstalar"],
                            ["migrate", "Migrar legacy"],
                            ["diagnose", "Diagnóstico"],
                            ["test_telegram", "Probar Telegram"],
                        ].map(([id, label]) => (
                            <button
                                key={id}
                                onClick={() => action(id)}
                                disabled={!!busy || agent?.locked || (Boolean(data?.pilot?.active) && data?.name !== data?.pilot?.pilotServerName && ["install", "update", "reinstall", "migrate"].includes(id))}
                                className="px-3 py-2 text-xs font-bold rounded-lg bg-slate-900/60 border border-slate-700 text-slate-200 hover:border-sky-500/40 disabled:opacity-40"
                            >
                                {busy === id ? "…" : label}
                            </button>
                        ))}
                        <button
                            onClick={() => action("repair_private_tmp")}
                            disabled={!!busy || agent?.locked}
                            title="Reinicia solo servicios con PrivateTmp roto (manual, con confirmación)"
                            className={`px-3 py-2 text-xs font-bold rounded-lg border disabled:opacity-40 ${
                                hasPrivateTmpAlerts
                                    ? "bg-amber-500/15 border-amber-500/40 text-amber-200 hover:border-amber-400/70"
                                    : "bg-slate-900/60 border-slate-700 text-slate-200 hover:border-sky-500/40"
                            }`}
                        >
                            {busy === "repair_private_tmp" ? "…" : "Reparar PrivateTmp"}
                        </button>
                    </div>
                )}

                {isAdmin && (
                    <div className="space-y-3">
                        <div className="flex items-center justify-between gap-2">
                            <p className="text-[10px] uppercase tracking-widest text-slate-500 font-bold">
                                Apps Docker — versiones y retardo
                            </p>
                            <button
                                type="button"
                                disabled={!!busy}
                                onClick={async () => {
                                    setBusy("refresh-versions");
                                    setMsg(null);
                                    await load({ refreshVersions: true });
                                    setBusy(null);
                                    setMsg("Versiones actualizadas");
                                }}
                                className="px-2 py-1 rounded border border-slate-700 bg-slate-900/60 text-[10px] text-slate-300 disabled:opacity-40"
                                title="Consultar de nuevo GitHub (cache 30 min)"
                            >
                                {busy === "refresh-versions" ? "…" : "Refrescar versiones"}
                            </button>
                        </div>
                        {(agent?.dockerApps || []).length === 0 ? (
                            <p className="text-xs text-slate-600">
                                Ninguna detectada. Pulsa «Comprobar» tras un refresh.
                                {agent?.updatesManagerPresent ? " Gestor obenus-updates presente." : ""}
                            </p>
                        ) : (
                            <div className="space-y-2">
                                {(agent?.dockerApps || []).map((app: any) => {
                                    const enabled = Boolean(appCfg(app.app).enabled);
                                    const delay = appDelay(app.app);
                                    const vi = app.versionInfo || {};
                                    const installed = vi.installed || app.version || "—";
                                    const available = vi.available || "—";
                                    const statusLabel =
                                        vi.status === "up_to_date"
                                            ? "Al día"
                                            : vi.status === "update_ready"
                                              ? "Actualización lista"
                                              : vi.status === "waiting_delay"
                                                ? vi.daysUntilEligible != null
                                                    ? `En retardo (~${vi.daysUntilEligible}d)`
                                                    : "En retardo"
                                                : vi.status === "pending_digest"
                                                  ? "Nueva imagen pendiente"
                                                  : vi.message || "Sin datos";
                                    const statusClass =
                                        vi.status === "up_to_date"
                                            ? "text-emerald-300"
                                            : vi.status === "update_ready"
                                              ? "text-amber-200"
                                              : vi.status === "waiting_delay" || vi.status === "pending_digest"
                                                ? "text-sky-300"
                                                : "text-slate-500";
                                    const canAuto =
                                        app.autoUpdateEligible !== false &&
                                        ["n8n", "fleet", "glpi", "kuma", "nextcloud"].includes(app.app) &&
                                        (app.profile === "docker-run" ||
                                            app.profile === "compose" ||
                                            app.profile === "host-script");
                                    const showManual =
                                        canAuto &&
                                        (app.profile === "docker-run" ||
                                            app.profile === "host-script" ||
                                            app.app === "glpi");
                                    const showComposeSetup =
                                        app.profile === "compose" &&
                                        ["fleet", "n8n", "rustdesk"].includes(app.app);
                                    return (
                                    <div
                                        key={`${app.app}-${app.profile}-${app.container || app.composePath || app.hostScript || ""}`}
                                        className="text-xs border border-white/5 rounded-lg px-3 py-2 bg-black/20 space-y-2"
                                    >
                                        <div className="flex flex-wrap items-center justify-between gap-2">
                                            <p className="text-white font-medium">
                                                {app.app}{" "}
                                                <span className="text-slate-500 font-normal">
                                                    · {app.profile}
                                                    {app.container ? ` · ${app.container}` : ""}
                                                </span>
                                            </p>
                                            <span className="text-[10px] text-slate-500 font-mono truncate max-w-[50%]">
                                                {app.image || app.composePath || app.hostScript || ""}
                                            </span>
                                        </div>
                                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-x-3 gap-y-1 text-[11px]">
                                            <div>
                                                <span className="text-slate-500">Instalada </span>
                                                <span className="text-white font-mono">{installed}</span>
                                            </div>
                                            <div>
                                                <span className="text-slate-500">Disponible </span>
                                                <span className="text-white font-mono">{available}</span>
                                            </div>
                                            <div className="sm:col-span-2">
                                                <span className="text-slate-500">Estado </span>
                                                <span className={statusClass}>{statusLabel}</span>
                                                {vi.eligible && vi.status === "update_ready" ? (
                                                    <span className="text-slate-500"> → {vi.eligible}</span>
                                                ) : null}
                                            </div>
                                        </div>
                                        {app.notes && <p className="text-slate-500">{app.notes}</p>}
                                        <div className="flex flex-wrap gap-2">
                                            {canAuto && (
                                                <button
                                                    type="button"
                                                    disabled={!!busy}
                                                    onClick={() => saveAppDelayDays(app)}
                                                    className="px-2 py-1 rounded border border-slate-700 bg-slate-900/60 text-[10px] text-slate-300 disabled:opacity-40"
                                                    title="Retardo independiente para esta app en este servidor"
                                                >
                                                    {busy === `delay-${app.app}` ? "…" : `Retardo: ${delay}d`}
                                                </button>
                                            )}
                                            {showManual && (
                                                <>
                                                    <button
                                                        disabled={!!busy || agent?.locked}
                                                        onClick={() => dockerAppAction("dry-run", app)}
                                                        className="px-2 py-1 rounded bg-slate-900/60 border border-slate-700 text-[10px] text-slate-200 disabled:opacity-40"
                                                    >
                                                        {busy === `docker-dry-run-${app.app}` ? "…" : "Dry-run update"}
                                                    </button>
                                                    <button
                                                        disabled={!!busy || agent?.locked}
                                                        onClick={() => dockerAppAction("apply", app)}
                                                        className="px-2 py-1 rounded bg-emerald-500/10 border border-emerald-500/30 text-[10px] text-emerald-200 disabled:opacity-40"
                                                    >
                                                        {busy === `docker-apply-${app.app}` ? "…" : "Actualizar (backup+rollback)"}
                                                    </button>
                                                </>
                                            )}
                                            {canAuto && (
                                                    <button
                                                        disabled={!!busy}
                                                        onClick={() => toggleDockerAuto(app, !enabled)}
                                                        className={`px-2 py-1 rounded border text-[10px] disabled:opacity-40 ${
                                                            enabled
                                                                ? "bg-amber-500/15 border-amber-500/40 text-amber-100"
                                                                : "bg-sky-500/10 border-sky-500/30 text-sky-200"
                                                        }`}
                                                    >
                                                        {busy === `docker-auto-${app.app}`
                                                            ? "…"
                                                            : enabled
                                                              ? "Auto-update ON (desactivar)"
                                                              : "Activar auto-update"}
                                                    </button>
                                            )}
                                            {showComposeSetup && (
                                                    <button
                                                        disabled={!!busy || agent?.locked}
                                                        onClick={() => dockerAppAction("setup-compose", app)}
                                                        className="px-2 py-1 rounded bg-slate-900/60 border border-slate-700 text-[10px] text-slate-200 disabled:opacity-40"
                                                    >
                                                        Instalar gestor updates
                                                    </button>
                                            )}
                                        </div>
                                    </div>
                                    );
                                })}
                            </div>
                        )}
                    </div>
                )}

                <div>
                    <p className="text-[10px] uppercase tracking-widest text-slate-500 font-bold mb-3">Alertas activas</p>
                    {(agent?.alertsHistory || []).length > 1 && (
                        <div className="flex items-end gap-0.5 h-8 mb-2" title="Historial de alertas (sparkline)">
                            {(agent.alertsHistory as Array<{ t: string; alerts: number }>).slice(-24).map((h, i) => {
                                const max = Math.max(1, ...agent.alertsHistory.map((x: any) => Number(x.alerts) || 0));
                                const hgt = Math.max(2, Math.round((Number(h.alerts) / max) * 28));
                                return (
                                    <div
                                        key={`${h.t}-${i}`}
                                        className="flex-1 min-w-[3px] rounded-sm bg-sky-500/50"
                                        style={{ height: hgt }}
                                        title={`${h.alerts} · ${h.t}`}
                                    />
                                );
                            })}
                        </div>
                    )}
                    <div className="space-y-2 max-h-48 overflow-y-auto">
                        {(agent?.alertsDetail || []).length === 0 && (
                            <p className="text-xs text-slate-600">Sin alertas notificadas.</p>
                        )}
                        {(agent?.alertsDetail || []).map((al: any) => (
                            <div key={al.key} className="text-xs border border-white/5 rounded-lg px-3 py-2 bg-black/20 space-y-1">
                                <p className={`font-medium break-words ${al.acked ? "text-slate-400 line-through" : "text-amber-300"}`}>
                                    {al.message || al.key}
                                    {al.acked ? " (ack)" : ""}
                                </p>
                                <div className="flex items-center justify-between gap-2 text-slate-500">
                                    <span className="font-mono truncate" title={al.key}>{al.key}</span>
                                    <span>×{al.count || 1}</span>
                                </div>
                                {isAdmin && (
                                    <div className="flex flex-wrap gap-1 pt-1">
                                        <button
                                            disabled={!!busy || al.acked}
                                            onClick={() => ackAlert(al.key)}
                                            className="px-2 py-0.5 rounded bg-emerald-500/10 border border-emerald-500/20 text-[10px] text-emerald-300 disabled:opacity-40"
                                        >
                                            Ack
                                        </button>
                                        {[60, 1440, 10080].map((m) => (
                                            <button
                                                key={m}
                                                disabled={!!busy}
                                                onClick={() => muteAlert(al.key, m)}
                                                className="px-2 py-0.5 rounded bg-white/5 border border-white/10 text-[10px] text-slate-300 hover:border-sky-500/40 disabled:opacity-40"
                                            >
                                                Mute {m >= 1440 ? `${m / 1440}d` : `${m}m`}
                                            </button>
                                        ))}
                                    </div>
                                )}
                            </div>
                        ))}
                    </div>
                    {(agent?.configDrift || []).length > 0 && (
                        <div className="mt-3 text-[10px] text-amber-200/90 bg-amber-500/10 border border-amber-500/20 rounded-lg px-3 py-2">
                            <p className="font-bold uppercase tracking-widest mb-1">Drift de config ({agent.configDrift.length})</p>
                            {(agent.configDrift as Array<{ key: string; remote: unknown; expected: unknown }>).slice(0, 6).map((d) => (
                                <p key={d.key} className="font-mono truncate">
                                    {d.key}: {String(d.remote)} → {String(d.expected)}
                                </p>
                            ))}
                        </div>
                    )}
                </div>

                {isAdmin && (
                    <div className="space-y-3">
                        <p className="text-[10px] uppercase tracking-widest text-slate-500 font-bold">Módulos</p>
                        <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
                            {(["linux", "docker", "plesk", "s3"] as const).map((key) => (
                                <label key={key} className="flex items-center gap-2 text-xs text-slate-300 bg-white/[0.02] border border-white/5 rounded-lg px-3 py-2">
                                    <input
                                        type="checkbox"
                                        checked={Boolean(modules[key])}
                                        disabled={key === "linux"}
                                        onChange={(e) => setModules({ ...modules, [key]: e.target.checked })}
                                    />
                                    {key.toUpperCase()}
                                </label>
                            ))}
                        </div>
                        <p className="text-[10px] uppercase tracking-widest text-slate-500 font-bold">Umbrales de este servidor</p>
                        <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
                            {(
                                [
                                    ["processCriticalPct", "Proc. crítico %"],
                                    ["processHighPct", "Proc. alto %"],
                                    ["processGrowthPct", "Proc. crec. %"],
                                    ["loadPerCpuThreshold", "Load/CPU"],
                                ] as const
                            ).map(([key, label]) => (
                                <div key={key}>
                                    <label className="text-[10px] text-slate-500 block mb-1">{label}</label>
                                    <input
                                        type="number"
                                        step="any"
                                        value={(thresholds as any)[key]}
                                        onChange={(e) => setThresholds({ ...thresholds, [key]: e.target.value })}
                                        className="w-full bg-black/40 border border-white/10 rounded-lg px-2 py-1.5 text-xs text-slate-200 font-mono"
                                    />
                                </div>
                            ))}
                        </div>
                        <div>
                            <label className="text-[10px] text-slate-500 block mb-1">Procesos ignorados</label>
                            <input
                                type="text"
                                value={thresholds.processIgnore}
                                onChange={(e) => setThresholds({ ...thresholds, processIgnore: e.target.value })}
                                placeholder="fleet, java"
                                className="w-full bg-black/40 border border-white/10 rounded-lg px-2 py-1.5 text-xs text-slate-200 font-mono"
                            />
                        </div>
                        <button
                            onClick={saveModules}
                            disabled={!!busy}
                            className="px-4 py-2 text-xs font-bold rounded-lg bg-sky-500/20 border border-sky-500/30 text-sky-300"
                        >
                            Guardar módulos y umbrales
                        </button>
                    </div>
                )}

                <div>
                    <p className="text-[10px] uppercase tracking-widest text-slate-500 font-bold mb-3">Últimas operaciones</p>
                    <div className="space-y-2 max-h-56 overflow-y-auto">
                        {(agent?.operations || []).length === 0 && (
                            <p className="text-xs text-slate-600">Sin operaciones registradas.</p>
                        )}
                        {(agent?.operations || []).map((op: any) => (
                            <div key={op.id} className="flex items-center justify-between text-xs border border-white/5 rounded-lg px-3 py-2 bg-black/20">
                                <div>
                                    <span className="text-white font-medium">{op.type}</span>
                                    <span className="text-slate-500 ml-2">{op.progress}</span>
                                </div>
                                <span className={op.status === "SUCCESS" ? "text-emerald-400" : op.status === "ERROR" ? "text-red-400" : "text-amber-400"}>
                                    {op.status}
                                </span>
                            </div>
                        ))}
                    </div>
                </div>
            </div>
        </div>
    );
}
