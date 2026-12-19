"use client";

import { useEffect, useState, use, useCallback, useRef } from "react";
import { ArrowLeft, Terminal, Activity, Trash2, Play, Box, RotateCw, PauseCircle, Maximize2, MoreHorizontal } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Zap, History } from "lucide-react";
import NovaServerPanel from "@/components/nova/NovaServerPanel";
import ServerConnectionForm from "@/components/servers/ServerConnectionForm";
import TaskHistoryTable from "@/components/tasks/TaskHistoryTable";
import MetricBar, { formatRelative, formatUptime, gbFromMb } from "@/components/metrics/MetricBar";
import { TelemetryAreaChart, TelemetryExpandModal, type HistoryPoint } from "@/components/metrics/TelemetryCharts";
import { useSession } from "next-auth/react";

export default function ServerDetailsPage({ params }: { params: Promise<{ id: string }> }) {
    const router = useRouter();
    const { data: session } = useSession();
    const { id } = use(params);
    const isAdmin = (session?.user as any)?.role === "ADMIN";
    const [server, setServer] = useState<any>(null);
    const [logs, setLogs] = useState<any[]>([]);
    const [loading, setLoading] = useState(true);
    const [taskRunning, setTaskRunning] = useState<string | null>(null);
    const [metrics, setMetrics] = useState<any>(null);
    const [loadingMetrics, setLoadingMetrics] = useState(true);
    const [remoteTasks, setRemoteTasks] = useState<any[]>([]);
    const [schedules, setSchedules] = useState<any[]>([]);
    const [scheduleCrons, setScheduleCrons] = useState<Record<string, string>>({});
    const [customCrons, setCustomCrons] = useState<Record<string, string>>({});
    const [containers, setContainers] = useState<any[]>([]);
    const [loadingContainers, setLoadingContainers] = useState(true);
    const [containerError, setContainerError] = useState<string | null>(null);
    const [isScheduling, setIsScheduling] = useState<string | null>(null);
    const [history, setHistory] = useState<HistoryPoint[]>([]);
    const [triggers, setTriggers] = useState<any[]>([]);
    const [newTrigger, setNewTrigger] = useState({ metric: 'CPU', condition: 'GT', threshold: 90, actionTaskName: '' });
    const [isAddingTrigger, setIsAddingTrigger] = useState(false);
    const [telemetryOpen, setTelemetryOpen] = useState(false);
    const [telemetryMenuOpen, setTelemetryMenuOpen] = useState(false);
    const metricsAbort = useRef<AbortController | null>(null);

    const fetchServer = async () => {
        const res = await fetch(`/api/servers/${id}`);
        if (res.ok) {
            const s = await res.json();
            setServer(s);
            const tReq = await fetch(`/api/tasks?os=${s.os}`);
            if (tReq.ok) setRemoteTasks(await tReq.json());

            const schReq = await fetch(`/api/servers/${id}/tasks/schedule`);
            if (schReq.ok) setSchedules(await schReq.json());
            
            const histReq = await fetch(`/api/servers/${id}/metrics/history`);
            if (histReq.ok) setHistory(await histReq.json());

            const trigReq = await fetch(`/api/servers/${id}/triggers`);
            if (trigReq.ok) setTriggers(await trigReq.json());

            const dockerReq = await fetch(`/api/servers/${id}/docker`);
            if (dockerReq.ok) {
                const data = await dockerReq.json();
                if (data.error) setContainerError(data.error);
                else setContainers(data || []);
            } else {
                setContainerError("No se pudo conectar con Docker.");
            }
            setLoadingContainers(false);
        }
    };

    const fetchLogs = async () => {
        const res = await fetch(`/api/servers/${id}/tasks`);
        if (res.ok) setLogs(await res.json());
    };

    const addSchedule = async (taskName: string) => {
        setIsScheduling(taskName);
        const sc = scheduleCrons[taskName] || "never";
        const cc = customCrons[taskName] || "0 * * * *";
        const finalCron = sc === "custom" ? cc : sc;
        if (!finalCron || finalCron === "never") {
            alert("Elige una frecuencia antes de programar");
            setIsScheduling(null);
            return;
        }

        const res = await fetch(`/api/servers/${id}/tasks/schedule`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ taskName, cron: finalCron }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
            alert(data.error || "No se pudo guardar la programación");
            setIsScheduling(null);
            return;
        }
        const schReq = await fetch(`/api/servers/${id}/tasks/schedule`);
        if (schReq.ok) setSchedules(await schReq.json());
        setIsScheduling(null);
    };

    const deleteSchedule = async (key: string) => {
        await fetch(`/api/servers/${id}/tasks/schedule`, {
            method: "DELETE",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ key })
        });
        const schReq = await fetch(`/api/servers/${id}/tasks/schedule`);
        if (schReq.ok) setSchedules(await schReq.json());
    };

    const handleDockerAction = async (action: string, containerId: string) => {
        setLoadingContainers(true);
        await fetch(`/api/servers/${id}/docker`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action, containerId })
        });
        const dockerReq = await fetch(`/api/servers/${id}/docker`);
        if (dockerReq.ok) {
            const data = await dockerReq.json();
            if (!data.error) setContainers(data);
        }
        setLoadingContainers(false);
    };

    const addTrigger = async () => {
        setIsAddingTrigger(true);
        const res = await fetch(`/api/servers/${id}/triggers`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(newTrigger)
        });
        if (res.ok) {
            const tReq = await fetch(`/api/servers/${id}/triggers`);
            if (tReq.ok) setTriggers(await tReq.json());
            setNewTrigger({ ...newTrigger, actionTaskName: '' });
        }
        setIsAddingTrigger(false);
    };

    const deleteTrigger = async (tid: string) => {
        await fetch(`/api/servers/${id}/triggers?id=${tid}`, { method: "DELETE" });
        setTriggers(triggers.filter(t => t.id !== tid));
    };

    const fetchMetrics = useCallback(async (opts?: { silent?: boolean }) => {
        if (!opts?.silent) setLoadingMetrics(true);
        metricsAbort.current?.abort();
        const ac = new AbortController();
        metricsAbort.current = ac;
        try {
            const res = await fetch(`/api/servers/${id}/metrics`, { signal: ac.signal, cache: "no-store" });
            if (res.ok) setMetrics(await res.json());
        } catch (e: any) {
            if (e?.name !== "AbortError") console.error(e);
        } finally {
            if (!ac.signal.aborted) setLoadingMetrics(false);
        }
    }, [id]);

    const fetchHistory = useCallback(async () => {
        const histReq = await fetch(`/api/servers/${id}/metrics/history`, { cache: "no-store" });
        if (histReq.ok) setHistory(await histReq.json());
    }, [id]);

    useEffect(() => {
        Promise.all([fetchServer(), fetchLogs(), fetchMetrics()]).then(() => setLoading(false));
    }, [id]);

    // Live metrics every 5s while the detail page is open
    useEffect(() => {
        const metricsTimer = setInterval(() => fetchMetrics({ silent: true }), 5_000);
        const historyTimer = setInterval(() => fetchHistory(), 60_000);
        return () => {
            clearInterval(metricsTimer);
            clearInterval(historyTimer);
            metricsAbort.current?.abort();
        };
    }, [fetchMetrics, fetchHistory]);

    const runTask = async (taskName: string) => {
        setTaskRunning(taskName);
        const res = await fetch(`/api/servers/${id}/tasks`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ taskName })
        });
        if (res.ok) {
            await fetchLogs();
        }
        setTaskRunning(null);
    };

    const handleDelete = async () => {
        if (confirm("¿Seguro que deseas eliminar este servidor?")) {
            await fetch(`/api/servers/${id}`, { method: 'DELETE' });
            router.push("/servers");
        }
    };

    if (loading) {
        return (
            <div className="flex justify-center items-center h-[50vh]">
                <div className="w-8 h-8 border-2 border-indigo-500 border-t-transparent rounded-full animate-spin"></div>
            </div>
        );
    }

    if (!server) {
        return <div className="p-8 text-white">Servidor no encontrado o sin acceso.</div>;
    }

    // Removed defaultTasks

    return (
        <div className="max-w-6xl mx-auto space-y-8 animate-in fade-in duration-500">
            <div className="flex items-center gap-4">
                <Link href="/servers" className="p-2 bg-slate-900 rounded-lg hover:bg-slate-800 text-slate-400 hover:text-white transition-colors shadow-sm">
                    <ArrowLeft className="w-5 h-5" />
                </Link>
                <div>
                    <h1 className="text-3xl font-bold tracking-tight text-white mb-1 flex items-center gap-3">
                        {server.name}
                        <span className="px-2.5 py-0.5 text-[10px] uppercase font-bold tracking-widest bg-emerald-500/10 text-emerald-400 rounded-full border border-emerald-500/20">
                            {server.status}
                        </span>
                    </h1>
                    <p className="text-slate-400 text-sm font-mono flex items-center gap-2">
                        <span className="text-indigo-400">{server.ip}</span> &middot; {server.os.toUpperCase()} &middot; SSH PORT {server.sshPort}
                    </p>
                </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                <div className="lg:col-span-2 space-y-6">
                    <div className="glass-card rounded-2xl p-6 border border-white/10 shadow-2xl relative overflow-hidden">
                        <div className="absolute top-0 right-0 w-64 h-64 bg-sky-500/10 blur-[80px] pointer-events-none rounded-full" />
                        <div className="relative z-10 flex items-start justify-between gap-3 mb-6">
                            <h2 className="text-lg font-semibold text-white flex items-center gap-2">
                                <Activity className="w-5 h-5 text-sky-400" /> Monitorización en Tiempo Real
                            </h2>
                            <span className="text-[10px] font-mono text-slate-500">
                                {loadingMetrics && !metrics ? "midiendo…" : formatRelative(metrics?.sampledAt)}
                                <span className="text-slate-600"> · 5s</span>
                            </span>
                        </div>
                        <div className="relative z-10 space-y-4 rounded-2xl border border-white/10 bg-slate-950/50 p-5">
                            <MetricBar
                                label="CPU"
                                pct={metrics?.cpuPct}
                                valueLabel={
                                    loadingMetrics && !metrics
                                        ? "…"
                                        : metrics?.cpuPct != null
                                          ? `${Math.round(metrics.cpuPct)}%${metrics.cores ? ` · ${metrics.cores} cores` : ""}`
                                          : "N/A"
                                }
                            />
                            <MetricBar
                                label="Memoria"
                                pct={metrics?.ramPct}
                                valueLabel={
                                    loadingMetrics && !metrics
                                        ? "…"
                                        : metrics?.ramUsedMb != null && metrics?.ramTotalMb != null
                                          ? `${gbFromMb(metrics.ramUsedMb)} / ${gbFromMb(metrics.ramTotalMb)}`
                                          : metrics?.ram || "N/A"
                                }
                            />
                            <MetricBar
                                label="Disco /"
                                pct={metrics?.diskPct}
                                valueLabel={
                                    loadingMetrics && !metrics
                                        ? "…"
                                        : metrics?.diskUsedGb != null && metrics?.diskTotalGb != null
                                          ? `${Number(metrics.diskUsedGb).toFixed(0)} / ${Number(metrics.diskTotalGb).toFixed(0)} GB`
                                          : metrics?.disk || "N/A"
                                }
                            />
                            <div className="pt-3 border-t border-white/10 grid grid-cols-3 gap-3 text-[11px] text-slate-500 font-mono">
                                <span>uptime {formatUptime(metrics?.uptimeSeconds)}</span>
                                <span className="text-center">
                                    load{" "}
                                    {metrics?.load1 != null
                                        ? `${Number(metrics.load1).toFixed(2)} ${Number(metrics.load5 ?? 0).toFixed(2)} ${Number(metrics.load15 ?? 0).toFixed(2)}`
                                        : "—"}
                                </span>
                                <span className="text-right">{formatRelative(metrics?.sampledAt)}</span>
                            </div>
                        </div>
                    </div>

                    <div className="glass-card rounded-2xl border border-white/10 overflow-hidden shadow-2xl">
                        <div className="p-6 border-b border-white/5 bg-black/20 flex items-center justify-between">
                            <h2 className="text-lg font-semibold text-white flex items-center gap-2">
                                <Box className="w-5 h-5 text-sky-400" /> Docker Deck (Contenedores)
                            </h2>
                        </div>
                        <div className="p-0">
                            {loadingContainers ? (
                                <p className="p-8 text-center text-slate-500 animate-pulse text-sm">Escaneando motor Docker...</p>
                            ) : containerError ? (
                                <p className="p-8 text-center text-slate-500 text-sm border-dashed border border-slate-800 m-4 rounded-xl mix-blend-screen">{containerError}</p>
                            ) : containers.length === 0 ? (
                                <p className="p-8 text-center text-slate-500 text-sm border-dashed border border-slate-800 m-4 rounded-xl mix-blend-screen">No hay contenedores lanzados en el nodo.</p>
                            ) : (
                                <div className="overflow-x-auto">
                                    <table className="w-full text-left whitespace-nowrap">
                                        <thead>
                                            <tr className="border-b border-white/5 bg-white/[0.01]">
                                                <th className="px-6 py-3 text-[10px] font-bold text-slate-500 uppercase tracking-widest">Name</th>
                                                <th className="px-6 py-3 text-[10px] font-bold text-slate-500 uppercase tracking-widest">ID</th>
                                                <th className="px-6 py-3 text-[10px] font-bold text-slate-500 uppercase tracking-widest">Status</th>
                                                <th className="px-6 py-3 text-[10px] font-bold text-slate-500 uppercase tracking-widest text-right">Actions</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {containers.map(c => (
                                                <tr key={c.id} className="border-b border-white/5 hover:bg-white/[0.02] transition-colors">
                                                    <td className="py-4 px-6 text-sm font-semibold text-white font-display tracking-wide">{c.name}</td>
                                                    <td className="py-4 px-6 text-xs text-slate-500 font-mono tracking-tight">{c.id}</td>
                                                    <td className="py-4 px-6">
                                                        <span className={`px-2 py-1 text-[10px] font-bold tracking-widest uppercase rounded-full border ${c.state === 'running' ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20 shadow-[0_0_10px_rgba(16,185,129,0.2)]' : 'bg-red-500/10 text-red-400 border-red-500/20'}`}>
                                                            {c.state}
                                                        </span>
                                                        <span className="ml-2 text-[10px] text-slate-500 hidden sm:inline-block">{c.status}</span>
                                                    </td>
                                                    <td className="py-4 px-6">
                                                        <div className="flex justify-end gap-2">
                                                            {c.state === 'running' ? (
                                                                <>
                                                                    <button onClick={() => handleDockerAction('restart', c.id)} className="p-2 rounded bg-amber-500/10 hover:bg-amber-500/20 text-amber-500 transition-colors tooltip" title="Restart">
                                                                        <RotateCw className="w-4 h-4" />
                                                                    </button>
                                                                    <button onClick={() => handleDockerAction('stop', c.id)} className="p-2 rounded bg-red-500/10 hover:bg-red-500/20 text-red-400 transition-colors tooltip" title="Stop">
                                                                        <PauseCircle className="w-4 h-4" />
                                                                    </button>
                                                                </>
                                                            ) : (
                                                                <>
                                                                    <button onClick={() => handleDockerAction('start', c.id)} className="p-2 rounded bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-400 transition-colors tooltip" title="Start">
                                                                        <Play className="w-4 h-4" />
                                                                    </button>
                                                                    <button onClick={() => handleDockerAction('rm', c.id)} className="p-2 rounded bg-red-500/10 hover:bg-red-500/20 text-red-500 transition-colors tooltip" title="Remove">
                                                                        <Trash2 className="w-4 h-4" />
                                                                    </button>
                                                                </>
                                                            )}
                                                        </div>
                                                    </td>
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>
                            )}
                        </div>
                    </div>

                    <NovaServerPanel serverId={id} isAdmin={isAdmin} />

                    <div className="glass-card rounded-2xl border border-white/10 overflow-hidden shadow-2xl p-6">
                        <h2 className="text-lg font-semibold text-white flex items-center gap-2 mb-4">
                            <Terminal className="w-5 h-5 text-slate-400" /> Tareas Ejecutadas Recientemente
                        </h2>
                        <p className="text-xs text-slate-500 mb-4">Pulsa una fila para ver salida y motivo de error.</p>
                        <TaskHistoryTable
                            tasks={logs.map((log: any) => ({
                                id: log.id,
                                taskName: log.taskName,
                                serverName: server?.name || "",
                                status: log.status || (log.exitCode === 0 ? "SUCCESS" : "ERROR"),
                                startedAt: typeof log.startedAt === "string" ? log.startedAt : new Date(log.startedAt).toISOString(),
                                finishedAt: log.finishedAt || null,
                                durationMs: log.durationMs,
                                exitCode: log.exitCode,
                                stdout: log.stdout,
                                stderr: log.stderr,
                            }))}
                        />
                    </div>
                </div>

                <div className="space-y-6">
                    <ServerConnectionForm
                        server={server}
                        isAdmin={isAdmin}
                        onSaved={(s) => setServer({ ...server, ...s })}
                    />

                    <div className="glass-card rounded-2xl p-6 border border-white/10 shadow-2xl relative overflow-hidden">
                        <div className="flex items-center justify-between gap-3 mb-4 relative">
                            <h2 className="text-lg font-semibold text-white flex items-center gap-2">
                                <History className="w-5 h-5 text-sky-400" /> Historial de Telemetría (24h)
                            </h2>
                            <div className="relative">
                                <button
                                    type="button"
                                    onClick={() => setTelemetryMenuOpen((v) => !v)}
                                    className="p-2 rounded-lg border border-white/10 bg-white/[0.03] text-slate-400 hover:text-white hover:bg-white/[0.06] transition-colors"
                                    aria-label="Opciones de telemetría"
                                >
                                    <MoreHorizontal className="w-4 h-4" />
                                </button>
                                {telemetryMenuOpen && (
                                    <>
                                        <button type="button" className="fixed inset-0 z-10" aria-label="Cerrar menú" onClick={() => setTelemetryMenuOpen(false)} />
                                        <div className="absolute right-0 top-full mt-2 z-20 w-56 rounded-xl border border-white/10 bg-[#0b0b12] shadow-2xl p-1.5">
                                            <button
                                                type="button"
                                                className="w-full flex items-center gap-2 px-3 py-2.5 rounded-lg text-left text-sm text-slate-200 hover:bg-white/[0.06]"
                                                onClick={() => {
                                                    setTelemetryMenuOpen(false);
                                                    setTelemetryOpen(true);
                                                }}
                                            >
                                                <Maximize2 className="w-4 h-4 text-sky-400" />
                                                Abrir gráficas ampliadas
                                            </button>
                                            <button
                                                type="button"
                                                className="w-full flex items-center gap-2 px-3 py-2.5 rounded-lg text-left text-sm text-slate-200 hover:bg-white/[0.06]"
                                                onClick={() => {
                                                    setTelemetryMenuOpen(false);
                                                    fetchHistory();
                                                }}
                                            >
                                                <RotateCw className="w-4 h-4 text-slate-400" />
                                                Refrescar historial
                                            </button>
                                            <a
                                                href={`/api/servers/${id}/metrics/history?format=csv`}
                                                className="w-full flex items-center gap-2 px-3 py-2.5 rounded-lg text-left text-sm text-slate-200 hover:bg-white/[0.06]"
                                                onClick={() => setTelemetryMenuOpen(false)}
                                            >
                                                <History className="w-4 h-4 text-emerald-400" />
                                                Exportar CSV (24h)
                                            </a>
                                            <a
                                                href={`/api/servers/${id}/tasks?format=csv`}
                                                className="w-full flex items-center gap-2 px-3 py-2.5 rounded-lg text-left text-sm text-slate-200 hover:bg-white/[0.06]"
                                                onClick={() => setTelemetryMenuOpen(false)}
                                            >
                                                <Terminal className="w-4 h-4 text-emerald-400" />
                                                Exportar tareas CSV
                                            </a>
                                        </div>
                                    </>
                                )}
                            </div>
                        </div>
                        <TelemetryAreaChart data={history} height={340} showDisk={false} compact />
                        <button
                            type="button"
                            onClick={() => setTelemetryOpen(true)}
                            className="mt-4 w-full py-2.5 rounded-xl border border-sky-500/25 bg-sky-500/10 text-sky-300 text-xs font-semibold tracking-wide hover:bg-sky-500/20 transition-colors flex items-center justify-center gap-2"
                        >
                            <Maximize2 className="w-3.5 h-3.5" />
                            Ver CPU, memoria y disco en pantalla completa
                        </button>
                    </div>

                    <TelemetryExpandModal
                        open={telemetryOpen}
                        onClose={() => setTelemetryOpen(false)}
                        title={server.name}
                        data={history}
                    />

                    <div className="glass-card rounded-2xl p-6 border border-white/10 shadow-2xl">
                        <div className="flex items-center justify-between mb-6">
                            <h2 className="text-lg font-semibold text-white flex items-center gap-2">
                                <Zap className="w-5 h-5 text-amber-400" /> Disparadores Sensoriales (Auto-Action)
                            </h2>
                        </div>
                        
                        <div className="space-y-4">
                            <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 p-4 bg-white/[0.02] border border-white/5 rounded-xl items-end">
                                <div>
                                    <label className="text-[10px] uppercase font-bold text-slate-500 mb-1 block">Métrica</label>
                                    <select value={newTrigger.metric} onChange={e => setNewTrigger({...newTrigger, metric: e.target.value})} className="bg-black/50 border border-white/10 text-xs px-3 py-2 rounded-lg text-slate-300 w-full outline-none focus:border-indigo-500">
                                        <option value="CPU">Uso de CPU</option>
                                        <option value="RAM">Uso de RAM</option>
                                        <option value="DISK">Uso de Disco</option>
                                    </select>
                                </div>
                                <div>
                                    <label className="text-[10px] uppercase font-bold text-slate-500 mb-1 block">Si es &gt;</label>
                                    <input type="number" value={newTrigger.threshold} onChange={e => setNewTrigger({...newTrigger, threshold: parseInt(e.target.value)})} className="bg-black/50 border border-white/10 text-xs px-3 py-2 rounded-lg text-slate-300 w-full outline-none focus:border-indigo-500" />
                                </div>
                                <div>
                                    <label className="text-[10px] uppercase font-bold text-slate-500 mb-1 block">Ejecutar Script</label>
                                    <select value={newTrigger.actionTaskName} onChange={e => setNewTrigger({...newTrigger, actionTaskName: e.target.value})} className="bg-black/50 border border-white/10 text-xs px-3 py-2 rounded-lg text-slate-300 w-full outline-none focus:border-indigo-500">
                                        <option value="">-- Elige Tarea --</option>
                                        {remoteTasks.map(rt => <option key={rt.id} value={rt.name}>{rt.name}</option>)}
                                    </select>
                                </div>
                                <button 
                                    onClick={addTrigger}
                                    disabled={!newTrigger.actionTaskName || isAddingTrigger}
                                    className="bg-indigo-500 text-white font-bold py-2 rounded-lg text-xs hover:bg-indigo-600 transition-colors disabled:opacity-50"
                                >
                                    {isAddingTrigger ? '...' : 'Crear Regla'}
                                </button>
                            </div>

                            <div className="space-y-2">
                                {triggers.length === 0 && <p className="text-center text-slate-600 text-xs py-4">No hay sensores autónomos configurados.</p>}
                                {triggers.map(trig => (
                                    <div key={trig.id} className="flex items-center justify-between p-3 rounded-lg border border-white/5 bg-white/[0.01]">
                                        <div className="flex items-center gap-3">
                                            <div className="w-8 h-8 rounded-lg bg-indigo-500/10 flex items-center justify-center">
                                                <Zap className="w-4 h-4 text-indigo-400" />
                                            </div>
                                            <div>
                                                <p className="text-xs text-white">Si <span className="text-indigo-400">{trig.metric}</span> es {trig.condition === 'GT' ? '>' : '<'} <span className="text-indigo-400">{trig.threshold}%</span></p>
                                                <p className="text-[10px] text-slate-500">Lanzar: <span className="text-slate-300 font-mono italic">{trig.actionTaskName}</span></p>
                                            </div>
                                        </div>
                                        <button onClick={() => deleteTrigger(trig.id)} className="text-slate-600 hover:text-red-400 transition-colors p-2">
                                            <Trash2 className="w-4 h-4" />
                                        </button>
                                    </div>
                                ))}
                            </div>
                        </div>
                    </div>

                    <div className="glass-card rounded-2xl p-6 border border-white/10 shadow-2xl">
                        <h2 className="text-lg font-semibold text-white mb-5 flex items-center gap-2">
                            <Play className="w-4 h-4 text-indigo-400 fill-indigo-400" /> Acciones Rápidas
                        </h2>
                        <div className="space-y-2">
                            {remoteTasks.length === 0 && <p className="text-slate-500 text-sm p-4 text-center">No hay tareas para este OS.</p>}
                            {remoteTasks.map(t => (
                                <div
                                    key={t.id}
                                    className="w-full text-left px-5 py-3.5 rounded-xl bg-slate-900/50 border border-slate-800 hover:border-indigo-500/40 transition-all text-slate-300 text-sm font-medium shadow-sm"
                                    title={t.description}
                                >
                                    <div className="flex items-center justify-between gap-3">
                                        <span className="tracking-tight">{t.name}</span>
                                        <button
                                            type="button"
                                            disabled={taskRunning === t.name}
                                            onClick={() => runTask(t.name)}
                                            className="shrink-0 px-3 py-1.5 rounded-lg bg-indigo-500/20 text-indigo-300 border border-indigo-500/30 text-[10px] font-bold tracking-wide hover:bg-indigo-500/40 disabled:opacity-50 flex items-center gap-2"
                                        >
                                            {taskRunning === t.name ? (
                                                <div className="w-3.5 h-3.5 border-2 border-indigo-400 border-t-transparent rounded-full animate-spin" />
                                            ) : (
                                                <Play className="w-3 h-3 fill-current" />
                                            )}
                                            Ejecutar
                                        </button>
                                    </div>
                                    <div className="flex flex-wrap gap-2 items-center mt-3">
                                        <select
                                            value={scheduleCrons[t.name] || "never"}
                                            onChange={e => setScheduleCrons({ ...scheduleCrons, [t.name]: e.target.value })}
                                            className="bg-black/50 border border-white/10 text-[10px] sm:text-xs px-2 sm:px-3 py-1.5 rounded-lg text-slate-300 font-mono focus:border-indigo-500 outline-none hover:bg-black/80 transition-colors cursor-pointer w-full sm:w-auto"
                                        >
                                            <option value="never">-- Nunca (Desactivado) --</option>
                                            <option value="0 0 * * *">Diariamente (00:00)</option>
                                            <option value="0 0 * * 0">Cada Domingo (00:00)</option>
                                            <option value="0 0 1 * *">1er Día del Mes</option>
                                            <option value="0 */12 * * *">Cada 12 Horas</option>
                                            <option value="custom">Avanzado (Cron)</option>
                                        </select>

                                        {(scheduleCrons[t.name] || "never") === "custom" && (
                                            <input type="text" placeholder="0 * * * *" value={customCrons[t.name] || "0 * * * *"} onChange={e => setCustomCrons({ ...customCrons, [t.name]: e.target.value })} className="bg-black/50 border border-white/10 text-[10px] w-full sm:w-24 px-2 py-1.5 rounded-lg text-slate-300 font-mono focus:border-indigo-500 outline-none" title="Formato Cron Avanzado" />
                                        )}

                                        <button
                                            type="button"
                                            onClick={() => addSchedule(t.name)}
                                            disabled={isScheduling === t.name || (scheduleCrons[t.name] || "never") === "never"}
                                            className="bg-sky-500/15 text-sky-300 border border-sky-500/30 text-[10px] px-3 py-1.5 rounded-lg hover:bg-sky-500/30 transition-colors font-bold tracking-wide disabled:opacity-50 disabled:cursor-not-allowed w-full sm:w-auto"
                                        >
                                            {isScheduling === t.name ? "..." : "Programar"}
                                        </button>
                                    </div>
                                </div>
                            ))}
                        </div>

                        {schedules.length > 0 && (
                            <div className="mt-8 space-y-2">
                                <h3 className="text-xs font-bold text-slate-500 uppercase tracking-widest mb-3">Rutinas Programadas</h3>
                                {schedules.map(sch => (
                                    <div
                                        key={sch.key}
                                        className={`flex items-center justify-between px-4 py-3 rounded-xl border ${
                                            sch.ghost || sch.orphan
                                                ? "bg-amber-500/5 border-amber-500/20"
                                                : "bg-indigo-500/5 border-indigo-500/10"
                                        }`}
                                    >
                                        <div>
                                            <p className={`text-xs font-bold tracking-tight ${sch.ghost || sch.orphan ? "text-amber-300" : "text-indigo-300"}`}>
                                                {sch.taskName}
                                                {sch.ghost && (
                                                    <span className="ml-2 text-[9px] uppercase tracking-wider text-amber-400/90">
                                                        (fantasma Redis)
                                                    </span>
                                                )}
                                                {sch.orphan && !sch.ghost && (
                                                    <span className="ml-2 text-[9px] uppercase tracking-wider text-amber-400/90">
                                                        (huérfana)
                                                    </span>
                                                )}
                                            </p>
                                            <p className="text-[10px] font-mono text-slate-500 mt-1">
                                                Cron: {sch.cron}
                                                {sch.next
                                                    ? ` • Próximo: ${new Date(sch.next).toLocaleString("es-ES", { timeZone: "Europe/Madrid" })}`
                                                    : " • Sin próxima ejecución"}
                                            </p>
                                        </div>
                                        <button onClick={() => deleteSchedule(sch.key)} className="text-xs text-red-400 hover:text-red-300 hover:bg-red-500/10 px-2 py-1 rounded transition-colors border border-transparent hover:border-red-500/20">Eliminar</button>
                                    </div>
                                ))}
                            </div>
                        )}

                        <div className="mt-8 pt-6 border-t border-slate-800/80">
                            <button onClick={handleDelete} className="w-full py-3 rounded-xl bg-red-500/10 hover:bg-red-500 shadow-xl shadow-red-500/5 text-red-500 hover:text-white text-sm font-semibold border border-red-500/20 hover:border-transparent transition-all flex items-center justify-center gap-2">
                                <Trash2 className="w-4 h-4" /> Eliminar Servidor
                            </button>
                            <p className="text-[10px] text-center text-slate-600 mt-3 font-medium uppercase tracking-wider">Acción Irreversible</p>
                        </div>
                    </div>
                </div>
            </div>
        </div>
    );
}
