import { NextResponse } from "next/server";
import { prisma } from "@/lib/auth";
import { requireSession } from "@/lib/access";
import { logAudit } from "@/lib/audit";

export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
    const auth = await requireSession();
    if (auth.error) return auth.error;
    const { id } = await params;

    const row = await prisma.apiKey.findFirst({ where: { id, userId: auth.user.id } });
    if (!row) return NextResponse.json({ error: "No encontrada" }, { status: 404 });

    await prisma.apiKey.update({
        where: { id },
        data: { revokedAt: new Date() },
    });
    await logAudit(auth.user.id, "REVOKE_API_KEY", "ApiKey", id, `Revocada ${row.keyPrefix}…`);

    return NextResponse.json({ ok: true });
}
