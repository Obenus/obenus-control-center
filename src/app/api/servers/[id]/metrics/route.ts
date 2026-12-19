import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions, prisma } from "@/lib/auth";
import { fetchServerMetrics } from "@/core/metrics/collector";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
    const session = await getServerSession(authOptions);
    if (!session) return new NextResponse("Unauthorized", { status: 401 });

    try {
        const { id: serverId } = await params;
        const server = await prisma.server.findUnique({ where: { id: serverId } });
        if (!server) return new NextResponse("Not Found", { status: 404 });

        if ((session.user as any).role !== "ADMIN" && server.userId !== (session.user as any).id) {
            return new NextResponse("Unauthorized", { status: 401 });
        }

        const m = await fetchServerMetrics(server);

        return NextResponse.json({
            cpu: `${m.cpu}%`,
            ram: `${m.ram}%`,
            disk: `${m.disk}%`,
            cpuPct: m.cpu,
            ramPct: m.ram,
            diskPct: m.disk,
            cores: m.cores,
            ramUsedMb: m.ramUsedMb,
            ramTotalMb: m.ramTotalMb,
            diskUsedGb: m.diskUsedGb,
            diskTotalGb: m.diskTotalGb,
            load1: m.load1,
            load5: m.load5,
            load15: m.load15,
            uptimeSeconds: m.uptimeSeconds,
            sampledAt: new Date().toISOString(),
        });
    } catch (error) {
        console.error(error);
        return new NextResponse("Fetch Metrics Error", { status: 500 });
    }
}
