"use client";

import { useState } from "react";
import type { LucideIcon } from "lucide-react";
import {
    Activity,
    AlertTriangle,
    CheckCircle2,
    KeyRound,
    Plus,
    RefreshCw,
    Server,
    Shield,
    Terminal,
    Search,
    Upload,
    Filter,
    MoreHorizontal,
    UserCircle,
} from "lucide-react";

export type PanelId =
    | "dashboard"
    | "nodes"
    | "node-detail"
    | "metrics"
    | "nova"
    | "schedules"
    | "users"
    | "settings"
    | "login"
    | "alerts"
    | "empty"
    | "analytics"
    | "reports"
    | "table"
    | "audit"
    | "workflows"
    | "kanban"
    | "calendar"
    | "inbox"
    | "chat"
    | "files"
    | "gallery"
    | "forms"
    | "search"
    | "map"
    | "notifications"
    | "customers"
    | "crm"
    | "products"
    | "orders"
    | "invoices"
    | "billing"
    | "profile"
    | "security"
    | "integrations"
    | "api-keys"
    | "help"
    | "onboarding"
    | "error-404"
    | "error-500"
    | "maintenance";

function MiniSpark({ values, color = "var(--dd-sky)" }: { values: number[]; color?: string }) {
    return (
        <div className="dd-spark h-10 flex-1 min-w-[4.5rem]">
            {values.map((h, i) => (
                <i
                    key={i}
                    style={{
                        height: `${Math.max(8, h)}%`,
                        animationDelay: `${i * 28}ms`,
                        background: `linear-gradient(180deg, ${color}, transparent)`,
                    }}
                />
            ))}
        </div>
    );
}

function Title({ title, sub }: { title: string; sub?: string }) {
    return (
        <div className="dd-stagger">
            <div>
                <h1 className="dd-display text-3xl md:text-4xl font-semibold tracking-tight">{title}</h1>
                {sub ? (
                    <p className="mt-2 text-sm md:text-base" style={{ color: "var(--dd-muted)" }}>
                        {sub}
                    </p>
                ) : null}
            </div>
        </div>
    );
}

function ShellCard({
    children,
    className = "",
    staticCard = false,
}: {
    children: React.ReactNode;
    className?: string;
    staticCard?: boolean;
}) {
    return <div className={`dd-card ${staticCard ? "dd-card-static" : ""} p-5 ${className}`}>{children}</div>;
}

function LoginDemo() {
    const [step, setStep] = useState<"credentials" | "mfa" | "forgot" | "done">("credentials");
    const [remember30, setRemember30] = useState(true);

    if (step === "forgot") {
        return (
            <div className="max-w-md mx-auto dd-stagger">
                <ShellCard staticCard>
                    <p className="dd-display text-2xl font-semibold">Recuperar contraseña</p>
                    <p className="text-sm mt-2" style={{ color: "var(--dd-muted)" }}>
                        Enviaremos un enlace de restablecimiento (mock).
                    </p>
                    <label className="block text-xs font-bold uppercase tracking-wider mt-6" style={{ color: "var(--dd-muted)" }}>
                        Email
                        <input className="mt-1.5 w-full rounded-xl border px-3 py-2.5 bg-transparent" style={{ borderColor: "var(--dd-border)" }} defaultValue="admin@obenus.demo" />
                    </label>
                    <button type="button" className="dd-btn dd-btn-primary w-full mt-4" onClick={() => setStep("credentials")}>
                        Enviar enlace
                    </button>
                    <button type="button" className="dd-btn dd-btn-link w-full mt-2" onClick={() => setStep("credentials")}>
                        Volver al login
                    </button>
                </ShellCard>
            </div>
        );
    }

    if (step === "mfa") {
        return (
            <div className="max-w-md mx-auto dd-stagger">
                <ShellCard staticCard>
                    <p className="dd-display text-2xl font-semibold">Verificación MFA</p>
                    <p className="text-sm mt-2" style={{ color: "var(--dd-muted)" }}>
                        Código del autenticador o SMS.
                    </p>
                    <label className="block text-xs font-bold uppercase tracking-wider mt-6" style={{ color: "var(--dd-muted)" }}>
                        Código de 6 dígitos
                        <input
                            className="mt-1.5 w-full rounded-xl border px-3 py-2.5 bg-transparent font-mono tracking-[0.35em] text-center text-lg"
                            style={{ borderColor: "var(--dd-border)" }}
                            defaultValue="482913"
                            maxLength={6}
                        />
                    </label>
                    <label className="mt-4 flex items-start gap-2.5 text-sm cursor-pointer">
                        <input type="checkbox" className="mt-1 accent-sky-500" checked={remember30} onChange={(e) => setRemember30(e.target.checked)} />
                        <span>
                            Recordar este dispositivo <strong>30 días</strong>
                            <span className="block text-xs mt-0.5" style={{ color: "var(--dd-muted)" }}>
                                No pedir MFA de nuevo en este navegador.
                            </span>
                        </span>
                    </label>
                    <button type="button" className="dd-btn dd-btn-primary w-full mt-5" onClick={() => setStep("done")}>
                        Verificar y entrar
                    </button>
                    <button type="button" className="dd-btn dd-btn-ghost w-full mt-2" onClick={() => setStep("credentials")}>
                        Volver
                    </button>
                </ShellCard>
            </div>
        );
    }

    if (step === "done") {
        return (
            <div className="max-w-md mx-auto dd-stagger">
                <ShellCard staticCard className="text-center">
                    <CheckCircle2 className="w-10 h-10 mx-auto" style={{ color: "var(--dd-ok)" }} />
                    <p className="dd-display text-2xl font-semibold mt-3">Sesión lista</p>
                    <p className="text-sm mt-2" style={{ color: "var(--dd-muted)" }}>
                        {remember30 ? "Dispositivo recordado 30 días." : "MFA en cada acceso."}
                    </p>
                    <button type="button" className="dd-btn dd-btn-primary mt-5" onClick={() => setStep("credentials")}>
                        Reiniciar demo
                    </button>
                </ShellCard>
            </div>
        );
    }

    return (
        <div className="max-w-md mx-auto dd-stagger">
            <ShellCard staticCard>
                <p className="dd-display text-2xl font-semibold">Entrar en Obenus Hub</p>
                <p className="text-sm mt-2" style={{ color: "var(--dd-muted)" }}>
                    Credenciales → MFA (mock).
                </p>
                <div className="mt-6 space-y-3">
                    <label className="block text-xs font-bold uppercase tracking-wider" style={{ color: "var(--dd-muted)" }}>
                        Email
                        <input className="mt-1.5 w-full rounded-xl border px-3 py-2.5 bg-transparent" style={{ borderColor: "var(--dd-border)" }} defaultValue="admin@obenus.demo" />
                    </label>
                    <label className="block text-xs font-bold uppercase tracking-wider" style={{ color: "var(--dd-muted)" }}>
                        Contraseña
                        <input type="password" className="mt-1.5 w-full rounded-xl border px-3 py-2.5 bg-transparent" style={{ borderColor: "var(--dd-border)" }} defaultValue="••••••••" />
                    </label>
                    <div className="flex justify-end">
                        <button type="button" className="dd-btn dd-btn-link text-xs" onClick={() => setStep("forgot")}>
                            ¿Olvidaste la contraseña?
                        </button>
                    </div>
                    <button type="button" className="dd-btn dd-btn-primary w-full" onClick={() => setStep("mfa")}>
                        Continuar
                    </button>
                </div>
            </ShellCard>
        </div>
    );
}

const KPIS = [
    { label: "Nodos activos", value: "12", delta: "+2", icon: Server, tone: "sky" as const },
    { label: "Tareas", value: "1.368", delta: "+18%", icon: Activity, tone: "sky" as const },
    { label: "Alertas", value: "3", delta: "24h", icon: AlertTriangle, tone: "warn" as const },
    { label: "Éxito 24h", value: "94%", delta: "+4%", icon: CheckCircle2, tone: "ok" as const },
];

const NODES = [
    { name: "SRV-CLOUD01", status: "ok", load: 42, apps: "fleet · n8n · rustdesk", ip: "10.0.1.10" },
    { name: "ProBetaX", status: "warn", load: 68, apps: "glpi · nextcloud", ip: "10.0.1.22" },
    { name: "Etania", status: "ok", load: 31, apps: "fleet · kuma", ip: "10.0.1.33" },
    { name: "Directos360", status: "update", load: 55, apps: "n8n", ip: "10.0.1.44" },
    { name: "ObenusInfinity", status: "ok", load: 22, apps: "—", ip: "10.0.1.55" },
];

const APPS = [
    { app: "n8n", server: "Directos360", installed: "2.49.7", available: "2.49.7", status: "up_to_date" as const, delay: 3 },
    { app: "fleet", server: "Etania", installed: "4.93.2", available: "4.96.0", status: "update_ready" as const, delay: 3, eligible: "4.96.0" },
    { app: "kuma", server: "Etania", installed: "2.5.7", available: "2.5.12", status: "waiting_delay" as const, delay: 3, daysLeft: 1.2 },
    { app: "glpi", server: "ProBetaX", installed: "11.0.11", available: "11.0.13", status: "update_ready" as const, delay: 3, eligible: "11.0.13" },
    { app: "nextcloud", server: "ProBetaX", installed: "35.0.3.2", available: "35.0.3", status: "up_to_date" as const, delay: 3 },
];

function statusMeta(status: string, daysLeft?: number) {
    if (status === "up_to_date") return { label: "Al día", className: "text-[var(--dd-ok)]" };
    if (status === "update_ready") return { label: "Actualización lista", className: "text-[var(--dd-warn)]" };
    if (status === "waiting_delay")
        return { label: daysLeft != null ? `En retardo (~${daysLeft}d)` : "En retardo", className: "text-[var(--dd-sky)]" };
    return { label: "Sin datos", className: "text-[var(--dd-muted)]" };
}

function GenericList({
    title,
    sub,
    rows,
}: {
    title: string;
    sub: string;
    rows: Array<{ title: string; meta: string; badge?: string; tone?: string }>;
}) {
    return (
        <div className="space-y-6">
            {(title || sub) && (
                <div className="flex flex-wrap items-end justify-between gap-3">
                    {title ? <Title title={title} sub={sub} /> : null}
                    <div className="flex gap-2">
                        <button type="button" className="dd-btn dd-btn-ghost">
                            <Filter className="w-3.5 h-3.5" /> Filtrar
                        </button>
                        <button type="button" className="dd-btn dd-btn-primary">
                            <Plus className="w-3.5 h-3.5" /> Nuevo
                        </button>
                    </div>
                </div>
            )}
            <div className="space-y-2 dd-stagger">
                {rows.map((r) => (
                    <button key={r.title} type="button" className="dd-card dd-card-link w-full text-left p-4 flex items-center justify-between gap-3">
                        <div>
                            <p className="dd-display font-semibold">{r.title}</p>
                            <p className="text-xs mt-0.5" style={{ color: "var(--dd-muted)" }}>
                                {r.meta}
                            </p>
                        </div>
                        {r.badge ? (
                            <span
                                className="text-[10px] uppercase tracking-wider font-bold px-2 py-1 rounded-lg shrink-0"
                                style={{
                                    background: "var(--dd-bg-soft)",
                                    color: r.tone || "var(--dd-sky-strong)",
                                }}
                            >
                                {r.badge}
                            </span>
                        ) : (
                            <MoreHorizontal className="w-4 h-4" style={{ color: "var(--dd-muted)" }} />
                        )}
                    </button>
                ))}
            </div>
        </div>
    );
}

export function DemoScreen({ panel, onOpenNode }: { panel: PanelId; onOpenNode?: () => void }) {
    switch (panel) {
        case "dashboard":
            return (
                <div className="space-y-6 md:space-y-8">
                    <Title title="Welcome in, Obenus" sub="Plantilla de resumen — datos mock." />
                    <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3 md:gap-4 dd-stagger">
                        {KPIS.map((kpi) => {
                            const Icon = kpi.icon as LucideIcon;
                            const heights = [28, 45, 38, 62, 50, 78, 66, 90, 72, 55, 48, 70];
                            return (
                                <div key={kpi.label} className="dd-card p-5">
                                    <div className="flex items-start justify-between gap-3">
                                        <div>
                                            <p className="text-[10px] uppercase tracking-[0.16em] font-bold" style={{ color: "var(--dd-muted)" }}>
                                                {kpi.label}
                                            </p>
                                            <p className="dd-display text-3xl font-semibold mt-2">{kpi.value}</p>
                                            <p
                                                className="text-xs mt-1 font-medium"
                                                style={{
                                                    color:
                                                        kpi.tone === "warn"
                                                            ? "var(--dd-warn)"
                                                            : kpi.tone === "ok"
                                                              ? "var(--dd-ok)"
                                                              : "var(--dd-sky-strong)",
                                                }}
                                            >
                                                {kpi.delta}
                                            </p>
                                        </div>
                                        <div
                                            className={`p-3 rounded-xl border ${kpi.tone === "warn" ? "dd-pulse-warn" : ""}`}
                                            style={{
                                                borderColor: "var(--dd-border)",
                                                background: "var(--dd-bg-soft)",
                                                color:
                                                    kpi.tone === "warn"
                                                        ? "var(--dd-warn)"
                                                        : kpi.tone === "ok"
                                                          ? "var(--dd-ok)"
                                                          : "var(--dd-sky-strong)",
                                            }}
                                        >
                                            <Icon className="w-5 h-5" />
                                        </div>
                                    </div>
                                    <div className="dd-spark mt-4">
                                        {heights.map((h, i) => (
                                            <i key={i} style={{ height: `${(h / 100) * 28}px`, animationDelay: `${i * 40}ms` }} />
                                        ))}
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                    <div className="grid grid-cols-1 lg:grid-cols-5 gap-4 dd-stagger">
                        <div className="lg:col-span-3 dd-card dd-card-static p-5 md:p-6">
                            <h2 className="dd-display text-lg font-semibold mb-4">Nodos</h2>
                            <div className="space-y-2.5">
                                {NODES.slice(0, 4).map((n) => (
                                    <button
                                        key={n.name}
                                        type="button"
                                        onClick={onOpenNode}
                                        className="dd-card-link w-full text-left flex items-center gap-3 rounded-2xl px-3.5 py-3 border"
                                        style={{ borderColor: "var(--dd-border)", background: "var(--dd-bg-soft)" }}
                                    >
                                        <span
                                            className={`w-2.5 h-2.5 rounded-full ${n.status === "ok" ? "" : n.status === "warn" ? "dd-pulse-warn" : "dd-pulse"}`}
                                            style={{
                                                background:
                                                    n.status === "ok" ? "var(--dd-ok)" : n.status === "warn" ? "var(--dd-warn)" : "var(--dd-sky)",
                                            }}
                                        />
                                        <div className="min-w-0 flex-1">
                                            <p className="font-medium truncate">{n.name}</p>
                                            <p className="text-xs truncate" style={{ color: "var(--dd-muted)" }}>
                                                {n.apps}
                                            </p>
                                        </div>
                                        <span className="text-xs font-mono" style={{ color: "var(--dd-muted)" }}>
                                            {n.load}%
                                        </span>
                                    </button>
                                ))}
                            </div>
                        </div>
                        <div
                            className="lg:col-span-2 dd-card dd-card-static p-5 md:p-6"
                            style={{ background: "var(--dd-contrast)", color: "var(--dd-contrast-ink)", borderColor: "transparent" }}
                        >
                            <p className="text-[10px] uppercase tracking-[0.18em] font-bold opacity-70">Attention</p>
                            <h3 className="dd-display text-xl font-semibold mt-2">3 items need review</h3>
                            <ul className="mt-4 space-y-2.5 text-sm">
                                <li>PrivateTmp drift @ ProBetaX</li>
                                <li>Fleet update ready @ Etania</li>
                                <li>GLPI 11.0.13 eligible</li>
                            </ul>
                        </div>
                    </div>
                </div>
            );

        case "nodes":
            return (
                <div className="space-y-6">
                    <div className="flex flex-wrap items-end justify-between gap-3">
                        <Title title="Nodos" sub="Inventario de servidores." />
                        <button type="button" className="dd-btn dd-btn-primary">
                            <Plus className="w-3.5 h-3.5" /> Añadir nodo
                        </button>
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3 dd-stagger">
                        {NODES.map((n) => (
                            <button key={n.name} type="button" onClick={onOpenNode} className="dd-card dd-card-link p-5 text-left">
                                <div className="flex items-center justify-between gap-2">
                                    <p className="dd-display font-semibold text-lg">{n.name}</p>
                                    <span
                                        className="text-[10px] uppercase tracking-wider font-bold px-2 py-1 rounded-lg"
                                        style={{
                                            background: "var(--dd-bg-soft)",
                                            color: n.status === "ok" ? "var(--dd-ok)" : n.status === "warn" ? "var(--dd-warn)" : "var(--dd-sky)",
                                        }}
                                    >
                                        {n.status}
                                    </span>
                                </div>
                                <p className="text-xs font-mono mt-1" style={{ color: "var(--dd-muted)" }}>
                                    {n.ip}
                                </p>
                                <div className="mt-4">
                                    <div className="flex justify-between text-[10px] mb-1" style={{ color: "var(--dd-muted)" }}>
                                        <span>Load</span>
                                        <span>{n.load}%</span>
                                    </div>
                                    <div className="dd-bar">
                                        <span style={{ width: `${n.load}%` }} />
                                    </div>
                                </div>
                            </button>
                        ))}
                    </div>
                </div>
            );

        case "node-detail":
            return (
                <div className="space-y-6">
                    <Title title="ProBetaX" sub="Detalle de nodo · métricas · tareas" />
                    <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3 dd-stagger">
                        {[
                            { k: "CPU", v: "68%", color: "#0284c7", spark: [40, 55, 48, 62, 70, 58, 75, 68, 72, 80, 66, 68] },
                            { k: "RAM", v: "71%", color: "#059669", spark: [50, 52, 55, 60, 58, 64, 70, 68, 72, 75, 71, 71] },
                            { k: "Disco", v: "54%", color: "#7c3aed", spark: [48, 49, 50, 51, 52, 52, 53, 53, 54, 54, 54, 54] },
                            { k: "Load", v: "2.1", color: "#0891b2", spark: [30, 45, 38, 60, 42, 55, 70, 48, 52, 40, 35, 42] },
                        ].map((m) => (
                            <div key={m.k} className="dd-card p-4">
                                <div className="flex items-start justify-between gap-3">
                                    <div>
                                        <p className="text-[10px] uppercase tracking-wider" style={{ color: "var(--dd-muted)" }}>
                                            {m.k}
                                        </p>
                                        <p className="dd-display text-2xl font-semibold mt-1">{m.v}</p>
                                    </div>
                                    <MiniSpark values={m.spark} color={m.color} />
                                </div>
                                <svg viewBox="0 0 120 36" className="w-full h-9 mt-3" preserveAspectRatio="none">
                                    <path
                                        className="dd-chart-line"
                                        d={`M0,${36 - m.spark[0] * 0.28} ${m.spark.map((h, i) => `L${(i / (m.spark.length - 1)) * 120},${36 - h * 0.28}`).join(" ")}`}
                                        fill="none"
                                        stroke={m.color}
                                        strokeWidth="2"
                                    />
                                </svg>
                            </div>
                        ))}
                    </div>
                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 dd-stagger">
                        <ShellCard staticCard>
                            <h3 className="dd-display font-semibold mb-3 flex items-center gap-2">
                                <Terminal className="w-4 h-4" style={{ color: "var(--dd-sky-strong)" }} /> Acciones
                            </h3>
                            <div className="flex flex-wrap gap-2">
                                <button type="button" className="dd-btn dd-btn-primary">
                                    Comprobar
                                </button>
                                <button type="button" className="dd-btn dd-btn-success">
                                    Actualizar
                                </button>
                                <button type="button" className="dd-btn dd-btn-warn">
                                    Reiniciar
                                </button>
                                <button type="button" className="dd-btn dd-btn-ghost">
                                    Logs
                                </button>
                            </div>
                        </ShellCard>
                        <ShellCard staticCard>
                            <h3 className="dd-display font-semibold mb-3">Últimas tareas</h3>
                            <ul className="space-y-2 text-sm">
                                {["Backup OK", "NOVA probe", "Fail: apt lock", "Sync modules"].map((t, i) => (
                                    <li key={t} className="flex justify-between gap-2">
                                        <span>{t}</span>
                                        <span style={{ color: i === 2 ? "var(--dd-danger)" : "var(--dd-ok)" }}>{i === 2 ? "ERROR" : "OK"}</span>
                                    </li>
                                ))}
                            </ul>
                        </ShellCard>
                    </div>
                </div>
            );

        case "metrics":
        case "analytics":
            return (
                <div className="space-y-6">
                    <Title title={panel === "analytics" ? "Analytics" : "Métricas"} sub="Telemetría y tendencias (mock)." />
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-3 dd-stagger">
                        {["Conversiones", "Retención", "Latencia p95"].map((label, idx) => (
                            <ShellCard key={label}>
                                <p className="text-[10px] uppercase tracking-wider font-bold" style={{ color: "var(--dd-muted)" }}>
                                    {label}
                                </p>
                                <p className="dd-display text-3xl font-semibold mt-2">{[42, 61, 180][idx]}{idx === 2 ? "ms" : "%"}</p>
                                <div className="dd-spark mt-4 h-16">
                                    {[40, 55, 48, 70, 62, 80, 58, 75, 66, 90, 72, 60].map((h, i) => (
                                        <i key={i} style={{ height: `${h}%`, animationDelay: `${i * 30}ms` }} />
                                    ))}
                                </div>
                            </ShellCard>
                        ))}
                    </div>
                    <ShellCard staticCard className="dd-stagger">
                        <h3 className="dd-display font-semibold mb-3">Serie temporal</h3>
                        <div className="flex flex-wrap items-center gap-3 mb-3">
                            {[
                                { label: "CPU", color: "#0284c7" },
                                { label: "RAM", color: "#059669" },
                                { label: "Disco", color: "#7c3aed" },
                            ].map((it) => (
                                <span key={it.label} className="inline-flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider" style={{ color: "var(--dd-muted)" }}>
                                    <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ background: it.color }} />
                                    {it.label}
                                </span>
                            ))}
                        </div>
                        <svg viewBox="0 0 400 140" className="w-full h-36" preserveAspectRatio="none" aria-hidden>
                            <path className="dd-chart-line" d="M0,100 C50,90 80,60 120,70 C160,80 200,40 240,50 C280,60 320,30 400,45" fill="none" stroke="#0284c7" strokeWidth="2.5" />
                            <path className="dd-chart-line" d="M0,110 C60,105 100,95 150,98 C200,100 260,85 400,70" fill="none" stroke="#059669" strokeWidth="2.25" opacity="0.9" />
                            <path className="dd-chart-line" d="M0,120 C70,118 110,112 160,108 C220,102 280,95 400,88" fill="none" stroke="#7c3aed" strokeWidth="2" opacity="0.85" />
                        </svg>
                    </ShellCard>
                </div>
            );

        case "nova":
            return (
                <div className="space-y-6">
                    <div className="flex flex-wrap items-end justify-between gap-3">
                        <Title title="NOVA · Apps Docker" sub="Instalada · Disponible · Estado" />
                        <button type="button" className="dd-btn dd-btn-primary">
                            <RefreshCw className="w-3.5 h-3.5" /> Refrescar
                        </button>
                    </div>
                    <div className="space-y-3 dd-stagger">
                        {APPS.map((app) => {
                            const meta = statusMeta(app.status, app.daysLeft);
                            const pulse = app.status === "update_ready" ? "dd-pulse-warn" : app.status === "waiting_delay" ? "dd-pulse" : "";
                            return (
                                <div key={`${app.server}-${app.app}`} className={`dd-card p-4 md:p-5 ${pulse}`}>
                                    <div className="flex flex-wrap justify-between gap-2">
                                        <p className="dd-display font-semibold">
                                            {app.app}{" "}
                                            <span className="font-normal text-sm" style={{ color: "var(--dd-muted)" }}>
                                                · {app.server}
                                            </span>
                                        </p>
                                        <span className={`text-xs font-medium ${meta.className}`}>{meta.label}</span>
                                    </div>
                                    <div className="mt-3 grid grid-cols-2 sm:grid-cols-3 gap-2 text-sm">
                                        {[
                                            ["Instalada", app.installed],
                                            ["Disponible", app.available],
                                            ["Retardo", `${app.delay}d`],
                                        ].map(([k, v]) => (
                                            <div key={k} className="rounded-xl px-3 py-2 border" style={{ borderColor: "var(--dd-border)", background: "var(--dd-bg-soft)" }}>
                                                <p className="text-[10px] uppercase" style={{ color: "var(--dd-muted)" }}>
                                                    {k}
                                                </p>
                                                <p className="font-mono mt-0.5">{v}</p>
                                            </div>
                                        ))}
                                    </div>
                                    <div className="mt-3 flex flex-wrap gap-2">
                                        <button type="button" className="dd-btn dd-btn-ghost">
                                            Dry-run
                                        </button>
                                        <button type="button" className="dd-btn dd-btn-success">
                                            Actualizar
                                        </button>
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                </div>
            );

        case "schedules":
        case "workflows":
            return (
                <GenericList
                    title={panel === "workflows" ? "Workflows" : "Rutinas"}
                    sub="Automatizaciones programadas (mock)."
                    rows={[
                        { title: "DOCKER_AUTO_UPDATES", meta: "04:45 UTC", badge: "ON", tone: "var(--dd-ok)" },
                        { title: "NOVA_PROBE", meta: "cada 6h", badge: "ON", tone: "var(--dd-ok)" },
                        { title: "BACKUP_GLPI", meta: "02:00", badge: "ON", tone: "var(--dd-ok)" },
                        { title: "REPORT_WEEKLY", meta: "lun 08:00", badge: "OFF", tone: "var(--dd-muted)" },
                    ]}
                />
            );

        case "users":
        case "customers":
        case "table":
            return (
                <div className="space-y-6">
                    <Title title={panel === "customers" ? "Clientes" : panel === "table" ? "Tabla densa" : "Identidades"} sub="Listado tabular (mock)." />
                    <div className="dd-card dd-card-static overflow-hidden dd-stagger">
                        <div className="overflow-x-auto">
                            <table className="w-full text-sm">
                                <thead>
                                    <tr style={{ color: "var(--dd-muted)" }} className="text-left text-[10px] uppercase tracking-wider">
                                        <th className="px-4 py-3">Nombre</th>
                                        <th className="px-4 py-3">Rol / Plan</th>
                                        <th className="px-4 py-3">Estado</th>
                                        <th className="px-4 py-3">Último</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {[
                                        ["Admin Obenus", "ADMIN", "activo", "hoy"],
                                        ["Ops Etania", "USER", "activo", "ayer"],
                                        ["Viewer Demo", "GUEST", "invitado", "3d"],
                                        ["Cliente ACME", "PRO", "activo", "1h"],
                                    ].map((row) => (
                                        <tr key={row[0]} className="border-t" style={{ borderColor: "var(--dd-border)" }}>
                                            {row.map((c) => (
                                                <td key={c} className="px-4 py-3">
                                                    {c}
                                                </td>
                                            ))}
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    </div>
                </div>
            );

        case "profile":
            return (
                <div className="space-y-6">
                    <Title title="Mi perfil" sub="Nombre, email, contraseña y 2FA (mock)." />
                    <ShellCard staticCard className="dd-stagger space-y-4">
                        <div className="flex items-center gap-3">
                            <div
                                className="w-12 h-12 rounded-2xl flex items-center justify-center font-bold text-white"
                                style={{ background: "linear-gradient(135deg, var(--dd-sky), var(--dd-sky-strong))" }}
                            >
                                A
                            </div>
                            <div>
                                <p className="dd-display font-semibold">Admin Obenus</p>
                                <p className="text-xs" style={{ color: "var(--dd-muted)" }}>
                                    ADMIN · 2FA activo
                                </p>
                            </div>
                        </div>
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                            <label className="space-y-1 text-sm">
                                <span className="text-[10px] uppercase tracking-widest font-bold" style={{ color: "var(--dd-muted)" }}>
                                    Nombre
                                </span>
                                <input className="w-full rounded-xl px-3 py-2.5 border text-sm" style={{ background: "var(--dd-bg-soft)", borderColor: "var(--dd-border)", color: "var(--dd-ink)" }} defaultValue="Admin Obenus" />
                            </label>
                            <label className="space-y-1 text-sm">
                                <span className="text-[10px] uppercase tracking-widest font-bold" style={{ color: "var(--dd-muted)" }}>
                                    Email
                                </span>
                                <input className="w-full rounded-xl px-3 py-2.5 border text-sm" style={{ background: "var(--dd-bg-soft)", borderColor: "var(--dd-border)", color: "var(--dd-ink)" }} defaultValue="admin@obenus.local" />
                            </label>
                        </div>
                        <button type="button" className="dd-btn dd-btn-primary">
                            Guardar cambios
                        </button>
                    </ShellCard>
                    <ShellCard staticCard>
                        <h3 className="dd-display font-semibold mb-2 flex items-center gap-2">
                            <KeyRound className="w-4 h-4" style={{ color: "var(--dd-ok)" }} /> Autenticación en dos pasos
                        </h3>
                        <p className="text-sm mb-3" style={{ color: "var(--dd-muted)" }}>
                            Estado: <span style={{ color: "var(--dd-ok)" }}>Activo</span>
                        </p>
                        <button type="button" className="dd-btn dd-btn-ghost">
                            Gestionar 2FA
                        </button>
                    </ShellCard>
                </div>
            );

        case "settings":
        case "security":
            return (
                <div className="space-y-6">
                    <Title
                        title={panel === "security" ? "Seguridad" : "Configuración"}
                        sub="Preferencias globales de instancia (mock). La cuenta personal está en Perfil."
                    />
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4 dd-stagger">
                        {[
                            ["Notificaciones", "Email + webhook", Shield],
                            ["Retardo default", "3 días por app", RefreshCw],
                            ["Tema", "Día / noche", Activity],
                            ["Perfil usuario", "Nombre · email · 2FA", UserCircle],
                        ].map(([title, desc, Icon]) => {
                            const I = Icon as LucideIcon;
                            return (
                                <button key={title as string} type="button" className="dd-card dd-card-link p-5 flex gap-3 text-left">
                                    <div className="w-10 h-10 rounded-xl flex items-center justify-center shrink-0" style={{ background: "var(--dd-bg-soft)", color: "var(--dd-sky-strong)" }}>
                                        <I className="w-5 h-5" />
                                    </div>
                                    <div>
                                        <p className="dd-display font-semibold">{title as string}</p>
                                        <p className="text-sm mt-1" style={{ color: "var(--dd-muted)" }}>
                                            {desc as string}
                                        </p>
                                    </div>
                                </button>
                            );
                        })}
                    </div>
                </div>
            );

        case "login":
            return <LoginDemo />;

        case "alerts":
        case "notifications":
            return (
                <div className="space-y-6">
                    <Title title={panel === "notifications" ? "Notificaciones" : "Alertas"} sub="Centro de atención." />
                    <div className="space-y-3 dd-stagger">
                        {[
                            ["critical", "PrivateTmp roto", "ProBetaX"],
                            ["warn", "Fleet fuera de retardo", "Etania"],
                            ["info", "Backup programado", "CLOUD01"],
                            ["info", "Nuevo comentario en ticket", "Soporte"],
                        ].map(([level, title, host]) => (
                            <div key={title} className={`dd-card dd-card-link p-4 flex gap-3 ${level === "critical" ? "dd-pulse-warn" : level === "warn" ? "dd-pulse" : ""}`}>
                                <AlertTriangle
                                    className="w-5 h-5 shrink-0 mt-0.5"
                                    style={{
                                        color: level === "critical" ? "var(--dd-danger)" : level === "warn" ? "var(--dd-warn)" : "var(--dd-sky)",
                                    }}
                                />
                                <div>
                                    <p className="dd-display font-semibold">{title}</p>
                                    <p className="text-xs" style={{ color: "var(--dd-muted)" }}>
                                        {host}
                                    </p>
                                </div>
                            </div>
                        ))}
                    </div>
                </div>
            );

        case "empty":
            return (
                <div className="dd-stagger">
                    <ShellCard staticCard className="p-10 text-center max-w-lg mx-auto">
                        <Server className="w-10 h-10 mx-auto mb-4" style={{ color: "var(--dd-sky)" }} />
                        <h2 className="dd-display text-2xl font-semibold">Sin datos todavía</h2>
                        <p className="text-sm mt-2" style={{ color: "var(--dd-muted)" }}>
                            Estado vacío — CTA primario sky.
                        </p>
                        <button type="button" className="dd-btn dd-btn-primary mt-6">
                            <Plus className="w-4 h-4" /> Crear primero
                        </button>
                    </ShellCard>
                </div>
            );

        case "kanban":
            return (
                <div className="space-y-6">
                    <Title title="Kanban" sub="Tablero de trabajo (mock)." />
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-3 dd-stagger">
                        {[
                            ["Backlog", ["Diseño login MFA", "Skill docs", "API keys UI"]],
                            ["En curso", ["Sidebar pin/hover", "Catálogo pantallas"]],
                            ["Hecho", ["Demo /design-demo", "Versiones Docker"]],
                        ].map(([col, cards]) => (
                            <div key={col as string} className="dd-card dd-card-static p-4">
                                <p className="text-[10px] uppercase tracking-widest font-bold mb-3" style={{ color: "var(--dd-muted)" }}>
                                    {col as string}
                                </p>
                                <div className="space-y-2">
                                    {(cards as string[]).map((c) => (
                                        <div key={c} className="dd-card dd-card-link p-3 text-sm">
                                            {c}
                                        </div>
                                    ))}
                                </div>
                            </div>
                        ))}
                    </div>
                </div>
            );

        case "calendar":
            return (
                <div className="space-y-6">
                    <Title title="Calendario" sub="Agenda semanal (mock)." />
                    <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-7 gap-2 dd-stagger">
                        {["Lun", "Mar", "Mié", "Jue", "Vie", "Sáb", "Dom"].map((d, i) => (
                            <div key={d} className={`dd-card p-3 min-h-[7rem] ${i === 2 ? "dd-pulse" : ""}`}>
                                <p className="text-[10px] font-bold" style={{ color: "var(--dd-muted)" }}>
                                    {d}
                                </p>
                                <p className="dd-display text-lg font-semibold">{24 + i}</p>
                                {i === 2 ? <p className="text-[11px] mt-2 rounded-lg px-2 py-1" style={{ background: "color-mix(in srgb, var(--dd-sky) 18%, transparent)" }}>Sync NOVA</p> : null}
                                {i === 4 ? <p className="text-[11px] mt-2 rounded-lg px-2 py-1" style={{ background: "var(--dd-bg-soft)" }}>Backup</p> : null}
                            </div>
                        ))}
                    </div>
                </div>
            );

        case "inbox":
        case "chat":
            return (
                <div className="space-y-6">
                    <Title title={panel === "chat" ? "Chat" : "Inbox"} sub="Mensajería (mock)." />
                    <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 dd-stagger">
                        <div className="space-y-2">
                            {["Soporte · ticket #442", "Nova bot · digest", "Ops · PrivateTmp"].map((t, i) => (
                                <button key={t} type="button" className={`dd-card dd-card-link w-full text-left p-3 ${i === 0 ? "dd-pulse" : ""}`}>
                                    <p className="font-medium text-sm">{t}</p>
                                    <p className="text-xs mt-1 truncate" style={{ color: "var(--dd-muted)" }}>
                                        Último mensaje de ejemplo…
                                    </p>
                                </button>
                            ))}
                        </div>
                        <ShellCard staticCard className="lg:col-span-2 min-h-[16rem] flex flex-col">
                            <p className="dd-display font-semibold">Conversación</p>
                            <div className="flex-1 mt-4 space-y-3 text-sm">
                                <p className="rounded-2xl px-3 py-2 max-w-[80%]" style={{ background: "var(--dd-bg-soft)" }}>
                                    Hola, el nodo ProBetaX tiene PrivateTmp roto.
                                </p>
                                <p className="rounded-2xl px-3 py-2 max-w-[80%] ml-auto text-white" style={{ background: "linear-gradient(135deg, var(--dd-sky), var(--dd-sky-strong))" }}>
                                    Recibido — encolo repair_private_tmp.
                                </p>
                            </div>
                            <div className="mt-4 flex gap-2">
                                <input className="flex-1 rounded-xl border px-3 py-2 bg-transparent text-sm" style={{ borderColor: "var(--dd-border)" }} placeholder="Escribe un mensaje…" />
                                <button type="button" className="dd-btn dd-btn-primary">
                                    Enviar
                                </button>
                            </div>
                        </ShellCard>
                    </div>
                </div>
            );

        case "files":
        case "gallery":
            return (
                <div className="space-y-6">
                    <div className="flex flex-wrap items-end justify-between gap-3">
                        <Title title={panel === "gallery" ? "Galería" : "Archivos"} sub="Gestor de medios (mock)." />
                        <button type="button" className="dd-btn dd-btn-primary">
                            <Upload className="w-3.5 h-3.5" /> Subir
                        </button>
                    </div>
                    <div className="grid grid-cols-2 md:grid-cols-4 gap-3 dd-stagger">
                        {["backup.sql", "logo.svg", "report.pdf", "screenshot.png", "compose.yml", "agent.py", "metrics.csv", "readme.md"].map((f, i) => (
                            <button key={f} type="button" className="dd-card dd-card-link p-4 text-left aspect-square flex flex-col justify-between">
                                <div className="rounded-xl h-16" style={{ background: i % 2 ? "color-mix(in srgb, var(--dd-sky) 20%, transparent)" : "var(--dd-bg-soft)" }} />
                                <p className="text-xs font-medium truncate mt-3">{f}</p>
                            </button>
                        ))}
                    </div>
                </div>
            );

        case "forms":
            return (
                <div className="space-y-6 max-w-xl">
                    <Title title="Formularios" sub="Campos típicos de alta (mock)." />
                    <ShellCard staticCard className="dd-stagger space-y-3">
                        {["Nombre", "Email", "Organización"].map((l) => (
                            <label key={l} className="block text-xs font-bold uppercase tracking-wider" style={{ color: "var(--dd-muted)" }}>
                                {l}
                                <input className="mt-1.5 w-full rounded-xl border px-3 py-2.5 bg-transparent" style={{ borderColor: "var(--dd-border)" }} />
                            </label>
                        ))}
                        <label className="block text-xs font-bold uppercase tracking-wider" style={{ color: "var(--dd-muted)" }}>
                            Plan
                            <select className="mt-1.5 w-full rounded-xl border px-3 py-2.5 bg-transparent" style={{ borderColor: "var(--dd-border)" }}>
                                <option>Starter</option>
                                <option>Pro</option>
                                <option>Enterprise</option>
                            </select>
                        </label>
                        <div className="flex gap-2 pt-2">
                            <button type="button" className="dd-btn dd-btn-ghost">
                                Cancelar
                            </button>
                            <button type="button" className="dd-btn dd-btn-primary">
                                Guardar
                            </button>
                        </div>
                    </ShellCard>
                </div>
            );

        case "search":
            return (
                <div className="space-y-6">
                    <Title title="Búsqueda" sub="Resultados globales (mock)." />
                    <div className="relative dd-stagger">
                        <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2" style={{ color: "var(--dd-muted)" }} />
                        <input className="w-full rounded-2xl border pl-10 pr-4 py-3 bg-transparent" style={{ borderColor: "var(--dd-border)", background: "var(--dd-bg-elev)" }} defaultValue="fleet etania" />
                    </div>
                    <GenericList
                        title=""
                        sub=""
                        rows={[
                            { title: "Nodo Etania", meta: "fleet · kuma", badge: "nodo" },
                            { title: "App fleet", meta: "4.93.2 → 4.96.0", badge: "update", tone: "var(--dd-warn)" },
                            { title: "Rutina NOVA_PROBE", meta: "cada 6h", badge: "cron" },
                        ]}
                    />
                </div>
            );

        case "map":
            return (
                <div className="space-y-6">
                    <Title title="Mapa" sub="Ubicaciones / regiones (mock)." />
                    <ShellCard staticCard className="dd-stagger h-72 relative overflow-hidden">
                        <div className="absolute inset-0 opacity-40" style={{ background: "radial-gradient(circle at 30% 40%, rgba(56,189,248,.35), transparent 40%), radial-gradient(circle at 70% 60%, rgba(52,211,153,.25), transparent 35%), var(--dd-bg-soft)" }} />
                        {[
                            ["30%", "42%", "Madrid"],
                            ["62%", "48%", "Valencia"],
                            ["48%", "28%", "Bilbao"],
                        ].map(([l, t, name]) => (
                            <div key={name} className="absolute dd-pulse" style={{ left: l, top: t }}>
                                <span className="block w-3 h-3 rounded-full" style={{ background: "var(--dd-sky-strong)" }} />
                                <span className="text-[10px] font-bold ml-1">{name}</span>
                            </div>
                        ))}
                    </ShellCard>
                </div>
            );

        case "crm":
            return (
                <GenericList
                    title="Pipeline CRM"
                    sub="Oportunidades (mock)."
                    rows={[
                        { title: "ACME · OCC Enterprise", meta: "€48k · negociación", badge: "70%", tone: "var(--dd-ok)" },
                        { title: "BetaX · soporte anual", meta: "€12k · propuesta", badge: "40%", tone: "var(--dd-warn)" },
                        { title: "Etania · add-on Fleet", meta: "€3k · cualificado", badge: "20%" },
                    ]}
                />
            );

        case "products":
        case "orders":
        case "invoices":
        case "billing":
        case "reports":
        case "audit":
        case "integrations":
        case "api-keys":
        case "help":
            return (
                <GenericList
                    title={
                        (
                            {
                                products: "Productos",
                                orders: "Pedidos",
                                invoices: "Facturas",
                                billing: "Billing",
                                reports: "Informes",
                                audit: "Auditoría",
                                integrations: "Integraciones",
                                "api-keys": "API keys",
                                help: "Ayuda",
                            } as Record<string, string>
                        )[panel]
                    }
                    sub="Pantalla plantilla reutilizable (mock)."
                    rows={[
                        { title: "Elemento A", meta: "Actualizado hace 2h", badge: "OK", tone: "var(--dd-ok)" },
                        { title: "Elemento B", meta: "Pendiente revisión", badge: "WARN", tone: "var(--dd-warn)" },
                        { title: "Elemento C", meta: "Archivado", badge: "—" },
                        { title: "Elemento D", meta: "Creado hoy", badge: "NEW", tone: "var(--dd-sky-strong)" },
                    ]}
                />
            );

        case "onboarding":
            return (
                <div className="space-y-6 max-w-lg mx-auto">
                    <Title title="Onboarding" sub="Wizard de primeros pasos (mock)." />
                    <ShellCard staticCard className="dd-stagger">
                        <p className="text-xs font-bold uppercase tracking-widest" style={{ color: "var(--dd-sky-strong)" }}>
                            Paso 2 / 4
                        </p>
                        <h2 className="dd-display text-xl font-semibold mt-2">Conecta tu primer nodo</h2>
                        <div className="dd-bar mt-4">
                            <span style={{ width: "50%" }} />
                        </div>
                        <ul className="mt-5 space-y-2 text-sm">
                            {["Cuenta creada", "SSH configurado", "Primer probe", "Activar NOVA"].map((s, i) => (
                                <li key={s} className="flex items-center gap-2">
                                    <span className="w-5 h-5 rounded-full flex items-center justify-center text-[10px] font-bold" style={{ background: i < 2 ? "var(--dd-ok)" : "var(--dd-bg-soft)", color: i < 2 ? "#052e1c" : "var(--dd-muted)" }}>
                                        {i < 2 ? "✓" : i + 1}
                                    </span>
                                    {s}
                                </li>
                            ))}
                        </ul>
                        <div className="flex gap-2 mt-6">
                            <button type="button" className="dd-btn dd-btn-ghost">
                                Atrás
                            </button>
                            <button type="button" className="dd-btn dd-btn-primary">
                                Continuar
                            </button>
                        </div>
                    </ShellCard>
                </div>
            );

        case "error-404":
        case "error-500":
        case "maintenance":
            return (
                <div className="dd-stagger max-w-md mx-auto text-center pt-8">
                    <ShellCard staticCard className="p-10">
                        <p className="dd-display text-5xl font-semibold" style={{ color: "var(--dd-sky-strong)" }}>
                            {panel === "error-404" ? "404" : panel === "error-500" ? "500" : "503"}
                        </p>
                        <h2 className="dd-display text-xl font-semibold mt-3">
                            {panel === "error-404" ? "Página no encontrada" : panel === "error-500" ? "Error del servidor" : "Mantenimiento"}
                        </h2>
                        <p className="text-sm mt-2" style={{ color: "var(--dd-muted)" }}>
                            Plantilla de estado de error / mantenimiento.
                        </p>
                        <button type="button" className="dd-btn dd-btn-primary mt-6">
                            Volver al resumen
                        </button>
                    </ShellCard>
                </div>
            );

        default:
            return (
                <div className="dd-stagger">
                    <Title title={panel} sub="Pantalla plantilla genérica." />
                    <ShellCard staticCard>
                        <p className="text-sm" style={{ color: "var(--dd-muted)" }}>
                            Vista pendiente de contenido específico — usa esta shell en cualquier proyecto Obenus.
                        </p>
                    </ShellCard>
                </div>
            );
    }
}
