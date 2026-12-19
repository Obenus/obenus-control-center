"use client";

import { useSession, signOut } from "next-auth/react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import {
    Activity,
    Bell,
    CalendarClock,
    ChevronDown,
    ClipboardList,
    Command,
    GitCompare,
    HardDrive,
    KeyRound,
    LayoutDashboard,
    Loader2,
    LogOut,
    Menu,
    Moon,
    Pin,
    Radar,
    Server,
    Settings,
    Sun,
    UserRound,
    Users,
    type LucideIcon,
} from "lucide-react";
import { useObTheme } from "@/components/providers/ThemeProvider";
import NotificationsBell from "@/components/shell/NotificationsBell";

type NavItem = { name: string; href: string; icon: LucideIcon };
type NavCategory = { id: string; label: string; items: NavItem[] };

function buildNav(isAdmin: boolean): NavCategory[] {
    return [
        {
            id: "ops",
            label: "Operaciones",
            items: [
                { name: "Resumen", href: "/dashboard", icon: LayoutDashboard },
                { name: "Nodos", href: "/servers", icon: Server },
                { name: "Avisos", href: "/notifications", icon: Bell },
                ...(isAdmin ? [{ name: "NOVA", href: "/nova", icon: Radar }] : []),
            ],
        },
        {
            id: "data",
            label: "Datos",
            items: [
                { name: "Métricas", href: "/monitoring", icon: Activity },
                { name: "Auditoría", href: "/audit", icon: ClipboardList },
                { name: "Inventario", href: "/inventory", icon: HardDrive },
                { name: "Comparar", href: "/compare", icon: GitCompare },
                ...(isAdmin ? [{ name: "Rutinas", href: "/schedules", icon: CalendarClock }] : []),
            ],
        },
        {
            id: "system",
            label: "Sistema",
            items: [
                { name: "Perfil", href: "/profile", icon: UserRound },
                { name: "API keys", href: "/api-keys", icon: KeyRound },
                ...(isAdmin ? [{ name: "Identidades", href: "/users", icon: Users }] : []),
                ...(isAdmin ? [{ name: "Configuración", href: "/settings", icon: Settings }] : []),
            ],
        },
    ];
}

const MOBILE_HREFS = ["/dashboard", "/servers", "/monitoring", "/settings"];
const PIN_KEY = "obenus-sidebar-pinned";
const CATS_KEY = "obenus-sidebar-cats";

export default function AppShell({ children }: { children: React.ReactNode }) {
    const { data: session, status } = useSession();
    const pathname = usePathname();
    const { theme, toggleTheme } = useObTheme();
    const isAdmin = (session?.user as any)?.role === "ADMIN";
    const categories = buildNav(isAdmin);
    const allItems = categories.flatMap((c) => c.items);

    const [pinned, setPinned] = useState(true);
    const [hovered, setHovered] = useState(false);
    const [drawerOpen, setDrawerOpen] = useState(false);
    const [openCats, setOpenCats] = useState<Record<string, boolean>>({
        ops: true,
        data: true,
        system: true,
    });
    const [mounted, setMounted] = useState(false);

    useEffect(() => {
        const p = localStorage.getItem(PIN_KEY);
        if (p === "0") setPinned(false);
        if (p === "1") setPinned(true);
        try {
            const raw = localStorage.getItem(CATS_KEY);
            if (raw) {
                const parsed = JSON.parse(raw);
                if (parsed && typeof parsed === "object") setOpenCats((prev) => ({ ...prev, ...parsed }));
            }
        } catch {
            /* ignore */
        }
        setMounted(true);
    }, []);

    useEffect(() => {
        if (!mounted) return;
        localStorage.setItem(PIN_KEY, pinned ? "1" : "0");
    }, [pinned, mounted]);

    useEffect(() => {
        if (!mounted) return;
        localStorage.setItem(CATS_KEY, JSON.stringify(openCats));
    }, [openCats, mounted]);

    if (status === "loading") {
        return (
            <div className="min-h-screen flex items-center justify-center" style={{ background: "var(--ob-bg, #050508)" }}>
                <Loader2 className="w-8 h-8 animate-spin text-sky-400" />
            </div>
        );
    }

    const expanded = pinned || hovered;

    const setPinnedSafe = (next: boolean) => {
        setPinned(next);
        if (!next) setHovered(false);
    };

    const toggleCat = (id: string) => {
        if (!expanded) return;
        setOpenCats((prev) => ({ ...prev, [id]: !prev[id] }));
    };

    const isActive = (href: string) => pathname === href || pathname.startsWith(`${href}/`);

    const renderCategories = (mode: "sidebar" | "drawer") =>
        categories.map((cat) => {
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
                            {cat.items.map((item) => {
                                const Icon = item.icon;
                                const active = isActive(item.href);
                                return (
                                    <Link
                                        key={item.href}
                                        href={item.href}
                                        className="dd-nav-btn"
                                        data-active={active}
                                        title={item.name}
                                        aria-label={item.name}
                                        onClick={() => setDrawerOpen(false)}
                                    >
                                        <span className="dd-nav-ico">
                                            <Icon className="w-4 h-4" strokeWidth={2} />
                                        </span>
                                        <span className="dd-sidebar-label dd-display text-sm tracking-wide">{item.name}</span>
                                    </Link>
                                );
                            })}
                        </div>
                    </div>
                </div>
            );
        });

    const mobileItems = MOBILE_HREFS.map((href) => allItems.find((i) => i.href === href)).filter(Boolean) as NavItem[];

    return (
        <div
            className={`dd-root ${theme === "day" ? "dd-day" : "dd-night"}`}
            data-collapsed={!expanded}
        >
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
                                Control Center
                            </p>
                        </div>
                        <button
                            type="button"
                            className="dd-pin-btn"
                            data-pinned={pinned}
                            data-visible={expanded ? "true" : "false"}
                            onClick={() => setPinnedSafe(!pinned)}
                            title={pinned ? "Desanclar menú" : "Anclar menú"}
                            aria-label={pinned ? "Desanclar menú" : "Anclar menú"}
                            aria-pressed={pinned}
                            tabIndex={expanded ? 0 : -1}
                        >
                            <Pin className="w-3.5 h-3.5" style={{ transform: pinned ? "rotate(0deg)" : "rotate(45deg)" }} />
                        </button>
                    </div>

                    <div className="dd-sidebar-nav flex-1 overflow-y-auto px-2 pb-3 scrollbar-none">{renderCategories("sidebar")}</div>

                    <div className="dd-sidebar-foot p-2 border-t" style={{ borderColor: "var(--dd-border)" }}>
                        <Link href="/profile" className="dd-card dd-card-static p-2 flex items-center gap-2" title="Mi perfil" onClick={() => setDrawerOpen(false)}>
                            <div
                                className="w-9 h-9 rounded-full flex items-center justify-center text-xs font-bold shrink-0"
                                style={{ background: "var(--dd-bg-soft)", border: "1px solid var(--dd-border)" }}
                            >
                                {session?.user?.name?.[0]?.toUpperCase() || "U"}
                            </div>
                            <div className="dd-sidebar-label min-w-0 flex-1">
                                <p className="dd-display text-xs font-semibold truncate">{session?.user?.name}</p>
                                <p className="text-[9px] uppercase tracking-widest font-bold" style={{ color: "var(--dd-sky-strong)" }}>
                                    {(session?.user as any)?.role}
                                </p>
                            </div>
                        </Link>
                        {expanded ? (
                            <button type="button" onClick={() => signOut()} className="dd-btn dd-btn-ghost w-full mt-2" title="Cerrar sesión">
                                <LogOut className="w-3.5 h-3.5" />
                                Salir
                            </button>
                        ) : null}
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
                        <div className="md:hidden dd-display font-semibold flex items-center gap-2">
                            <Command className="w-5 h-5" style={{ color: "var(--dd-sky-strong)" }} />
                            Obenus Hub
                        </div>
                        <div className="ml-auto flex items-center gap-2">
                            <NotificationsBell />
                            <button
                                type="button"
                                onClick={toggleTheme}
                                className="flex items-center gap-2 rounded-full border px-2 py-1.5"
                                style={{ borderColor: "var(--dd-border)", background: "var(--dd-bg-elev)" }}
                                aria-label="Alternar tema"
                            >
                                <Sun className="w-3.5 h-3.5" style={{ color: theme === "day" ? "var(--dd-sky-strong)" : "var(--dd-muted)" }} />
                                <span className="relative w-10 h-5 rounded-full" style={{ background: "var(--dd-bg-soft)" }}>
                                    <span
                                        className="dd-theme-thumb absolute top-0.5 left-0.5 w-4 h-4 rounded-full"
                                        style={{ background: "var(--dd-sky-strong)" }}
                                    />
                                </span>
                                <Moon className="w-3.5 h-3.5" style={{ color: theme === "night" ? "var(--dd-sky)" : "var(--dd-muted)" }} />
                            </button>
                        </div>
                    </header>

                    <div className="flex-1 p-4 md:p-8 max-w-6xl w-full mx-auto">{children}</div>
                </main>
            </div>

            <nav className="dd-bottom md:hidden" aria-label="Accesos rápidos">
                {mobileItems.map((item) => {
                    const Icon = item.icon;
                    return (
                        <Link key={item.href} href={item.href} data-active={isActive(item.href)}>
                            <span className="dd-nav-ico" style={{ width: "1.85rem", height: "1.85rem" }}>
                                <Icon className="w-4 h-4" strokeWidth={2} />
                            </span>
                            {item.name.split(" ")[0]}
                        </Link>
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
                        <div
                            className="w-9 h-9 rounded-xl flex items-center justify-center"
                            style={{ background: "linear-gradient(135deg, var(--dd-sky), var(--dd-sky-strong))" }}
                        >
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
                    <button type="button" className="dd-btn dd-btn-danger w-full mt-4" onClick={() => signOut()}>
                        <LogOut className="w-3.5 h-3.5" /> Cerrar sesión
                    </button>
                </div>
            </div>
        </div>
    );
}
