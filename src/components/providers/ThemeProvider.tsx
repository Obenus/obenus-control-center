"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";

export type ObTheme = "day" | "night";

type ThemeCtx = {
    theme: ObTheme;
    setTheme: (t: ObTheme) => void;
    toggleTheme: () => void;
};

const Ctx = createContext<ThemeCtx | null>(null);
const STORAGE_KEY = "obenus-theme";

export function ThemeProvider({ children }: { children: React.ReactNode }) {
    const [theme, setThemeState] = useState<ObTheme>("night");
    const [ready, setReady] = useState(false);

    useEffect(() => {
        const saved = localStorage.getItem(STORAGE_KEY);
        const initial: ObTheme = saved === "day" || saved === "night" ? saved : "night";
        setThemeState(initial);
        document.documentElement.dataset.theme = initial;
        document.documentElement.classList.toggle("dark", initial === "night");
        setReady(true);
    }, []);

    const setTheme = useCallback((t: ObTheme) => {
        setThemeState(t);
        localStorage.setItem(STORAGE_KEY, t);
        document.documentElement.dataset.theme = t;
        document.documentElement.classList.toggle("dark", t === "night");
    }, []);

    const toggleTheme = useCallback(() => {
        setTheme(theme === "day" ? "night" : "day");
    }, [setTheme, theme]);

    const value = useMemo(() => ({ theme, setTheme, toggleTheme }), [theme, setTheme, toggleTheme]);

    // Avoid flash: still render children; theme applies as soon as effect runs
    void ready;

    return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useObTheme() {
    const ctx = useContext(Ctx);
    if (!ctx) throw new Error("useObTheme must be used within ThemeProvider");
    return ctx;
}
