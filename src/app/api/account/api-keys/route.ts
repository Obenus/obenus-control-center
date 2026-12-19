import { NextResponse } from "next/server";
import { prisma } from "@/lib/auth";
import { requireSession } from "@/lib/access";
import { logAudit } from "@/lib/audit";
import { isReadScope, mintApiKeySecret, READ_SCOPES, type ReadScope } from "@/lib/apiKeys";

export async function GET() {
    const auth = await requireSession();
    if (auth.error) return auth.error;

    const keys = await prisma.apiKey.findMany({
        where: { userId: auth.user.id },
        orderBy: { createdAt: "desc" },
        select: {
            id: true,
            name: true,
            keyPrefix: true,
            scopes: true,
            lastUsedAt: true,
            expiresAt: true,
            revokedAt: true,
            createdAt: true,
        },
    });
    return NextResponse.json(keys);
}

export async function POST(req: Request) {
    const auth = await requireSession();
    if (auth.error) return auth.error;
    if (auth.user.viaApiKey) {
        return NextResponse.json({ error: "No se pueden crear keys con una API key" }, { status: 403 });
    }

    const body = await req.json().catch(() => ({}));
    const name = typeof body.name === "string" ? body.name.trim().slice(0, 80) : "";
    if (!name) return NextResponse.json({ error: "Nombre requerido" }, { status: 400 });

    let scopes: ReadScope[] = [...READ_SCOPES];
    if (Array.isArray(body.scopes)) {
        scopes = body.scopes.filter((s: unknown): s is ReadScope => typeof s === "string" && isReadScope(s));
        if (!scopes.length) {
            return NextResponse.json({ error: "Scopes inválidos (solo lectura)" }, { status: 400 });
        }
    }

    let expiresAt: Date | null = null;
    if (body.expiresAt) {
        const d = new Date(body.expiresAt);
        if (Number.isNaN(d.getTime()) || d.getTime() <= Date.now()) {
            return NextResponse.json({ error: "Fecha de expiración inválida" }, { status: 400 });
        }
        expiresAt = d;
    }

    const { secret, prefix, hash } = await mintApiKeySecret();
    const row = await prisma.apiKey.create({
        data: {
            userId: auth.user.id,
            name,
            keyPrefix: prefix,
            keyHash: hash,
            scopes: JSON.stringify(scopes),
            expiresAt,
        },
        select: {
            id: true,
            name: true,
            keyPrefix: true,
            scopes: true,
            expiresAt: true,
            createdAt: true,
        },
    });

    await logAudit(auth.user.id, "CREATE_API_KEY", "ApiKey", row.id, `Key ${prefix}… scopes=${scopes.join(",")}`);

    return NextResponse.json({ ...row, secret });
}
