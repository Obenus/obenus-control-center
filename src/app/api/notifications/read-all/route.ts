import { NextResponse } from "next/server";
import { prisma } from "@/lib/auth";
import { requireSession } from "@/lib/access";

export async function POST() {
    const auth = await requireSession();
    if (auth.error) return auth.error;

    await prisma.notification.updateMany({
        where: { userId: auth.user.id, readAt: null },
        data: { readAt: new Date() },
    });

    return NextResponse.json({ ok: true });
}
