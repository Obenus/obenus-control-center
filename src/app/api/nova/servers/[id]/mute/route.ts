import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions, prisma } from "@/lib/auth";
import { muteNovaAlert, persistProbe, probeServerNova } from "@/core/nova/novaService";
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
        const minutes = Number(body.minutes ?? body.durationMinutes ?? 60);
        if (!key) {
            return NextResponse.json({ error: "key requerido" }, { status: 400 });
        }
        await muteNovaAlert(server, key, minutes);
        const probe = await probeServerNova(server);
        await persistProbe(server.id, probe);
        await logAudit(
            (session.user as any).id,
            "NOVA_MUTE_ALERT",
            "Server",
            id,
            `Mute ${key} ${minutes}m`,
            req.headers.get("x-forwarded-for") || undefined
        );
        return NextResponse.json({
            success: true,
            key,
            minutes,
            activeAlerts: probe.activeAlerts,
            alertList: probe.alertList,
            monitoringStatus: probe.monitoringStatus,
        });
    } catch (e: any) {
        console.error("NOVA mute error:", e?.message);
        return NextResponse.json({ error: e?.message || "Error" }, { status: 500 });
    }
}
