import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions, prisma } from "@/lib/auth";
import { ackNovaAlert, persistProbe, probeServerNova } from "@/core/nova/novaService";
import { logAudit } from "@/lib/audit";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
    const session = await getServerSession(authOptions);
    if (!session || (session.user as any).role !== "ADMIN") {
        return new NextResponse("Unauthorized", { status: 401 });
    }

    const { id } = await params;
    const server = await prisma.server.findUnique({ where: { id } });
    if (!server) return new NextResponse("Not Found", { status: 404 });

    try {
        const body = await req.json();
        const key = String(body.key || body.alertKey || "").trim();
        if (!key) return NextResponse.json({ error: "key requerido" }, { status: 400 });
        const by = String((session.user as any).email || (session.user as any).name || "admin");
        await ackNovaAlert(server, key, { by, note: typeof body.note === "string" ? body.note : "" });
        const probe = await probeServerNova(server);
        await persistProbe(server.id, probe);
        await logAudit(
            (session.user as any).id,
            "NOVA_ACK_ALERT",
            "Server",
            id,
            `Ack ${key}`,
            req.headers.get("x-forwarded-for") || undefined
        );
        return NextResponse.json({
            success: true,
            key,
            activeAlerts: probe.activeAlerts,
            alertList: probe.alertList,
            monitoringStatus: probe.monitoringStatus,
        });
    } catch (e: any) {
        console.error("NOVA ack error:", e?.message);
        return NextResponse.json({ error: e?.message || "Error" }, { status: 500 });
    }
}
