import { NextResponse } from "next/server";
import { prisma } from "@/lib/auth";
import { requireSession, requireSessionOrApiKey } from "@/lib/access";

export async function GET(req: Request) {
    const auth = await requireSessionOrApiKey(req, ["notifications:read"]);
    if (auth.error) return auth.error;

    const url = new URL(req.url);
    const unreadOnly = url.searchParams.get("unread") === "1";
    const limit = Math.min(100, Math.max(1, parseInt(url.searchParams.get("limit") || "40", 10) || 40));

    const items = await prisma.notification.findMany({
        where: {
            userId: auth.user.id,
            ...(unreadOnly ? { readAt: null } : {}),
        },
        orderBy: { createdAt: "desc" },
        take: limit,
        include: { server: { select: { id: true, name: true } } },
    });

    const unreadCount = await prisma.notification.count({
        where: { userId: auth.user.id, readAt: null },
    });

    return NextResponse.json({ items, unreadCount });
}

/** Borra todos los avisos del usuario (leídos y no leídos). */
export async function DELETE() {
    const auth = await requireSession();
    if (auth.error) return auth.error;

    const result = await prisma.notification.deleteMany({
        where: { userId: auth.user.id },
    });
    return NextResponse.json({ ok: true, deleted: result.count });
}
