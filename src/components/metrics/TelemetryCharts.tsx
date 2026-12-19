"use client";

import { useEffect } from "react";
import { Activity, X } from "lucide-react";
import {
    Area,
    AreaChart,
    CartesianGrid,
    ResponsiveContainer,
    Tooltip,
    XAxis,
    YAxis,
} from "recharts";

export type HistoryPoint = {
    time: string;
    cpu: number;
    ram: number;
    disk: number;
};

/** Cool, distinct series — never amber/orange/red (those read as alerts). */
export const CHART_COLORS = {
    cpu: "#0284c7",
    ram: "#059669",
    disk: "#7c3aed",
} as const;

type ChartProps = {
    data: HistoryPoint[];
    height?: number;
    showDisk?: boolean;
    compact?: boolean;
};

const tooltipStyle = {
    backgroundColor: "#0f172a",
    border: "1px solid #1e293b",
    borderRadius: "12px",
    fontSize: "11px",
};

function ChartLegend({ showDisk }: { showDisk: boolean }) {
    const items = [
        { label: "CPU", color: CHART_COLORS.cpu },
        { label: "RAM", color: CHART_COLORS.ram },
        ...(showDisk ? [{ label: "Disco", color: CHART_COLORS.disk }] : []),
    ];
    return (
        <div className="flex flex-wrap items-center gap-3 mb-2 px-1">
            {items.map((it) => (
                <span key={it.label} className="inline-flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                    <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ background: it.color }} />
                    {it.label}
                </span>
            ))}
        </div>
    );
}

export function TelemetryAreaChart({ data, height = 256, showDisk = false, compact = false }: ChartProps) {
    if (!data.length) {
        return (
            <div className="h-full min-h-[160px] flex flex-col items-center justify-center text-slate-500 text-sm">
                <Activity className="w-8 h-8 mb-2 opacity-20" />
                No hay datos históricos suficientes.
            </div>
        );
    }

    return (
        <div className="w-full">
            <ChartLegend showDisk={showDisk} />
            <div style={{ height }} className="w-full">
                <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={data} margin={{ top: 8, right: 8, left: compact ? -18 : 0, bottom: 0 }}>
                        <defs>
                            <linearGradient id="colorCpuTel" x1="0" y1="0" x2="0" y2="1">
                                <stop offset="5%" stopColor={CHART_COLORS.cpu} stopOpacity={0.3} />
                                <stop offset="95%" stopColor={CHART_COLORS.cpu} stopOpacity={0} />
                            </linearGradient>
                            <linearGradient id="colorRamTel" x1="0" y1="0" x2="0" y2="1">
                                <stop offset="5%" stopColor={CHART_COLORS.ram} stopOpacity={0.25} />
                                <stop offset="95%" stopColor={CHART_COLORS.ram} stopOpacity={0} />
                            </linearGradient>
                            <linearGradient id="colorDiskTel" x1="0" y1="0" x2="0" y2="1">
                                <stop offset="5%" stopColor={CHART_COLORS.disk} stopOpacity={0.25} />
                                <stop offset="95%" stopColor={CHART_COLORS.disk} stopOpacity={0} />
                            </linearGradient>
                        </defs>
                        <CartesianGrid strokeDasharray="3 3" stroke="#94a3b822" vertical={false} />
                        <XAxis dataKey="time" stroke="#64748b" fontSize={10} tickLine={false} axisLine={false} minTickGap={28} />
                        <YAxis stroke="#64748b" fontSize={10} tickLine={false} axisLine={false} domain={[0, 100]} unit="%" />
                        <Tooltip contentStyle={tooltipStyle} itemStyle={{ color: "#fff" }} />
                        <Area type="monotone" dataKey="cpu" name="CPU %" stroke={CHART_COLORS.cpu} fill="url(#colorCpuTel)" strokeWidth={2.25} />
                        <Area type="monotone" dataKey="ram" name="RAM %" stroke={CHART_COLORS.ram} fill="url(#colorRamTel)" strokeWidth={2.25} />
                        {showDisk && (
                            <Area type="monotone" dataKey="disk" name="Disco %" stroke={CHART_COLORS.disk} fill="url(#colorDiskTel)" strokeWidth={2.25} />
                        )}
                    </AreaChart>
                </ResponsiveContainer>
            </div>
        </div>
    );
}

function SingleMetricChart({
    data,
    dataKey,
    name,
    color,
    fillId,
}: {
    data: HistoryPoint[];
    dataKey: "cpu" | "ram" | "disk";
    name: string;
    color: string;
    fillId: string;
}) {
    return (
        <div className="rounded-2xl border border-white/10 bg-slate-950/60 p-4">
            <div className="flex items-center justify-between mb-3">
                <h3 className="text-sm font-semibold text-white flex items-center gap-2">
                    <span className="w-2.5 h-2.5 rounded-full" style={{ background: color }} />
                    {name}
                </h3>
                <span className="text-[10px] uppercase tracking-widest text-slate-500">24h</span>
            </div>
            <div className="h-56 w-full">
                {data.length === 0 ? (
                    <div className="h-full flex items-center justify-center text-slate-500 text-xs">Sin datos</div>
                ) : (
                    <ResponsiveContainer width="100%" height="100%">
                        <AreaChart data={data} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                            <defs>
                                <linearGradient id={fillId} x1="0" y1="0" x2="0" y2="1">
                                    <stop offset="5%" stopColor={color} stopOpacity={0.35} />
                                    <stop offset="95%" stopColor={color} stopOpacity={0} />
                                </linearGradient>
                            </defs>
                            <CartesianGrid strokeDasharray="3 3" stroke="#94a3b822" vertical={false} />
                            <XAxis dataKey="time" stroke="#64748b" fontSize={10} tickLine={false} axisLine={false} minTickGap={36} />
                            <YAxis stroke="#64748b" fontSize={10} tickLine={false} axisLine={false} domain={[0, 100]} unit="%" />
                            <Tooltip contentStyle={tooltipStyle} itemStyle={{ color: "#fff" }} />
                            <Area type="monotone" dataKey={dataKey} name={name} stroke={color} fill={`url(#${fillId})`} strokeWidth={2.25} />
                        </AreaChart>
                    </ResponsiveContainer>
                )}
            </div>
        </div>
    );
}

type ModalProps = {
    open: boolean;
    onClose: () => void;
    title: string;
    data: HistoryPoint[];
};

export function TelemetryExpandModal({ open, onClose, title, data }: ModalProps) {
    useEffect(() => {
        if (!open) return;
        const onKey = (e: KeyboardEvent) => {
            if (e.key === "Escape") onClose();
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [open, onClose]);

    if (!open) return null;

    return (
        <div className="fixed inset-0 z-[80] flex items-end sm:items-center justify-center p-0 sm:p-6">
            <button
                type="button"
                aria-label="Cerrar"
                className="absolute inset-0 bg-black/70 backdrop-blur-sm"
                onClick={onClose}
            />
            <div className="relative z-10 w-full max-w-5xl max-h-[92vh] overflow-y-auto rounded-t-3xl sm:rounded-3xl border border-white/10 bg-[#07070c] shadow-2xl p-5 sm:p-8 space-y-6">
                <div className="flex items-start justify-between gap-4">
                    <div>
                        <p className="text-[10px] uppercase tracking-[0.2em] text-sky-400/80 font-bold mb-1">Telemetría</p>
                        <h2 className="text-xl sm:text-2xl font-semibold text-white font-display">{title}</h2>
                        <p className="text-sm text-slate-400 mt-1">Historial de las últimas 24 horas · CPU, memoria y disco</p>
                    </div>
                    <button
                        type="button"
                        onClick={onClose}
                        className="p-2 rounded-xl border border-white/10 bg-white/5 text-slate-300 hover:text-white hover:bg-white/10 transition-colors"
                    >
                        <X className="w-5 h-5" />
                    </button>
                </div>

                <div className="rounded-2xl border border-white/10 bg-slate-950/40 p-4">
                    <h3 className="text-sm font-semibold text-white mb-2">Vista combinada</h3>
                    <TelemetryAreaChart data={data} height={320} showDisk />
                </div>

                <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
                    <SingleMetricChart data={data} dataKey="cpu" name="CPU %" color={CHART_COLORS.cpu} fillId="expandCpu" />
                    <SingleMetricChart data={data} dataKey="ram" name="Memoria %" color={CHART_COLORS.ram} fillId="expandRam" />
                    <SingleMetricChart data={data} dataKey="disk" name="Disco %" color={CHART_COLORS.disk} fillId="expandDisk" />
                </div>
            </div>
        </div>
    );
}
