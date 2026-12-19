"use client";

import { signIn } from "next-auth/react";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Command, Moon, Sun } from "lucide-react";
import { useObTheme } from "@/components/providers/ThemeProvider";

export default function LoginPage() {
    const router = useRouter();
    const { theme, toggleTheme } = useObTheme();
    const [email, setEmail] = useState("");
    const [password, setPassword] = useState("");
    const [totp, setTotp] = useState("");
    const [rememberDevice, setRememberDevice] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [loading, setLoading] = useState(false);

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        setLoading(true);
        setError(null);

        const res = await signIn("credentials", {
            email,
            password,
            totp: totp || undefined,
            redirect: false,
        });

        if (res?.error) {
            setError(
                totp
                    ? "Credenciales o código 2FA incorrectos"
                    : "Acceso denegado. Si tienes 2FA, introduce el código (salvo dispositivo recordado)."
            );
            setLoading(false);
            return;
        }

        if (rememberDevice && totp.trim()) {
            try {
                await fetch("/api/account/2fa/trust-device", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ code: totp.trim() }),
                });
            } catch {
                /* no bloquear el acceso */
            }
        }

        router.push("/dashboard");
    };

    const fieldClass =
        "w-full px-5 py-3.5 rounded-xl focus:outline-none focus:ring-1 transition-all text-sm font-medium border";

    return (
        <main
            className={`dd-root ${theme === "day" ? "dd-day" : "dd-night"} min-h-screen w-full flex items-center justify-center relative overflow-hidden`}
        >
            <button
                type="button"
                onClick={toggleTheme}
                className="absolute top-4 right-4 z-20 flex items-center gap-2 rounded-full border px-2 py-1.5"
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

            <div className="w-full max-w-[420px] z-10 p-6">
                <div className="dd-card dd-card-static animated-border rounded-[2rem] p-10 flex flex-col items-center" style={{ boxShadow: "var(--dd-shadow)" }}>
                    <div className="relative mb-6 group">
                        <div
                            className="absolute inset-0 rounded-2xl blur-lg opacity-40 group-hover:opacity-60 transition-opacity duration-500"
                            style={{ background: "linear-gradient(135deg, var(--dd-sky), var(--dd-sky-strong))" }}
                        />
                        <div
                            className="relative w-16 h-16 rounded-2xl shadow-xl flex items-center justify-center border"
                            style={{
                                background: "linear-gradient(135deg, var(--dd-sky), var(--dd-sky-strong))",
                                borderColor: "var(--dd-border)",
                            }}
                        >
                            <Command className="w-8 h-8 text-white group-hover:scale-110 transition-transform duration-500" />
                        </div>
                    </div>

                    <h1 className="dd-display text-3xl font-semibold tracking-tight mb-2" style={{ color: "var(--dd-ink)" }}>
                        Obenus Control
                    </h1>
                    <p className="text-sm font-medium mb-8 text-center px-4 leading-relaxed tracking-wide" style={{ color: "var(--dd-muted)" }}>
                        Infraestructura centralizada de alto rendimiento.
                    </p>

                    <form onSubmit={handleSubmit} className="w-full space-y-5">
                        {error && (
                            <div
                                className="p-4 rounded-xl flex items-center gap-3 border"
                                style={{ background: "color-mix(in srgb, var(--dd-danger) 12%, transparent)", borderColor: "color-mix(in srgb, var(--dd-danger) 30%, transparent)" }}
                            >
                                <span className="w-2 h-2 rounded-full shrink-0" style={{ background: "var(--dd-danger)" }} />
                                <p className="text-xs font-medium tracking-wide" style={{ color: "var(--dd-danger)" }}>
                                    {error}
                                </p>
                            </div>
                        )}

                        <div className="space-y-2 group/input">
                            <label
                                className="text-[10px] font-bold uppercase tracking-widest ml-1 transition-colors"
                                style={{ color: "var(--dd-muted)" }}
                            >
                                Identidad
                            </label>
                            <input
                                type="email"
                                required
                                value={email}
                                onChange={(e) => setEmail(e.target.value)}
                                className={fieldClass}
                                style={{
                                    background: "var(--dd-bg-soft)",
                                    borderColor: "var(--dd-border)",
                                    color: "var(--dd-ink)",
                                }}
                                placeholder="admin@obenus.local"
                            />
                        </div>

                        <div className="space-y-2 group/input">
                            <label
                                className="text-[10px] font-bold uppercase tracking-widest ml-1"
                                style={{ color: "var(--dd-muted)" }}
                            >
                                Código de Acceso
                            </label>
                            <input
                                type="password"
                                required
                                value={password}
                                onChange={(e) => setPassword(e.target.value)}
                                className={fieldClass}
                                style={{
                                    background: "var(--dd-bg-soft)",
                                    borderColor: "var(--dd-border)",
                                    color: "var(--dd-ink)",
                                }}
                                placeholder="••••••••••"
                            />
                        </div>

                        <div className="space-y-2 group/input">
                            <label
                                className="text-[10px] font-bold uppercase tracking-widest ml-1"
                                style={{ color: "var(--dd-muted)" }}
                            >
                                Código 2FA (si está activo)
                            </label>
                            <input
                                type="text"
                                inputMode="numeric"
                                autoComplete="one-time-code"
                                value={totp}
                                onChange={(e) => setTotp(e.target.value)}
                                className={`${fieldClass} tracking-widest text-center`}
                                style={{
                                    background: "var(--dd-bg-soft)",
                                    borderColor: "var(--dd-border)",
                                    color: "var(--dd-ink)",
                                }}
                                placeholder="000000"
                                maxLength={6}
                            />
                        </div>

                        <label className="flex items-start gap-3 cursor-pointer select-none px-1">
                            <input
                                type="checkbox"
                                checked={rememberDevice}
                                onChange={(e) => setRememberDevice(e.target.checked)}
                                className="mt-0.5 rounded"
                            />
                            <span className="text-xs leading-relaxed" style={{ color: "var(--dd-muted)" }}>
                                Recordar este dispositivo 30 días (no pedir 2FA en este navegador)
                            </span>
                        </label>

                        <button type="submit" disabled={loading} className="dd-btn dd-btn-primary w-full mt-4 py-4 disabled:opacity-50 disabled:cursor-not-allowed">
                            {loading ? "Verificando…" : "Acceder al Sistema"}
                        </button>
                    </form>
                </div>
            </div>
        </main>
    );
}
