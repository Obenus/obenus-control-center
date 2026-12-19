import { NextResponse } from "next/server";
import { requireServerAccess, requireSessionOrApiKey } from "@/lib/access";
import { prisma } from "@/lib/auth";
import { probeOsInventory } from "@/core/inventory/osInventory";
import { logAudit } from "@/lib/audit";

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
    const auth = await requireSessionOrApiKey(req, ["inventory:read"]);
    if (auth.error) return auth.error;
    const { id } = await params;

    const server = await prisma.server.findUnique({ where: { id } });
    if (!server) return new NextResponse("Not Found", { status: 404 });
    if (auth.user.role !== "ADMIN" && server.userId !== auth.user.id) {
        return new NextResponse("Forbidden", { status: 403 });
    }

    return NextResponse.json({
        id: server.id,
        name: server.name,
        osPendingUpdates: server.osPendingUpdates,
        osRebootRequired: server.osRebootRequired,
        osDiskCritical: server.osDiskCritical,
        osInventoryAt: server.osInventoryAt,
    });
}

export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
    const { id } = await params;
    const access = await requireServerAccess(id);
    if (access.error) return access.error;

    try {
        const result = await probeOsInventory(access.server);
        await logAudit(
            access.user.id,
            "PROBE_OS_INVENTORY",
            "Server",
            access.server.id,
            `updates=${result.pendingUpdates} reboot=${result.rebootRequired} diskCrit=${result.diskCritical}`
        );
        return NextResponse.json(result);
    } catch (e: any) {
        return NextResponse.json({ error: e?.message || "Error de inventario" }, { status: 502 });
    }
}
