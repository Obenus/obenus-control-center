"use client";

type Props = {
    label: string;
    valueLabel: string;
    pct: number | null | undefined;
    tone?: "sky" | "emerald" | "amber" | "rose";
};

/** Hex fills — avoid Tailwind sky/amber classes remapped by day-theme CTAs. */
const TONE_HEX: Record<NonNullable<Props["tone"]>, string> = {
    sky: "#0284c7",
    emerald: "#059669",
    amber: "#ca8a04",
    rose: "#e11d48",
};

function barTone(pct: number): NonNullable<Props["tone"]> {
    if (pct >= 90) return "rose";
    if (pct >= 75) return "amber";
    return "sky";
}

export default function MetricBar({ label, valueLabel, pct, tone }: Props) {
    const safe = typeof pct === "number" && Number.isFinite(pct) ? Math.max(0, Math.min(100, pct)) : null;
    const color = tone || (safe == null ? "sky" : barTone(safe));

    return (
        <div className="space-y-1.5">
            <div className="flex items-baseline justify-between gap-3 text-[11px]">
                <span className="uppercase tracking-wider text-slate-500 font-semibold">{label}</span>
                <span className="font-mono text-slate-300 tabular-nums">{valueLabel}</span>
            </div>
            <div className="h-1.5 rounded-full bg-slate-800/90 overflow-hidden border border-white/5">
                <div
                    className="h-full rounded-full transition-[width] duration-700 ease-out"
                    style={{ width: `${safe ?? 0}%`, backgroundColor: TONE_HEX[color] }}
                />
            </div>
        </div>
    );
}

export function formatUptime(seconds: number | null | undefined): string {
    if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return "—";
    const d = Math.floor(seconds / 86400);
    const h = Math.floor((seconds % 86400) / 3600);
    if (d > 0) return `${d}d ${h}h`;
    const m = Math.floor((seconds % 3600) / 60);
    if (h > 0) return `${h}h ${m}m`;
    return `${m}m`;
}

export function formatRelative(iso: string | Date | null | undefined): string {
    if (!iso) return "—";
    const t = typeof iso === "string" ? new Date(iso).getTime() : iso.getTime();
    if (!Number.isFinite(t)) return "—";
    const sec = Math.round((Date.now() - t) / 1000);
    if (sec < 5) return "hace 1s";
    if (sec < 60) return `hace ${sec}s`;
    if (sec < 3600) return `hace ${Math.floor(sec / 60)}m`;
    if (sec < 86400) return `hace ${Math.floor(sec / 3600)}h`;
    return `hace ${Math.floor(sec / 86400)}d`;
}

export function gbFromMb(mb: number | null | undefined): string {
    if (mb == null || !Number.isFinite(mb)) return "—";
    if (mb >= 1024) return `${(mb / 1024).toFixed(1)} GB`;
    return `${Math.round(mb)} MB`;
}
