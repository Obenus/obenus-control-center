import { NextResponse } from "next/server";
import * as bcrypt from "bcryptjs";
import { prisma } from "@/lib/auth";
import { requireSession } from "@/lib/access";
import { logAudit } from "@/lib/audit";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function validatePassword(password: unknown): string | null {
    if (typeof password !== "string" || password.length < 10 || password.length > 200) {
        return "La contraseña debe tener entre 10 y 200 caracteres";
    }
    return null;
}

export async function GET() {
    const auth = await requireSession();
    if (auth.error) return auth.error;

    const user = await prisma.user.findUnique({
        where: { id: auth.user.id },
        select: {
            id: true,
            name: true,
            email: true,
            role: true,
            totpEnabled: true,
            createdAt: true,
            updatedAt: true,
        },
    });
    if (!user) return NextResponse.json({ error: "Usuario no encontrado" }, { status: 404 });
    return NextResponse.json(user);
}

export async function PATCH(req: Request) {
    const auth = await requireSession();
    if (auth.error) return auth.error;

    try {
        const body = await req.json().catch(() => ({}));
        const name = body.name;
        const email = body.email;
        const currentPassword = body.currentPassword;
        const newPassword = body.newPassword;

        const existing = await prisma.user.findUnique({ where: { id: auth.user.id } });
        if (!existing) return NextResponse.json({ error: "Usuario no encontrado" }, { status: 404 });

        const data: { name?: string; email?: string; passwordHash?: string } = {};
        const changes: string[] = [];

        if (name !== undefined) {
            if (typeof name !== "string" || !name.trim() || name.length > 120) {
                return NextResponse.json({ error: "Nombre inválido" }, { status: 400 });
            }
            const trimmed = name.trim();
            if (trimmed !== existing.name) {
                data.name = trimmed;
                changes.push("nombre");
            }
        }

        if (email !== undefined) {
            if (typeof email !== "string" || !EMAIL_RE.test(email)) {
                return NextResponse.json({ error: "Email inválido" }, { status: 400 });
            }
            const normalized = email.toLowerCase().trim();
            if (normalized !== existing.email) {
                const taken = await prisma.user.findFirst({
                    where: { email: normalized, NOT: { id: auth.user.id } },
                    select: { id: true },
                });
                if (taken) {
                    return NextResponse.json({ error: "Ese email ya está en uso" }, { status: 409 });
                }
                data.email = normalized;
                changes.push("email");
            }
        }

        if (newPassword !== undefined && newPassword !== "") {
            if (typeof currentPassword !== "string" || !currentPassword) {
                return NextResponse.json({ error: "Indica la contraseña actual" }, { status: 400 });
            }
            const ok = await bcrypt.compare(currentPassword, existing.passwordHash);
            if (!ok) {
                return NextResponse.json({ error: "Contraseña actual incorrecta" }, { status: 400 });
            }
            const pwdErr = validatePassword(newPassword);
            if (pwdErr) return NextResponse.json({ error: pwdErr }, { status: 400 });
            if (await bcrypt.compare(newPassword, existing.passwordHash)) {
                return NextResponse.json({ error: "La nueva contraseña debe ser distinta" }, { status: 400 });
            }
            data.passwordHash = await bcrypt.hash(newPassword, 12);
            changes.push("contraseña");
        }

        if (Object.keys(data).length === 0) {
            return NextResponse.json({
                id: existing.id,
                name: existing.name,
                email: existing.email,
                role: existing.role,
                totpEnabled: existing.totpEnabled,
                message: "Sin cambios",
            });
        }

        const updated = await prisma.user.update({
            where: { id: auth.user.id },
            data,
            select: {
                id: true,
                name: true,
                email: true,
                role: true,
                totpEnabled: true,
                updatedAt: true,
            },
        });

        await logAudit(
            auth.user.id,
            "UPDATE_PROFILE",
            "User",
            auth.user.id,
            `Perfil actualizado: ${changes.join(", ")}`,
            undefined
        );

        return NextResponse.json(updated);
    } catch {
        return new NextResponse("Internal Error", { status: 500 });
    }
}
