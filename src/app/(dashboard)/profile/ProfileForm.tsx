"use client";

import { useEffect, useState } from "react";
import { useSession } from "next-auth/react";
import { Loader2, Save, UserRound } from "lucide-react";

type Profile = {
    id: string;
    name: string;
    email: string;
    role: string;
    totpEnabled: boolean;
};

export function ProfileForm() {
    const { update } = useSession();
    const [profile, setProfile] = useState<Profile | null>(null);
    const [name, setName] = useState("");
    const [email, setEmail] = useState("");
    const [currentPassword, setCurrentPassword] = useState("");
    const [newPassword, setNewPassword] = useState("");
    const [confirmPassword, setConfirmPassword] = useState("");
    const [msg, setMsg] = useState<string | null>(null);
    const [err, setErr] = useState<string | null>(null);
    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);

    const load = async () => {
        setLoading(true);
        setErr(null);
        try {
            const res = await fetch("/api/account/profile");
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                setErr(data.error || "No se pudo cargar el perfil");
                setLoading(false);
                return;
            }
            setProfile(data);
            setName(data.name || "");
            setEmail(data.email || "");
        } catch {
            setErr("Error de red al cargar el perfil");
        }
        setLoading(false);
    };

    useEffect(() => {
        load();
    }, []);

    const save = async (e: React.FormEvent) => {
        e.preventDefault();
        setMsg(null);
        setErr(null);

        if (newPassword || confirmPassword) {
            if (newPassword !== confirmPassword) {
                setErr("La confirmación de contraseña no coincide");
                return;
            }
            if (!currentPassword) {
                setErr("Indica la contraseña actual para cambiarla");
                return;
            }
        }

        setSaving(true);
        try {
            const body: Record<string, string> = { name, email };
            if (newPassword) {
                body.currentPassword = currentPassword;
                body.newPassword = newPassword;
            }
            const res = await fetch("/api/account/profile", {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(body),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                setErr(data.error || "No se pudo guardar");
                setSaving(false);
                return;
            }
            setProfile((prev) => (prev ? { ...prev, ...data } : data));
            setName(data.name || name);
            setEmail(data.email || email);
            setCurrentPassword("");
            setNewPassword("");
            setConfirmPassword("");
            setMsg(data.message === "Sin cambios" ? "Sin cambios" : "Perfil actualizado");
            await update({ name: data.name, email: data.email });
        } catch {
            setErr("Error de red al guardar");
        }
        setSaving(false);
    };

    if (loading) {
        return (
            <div className="glass-card rounded-2xl p-10 flex items-center justify-center gap-2 text-slate-400">
                <Loader2 className="w-5 h-5 animate-spin" /> Cargando perfil…
            </div>
        );
    }

    const fieldClass =
        "w-full px-4 py-3 rounded-xl border text-sm font-medium outline-none focus:border-sky-500/50 transition-colors bg-black/40 border-white/10 text-slate-200";

    return (
        <form onSubmit={save} className="glass-card animated-border rounded-2xl p-6 md:p-8 space-y-6">
            <div className="flex items-start gap-3">
                <div
                    className="w-12 h-12 rounded-2xl flex items-center justify-center shrink-0 text-lg font-bold"
                    style={{ background: "linear-gradient(135deg, var(--dd-sky, #38bdf8), var(--dd-sky-strong, #0ea5e9))", color: "#fff" }}
                >
                    {(name || profile?.name || "?").slice(0, 1).toUpperCase()}
                </div>
                <div>
                    <h2 className="text-lg font-semibold text-white flex items-center gap-2 font-display">
                        <UserRound className="w-5 h-5 text-sky-400" /> Datos de cuenta
                    </h2>
                    <p className="text-sm text-slate-400 mt-1">
                        Rol: <span className="text-sky-400 font-semibold uppercase tracking-wide">{profile?.role}</span>
                        {profile?.totpEnabled ? " · 2FA activo" : " · 2FA inactivo"}
                    </p>
                </div>
            </div>

            {err && (
                <p className="text-xs rounded-xl px-3 py-2 border border-red-500/30 bg-red-500/10 text-red-400">{err}</p>
            )}
            {msg && (
                <p className="text-xs rounded-xl px-3 py-2 border border-sky-500/30 bg-sky-500/10 text-sky-300">{msg}</p>
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-2">
                    <label className="text-[10px] font-bold uppercase tracking-widest text-slate-500">Nombre</label>
                    <input className={fieldClass} value={name} onChange={(e) => setName(e.target.value)} required maxLength={120} autoComplete="name" />
                </div>
                <div className="space-y-2">
                    <label className="text-[10px] font-bold uppercase tracking-widest text-slate-500">Email</label>
                    <input
                        className={fieldClass}
                        type="email"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        required
                        autoComplete="email"
                    />
                </div>
            </div>

            <div className="border-t border-white/5 pt-5 space-y-4">
                <div>
                    <h3 className="text-sm font-semibold text-white font-display">Cambiar contraseña</h3>
                    <p className="text-xs text-slate-500 mt-1">Opcional. Mínimo 10 caracteres. Requiere la contraseña actual.</p>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                    <div className="space-y-2">
                        <label className="text-[10px] font-bold uppercase tracking-widest text-slate-500">Actual</label>
                        <input
                            className={fieldClass}
                            type="password"
                            value={currentPassword}
                            onChange={(e) => setCurrentPassword(e.target.value)}
                            autoComplete="current-password"
                        />
                    </div>
                    <div className="space-y-2">
                        <label className="text-[10px] font-bold uppercase tracking-widest text-slate-500">Nueva</label>
                        <input
                            className={fieldClass}
                            type="password"
                            value={newPassword}
                            onChange={(e) => setNewPassword(e.target.value)}
                            autoComplete="new-password"
                            minLength={newPassword ? 10 : undefined}
                        />
                    </div>
                    <div className="space-y-2">
                        <label className="text-[10px] font-bold uppercase tracking-widest text-slate-500">Confirmar</label>
                        <input
                            className={fieldClass}
                            type="password"
                            value={confirmPassword}
                            onChange={(e) => setConfirmPassword(e.target.value)}
                            autoComplete="new-password"
                        />
                    </div>
                </div>
            </div>

            <div className="flex justify-end">
                <button type="submit" disabled={saving} className="dd-btn dd-btn-primary disabled:opacity-50">
                    {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                    {saving ? "Guardando…" : "Guardar cambios"}
                </button>
            </div>
        </form>
    );
}
