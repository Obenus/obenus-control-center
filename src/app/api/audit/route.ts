import { NextResponse } from "next/server";
import { prisma } from "@/lib/auth";
import { requireSessionOrApiKey } from "@/lib/access";

export async function GET(req: Request) {
    const auth = await requireSessionOrApiKey(req, ["audit:read"]);
    if (auth.error) return auth.error;

    const url = new URL(req.url);
    const action = (url.searchParams.get("action") || "").trim();
    const userId = (url.searchParams.get("userId") || "").trim();
    const q = (url.searchParams.get("q") || "").trim().slice(0, 120);
    const from = url.searchParams.get("from");
    const to = url.searchParams.get("to");
    const limit = Math.min(200, Math.max(1, parseInt(url.searchParams.get("limit") || "50", 10) || 50));

    const where: Record<string, unknown> = {};

    if (auth.user.role !== "ADMIN") {
        where.userId = auth.user.id;
    } else if (userId) {
        where.userId = userId;
    }

    if (action && /^[A-Z0-9_]{1,64}$/.test(action)) {
        where.action = action;
    }

    if (from || to) {
        const createdAt: Record<string, Date> = {};
        if (from) {
            const d = new Date(from);
            if (!Number.isNaN(d.getTime())) createdAt.gte = d;
        }
        if (to) {
            const d = new Date(to);
            if (!Number.isNaN(d.getTime())) createdAt.lte = d;
        }
        if (Object.keys(createdAt).length) where.createdAt = createdAt;
    }

    if (q) {
        where.OR = [
            { details: { contains: q, mode: "insensitive" } },
            { entity: { contains: q, mode: "insensitive" } },
            { entityId: { contains: q, mode: "insensitive" } },
            { action: { contains: q, mode: "insensitive" } },
        ];
    }

    const items = await prisma.auditLog.findMany({
        where,
        orderBy: { createdAt: "desc" },
        take: limit,
        include: { user: { select: { id: true, name: true, email: true } } },
    });

    return NextResponse.json({ items });
}
