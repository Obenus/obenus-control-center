import { NextResponse } from "next/server";
import { prisma } from "@/lib/auth";
import { requireSession } from "@/lib/access";

export async function PATCH(_req: Request, { params }: { params: Promise<{ id: string }> }) {
    const auth = await requireSession();
    if (auth.error) return auth.error;
    const { id } = await params;

    const row = await prisma.notification.findFirst({
        where: { id, userId: auth.user.id },
    });
    if (!row) return NextResponse.json({ error: "No encontrada" }, { status: 404 });

    const updated = await prisma.notification.update({
        where: { id },
        data: { readAt: new Date() },
    });
    return NextResponse.json(updated);
}

export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
    const auth = await requireSession();
    if (auth.error) return auth.error;
    const { id } = await params;

    const row = await prisma.notification.findFirst({
        where: { id, userId: auth.user.id },
        select: { id: true },
    });
    if (!row) return NextResponse.json({ error: "No encontrada" }, { status: 404 });

    await prisma.notification.delete({ where: { id } });
    return NextResponse.json({ ok: true });
}
