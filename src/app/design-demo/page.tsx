"use client";

import { useEffect, useState } from "react";
import {
    ChevronDown,
    Command,
    Menu,
    Moon,
    Pin,
    Sun,
    type LucideIcon,
} from "lucide-react";
import { DemoScreen, type PanelId } from "./screens";
import { ALL_ITEMS, MOBILE_PRIMARY, NAV_CATEGORIES, type NavItem } from "./nav";
import "@/styles/obenus-ui.css";

type Theme = "day" | "night";

function NavButton({
    item,
    active,
    onSelect,
}: {
    item: NavItem;
    active: boolean;
    onSelect: (id: PanelId) => void;
}) {
    const Icon = item.icon as LucideIcon;
    return (
        <button
            type="button"
            className="dd-nav-btn"
            data-active={active}
            onClick={() => onSelect(item.id)}
            title={item.name}
            aria-label={item.name}
        >
            <span className="dd-nav-ico">
                <Icon className="w-4 h-4" strokeWidth={2} />
            </span>
            <span className="dd-sidebar-label dd-display text-sm tracking-wide">{item.name}</span>
        </button>
    );
}

const DEFAULT_CATS = {
    ops: true,
    observe: false,
    work: false,
    commerce: false,
    admin: false,
};

export default function DesignDemoPage() {
    const [theme, setTheme] = useState<Theme>("night");
    const [pinned, setPinned] = useState(true);
    const [hovered, setHovered] = useState(false);
    const [panel, setPanel] = useState<PanelId>("dashboard");
    const [drawerOpen, setDrawerOpen] = useState(false);
    const [mounted, setMounted] = useState(false);
    const [openCats, setOpenCats] = useState<Record<string, boolean>>(DEFAULT_CATS);

    useEffect(() => {
        const t = localStorage.getItem("occ-design-demo-theme");
        const p = localStorage.getItem("occ-design-demo-pinned");
        if (t === "day" || t === "night") setTheme(t);
        if (p === "0") setPinned(false);
        if (p === "1") setPinned(true);
        setMounted(true);
    }, []);

    useEffect(() => {
        if (!mounted) return;
        localStorage.setItem("occ-design-demo-theme", theme);
    }, [theme, mounted]);

    useEffect(() => {
        if (!mounted) return;
        localStorage.setItem("occ-design-demo-pinned", pinned ? "1" : "0");
    }, [pinned, mounted]);

    const expanded = pinned || hovered;

    const selectPanel = (id: PanelId) => {
        setPanel(id);
        setDrawerOpen(false);
    };

    const setPinnedSafe = (next: boolean) => {
        setPinned(next);
        // Keep category open/closed state identical across pin modes
        if (!next) setHovered(false);
    };

    const toggleCat = (id: string) => {
        // Only toggle when the menu is visually expanded (pinned or hover)
        if (!expanded) return;
        setOpenCats((prev) => ({ ...prev, [id]: !prev[id] }));
    };

    const panelTitle = ALL_ITEMS.find((i) => i.id === panel)?.name || "Demo";

    /** Same tree in collapsed + expanded — only labels/pin chrome change via CSS. */
    const renderCategories = (mode: "sidebar" | "drawer") =>
        NAV_CATEGORIES.map((cat) => {
            const open = Boolean(openCats[cat.id]);
            return (
                <div key={cat.id} className="dd-cat-block mb-2">
                    <button
                        type="button"
                        className="dd-cat-toggle"
                        onClick={() => toggleCat(cat.id)}
                        title={cat.label}
                        disabled={mode === "sidebar" && !expanded}
                        aria-expanded={open}
                    >
                        <ChevronDown
                            className="dd-cat-chevron w-3.5 h-3.5 shrink-0 transition-transform"
                            style={{ transform: open ? undefined : "rotate(-90deg)" }}
                        />
                        <span className={mode === "sidebar" ? "dd-sidebar-label" : ""}>{cat.label}</span>
                    </button>
                    <div className="dd-cat-body" data-open={open}>
                        <div className="space-y-0.5 px-1">
                            {cat.items.map((item) => (
                                <NavButton key={item.id} item={item} active={panel === item.id} onSelect={selectPanel} />
                            ))}
                        </div>
                    </div>
                </div>
            );
        });

    return (
        <div className={`dd-root ${theme === "day" ? "dd-day" : "dd-night"}`} data-collapsed={!expanded}>
            <div className="dd-shell">
                <aside
                    className="dd-sidebar hidden md:flex"
                    aria-label="Navegación principal"
                    onMouseEnter={() => {
                        if (!pinned) setHovered(true);
                    }}
                    onMouseLeave={() => setHovered(false)}
                >
                    <div className="dd-sidebar-head flex items-center gap-2 px-3 pt-4 pb-3">
                        <div
                            className="w-9 h-9 rounded-xl flex items-center justify-center shrink-0"
                            style={{
                                background: "linear-gradient(135deg, var(--dd-sky), var(--dd-sky-strong))",
                                boxShadow: "0 10px 24px -12px var(--dd-sky)",
                            }}
                        >
                            <Command className="w-4 h-4 text-white" />
                        </div>
                        <div className="dd-sidebar-label min-w-0 flex-1">
                            <p className="dd-display font-semibold text-base leading-none tracking-tight">
                                Obenus <span style={{ opacity: 0.45, fontWeight: 400 }}>Hub</span>
                            </p>
                            <p className="text-[9px] uppercase tracking-[0.16em] mt-1" style={{ color: "var(--dd-muted)" }}>
                                Design system
                            </p>
                        </div>
                        {/* Keep pin slot in layout; hide visually when collapsed so head height stays stable */}
                        <button
                            type="button"
                            className="dd-pin-btn"
                            data-pinned={pinned}
                            data-visible={expanded ? "true" : "false"}
                            onClick={() => setPinnedSafe(!pinned)}
                            title={pinned ? "Desanclar (colapsar)" : "Anclar expandido"}
                            aria-label={pinned ? "Desanclar menú" : "Anclar menú"}
                            aria-pressed={pinned}
                            tabIndex={expanded ? 0 : -1}
                        >
                            <Pin className="w-3.5 h-3.5" style={{ transform: pinned ? "rotate(0deg)" : "rotate(45deg)" }} />
                        </button>
                    </div>

                    <div className="dd-sidebar-nav flex-1 overflow-y-auto px-2 pb-3 scrollbar-none">
                        {renderCategories("sidebar")}
                    </div>

                    <div className="dd-sidebar-foot p-2 border-t" style={{ borderColor: "var(--dd-border)" }}>
                        <div className="dd-card dd-card-static p-2 flex items-center gap-2">
                            <div
                                className="w-9 h-9 rounded-full flex items-center justify-center text-xs font-bold shrink-0"
                                style={{ background: "var(--dd-bg-soft)", border: "1px solid var(--dd-border)" }}
                            >
                                OB
                            </div>
                            <div className="dd-sidebar-label min-w-0">
                                <p className="dd-display text-xs font-semibold truncate">Admin demo</p>
                                <p className="text-[9px] uppercase tracking-widest font-bold" style={{ color: "var(--dd-sky-strong)" }}>
                                    ADMIN
                                </p>
                            </div>
                        </div>
                    </div>
                </aside>

                <main className="dd-main">
                    <header
                        className="h-14 md:h-16 sticky top-0 z-20 flex items-center gap-2 px-3 md:px-6 border-b backdrop-blur-2xl"
                        style={{
                            borderColor: "var(--dd-border)",
                            background: "color-mix(in srgb, var(--dd-bg) 72%, transparent)",
                        }}
                    >
                        <div className="min-w-0">
                            <p className="text-[10px] uppercase tracking-[0.16em] font-bold" style={{ color: "var(--dd-muted)" }}>
                                Demo · {panelTitle}
                            </p>
                            <p className="dd-display text-sm font-medium truncate hidden sm:block">
                                Plantilla Obenus · pin + catálogo completo
                            </p>
                        </div>
                        <div className="ml-auto flex items-center gap-2">
                            <button
                                type="button"
                                onClick={() => setTheme((t) => (t === "day" ? "night" : "day"))}
                                className="flex items-center gap-2 rounded-full border px-2 py-1.5"
                                style={{ borderColor: "var(--dd-border)", background: "var(--dd-bg-elev)" }}
                                aria-label="Alternar tema"
                            >
                                <Sun className="w-3.5 h-3.5" style={{ color: theme === "day" ? "var(--dd-sky-strong)" : "var(--dd-muted)" }} />
                                <span className="relative w-10 h-5 rounded-full" style={{ background: "var(--dd-bg-soft)" }}>
                                    <span className="dd-theme-thumb absolute top-0.5 left-0.5 w-4 h-4 rounded-full" style={{ background: "var(--dd-sky-strong)" }} />
                                </span>
                                <Moon className="w-3.5 h-3.5" style={{ color: theme === "night" ? "var(--dd-sky)" : "var(--dd-muted)" }} />
                            </button>
                        </div>
                    </header>

                    <div className="flex-1 p-4 md:p-8 max-w-6xl w-full mx-auto">
                        <DemoScreen panel={panel} onOpenNode={() => selectPanel("node-detail")} />
                        <p className="text-center text-[11px] pt-8 pb-2" style={{ color: "var(--dd-muted)" }}>
                            Demo aislada · /design-demo · catálogo plantilla para cualquier proyecto Obenus
                        </p>
                    </div>
                </main>
            </div>

            <nav className="dd-bottom md:hidden" aria-label="Accesos rápidos">
                {MOBILE_PRIMARY.map((id) => {
                    const item = ALL_ITEMS.find((i) => i.id === id)!;
                    const Icon = item.icon;
                    return (
                        <button key={id} type="button" data-active={panel === id} onClick={() => selectPanel(id)}>
                            <span className="dd-nav-ico" style={{ width: "1.85rem", height: "1.85rem" }}>
                                <Icon className="w-4 h-4" strokeWidth={2} />
                            </span>
                            {item.name.split(" ")[0]}
                        </button>
                    );
                })}
                <button type="button" onClick={() => setDrawerOpen(true)} aria-label="Más opciones">
                    <span className="dd-nav-ico" style={{ width: "1.85rem", height: "1.85rem" }}>
                        <Menu className="w-4 h-4" strokeWidth={2} />
                    </span>
                    Menú
                </button>
            </nav>

            <div className="dd-drawer md:hidden" data-open={drawerOpen}>
                <button type="button" className="dd-drawer-backdrop" aria-label="Cerrar" onClick={() => setDrawerOpen(false)} />
                <div className="dd-drawer-panel" role="dialog" aria-modal="true" aria-label="Menú completo">
                    <div className="flex items-center gap-2 mb-4">
                        <div className="w-9 h-9 rounded-xl flex items-center justify-center" style={{ background: "linear-gradient(135deg, var(--dd-sky), var(--dd-sky-strong))" }}>
                            <Command className="w-4 h-4 text-white" />
                        </div>
                        <div>
                            <p className="dd-display font-semibold">Obenus Hub</p>
                            <p className="text-[10px] uppercase tracking-widest" style={{ color: "var(--dd-muted)" }}>
                                Menú completo
                            </p>
                        </div>
                    </div>
                    {renderCategories("drawer")}
                </div>
            </div>
        </div>
    );
}
