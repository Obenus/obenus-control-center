import { NextResponse } from "next/server";
import { prisma } from "@/lib/auth";
import { requireSessionOrApiKey } from "@/lib/access";

export async function GET(req: Request) {
    const auth = await requireSessionOrApiKey(req, ["inventory:read"]);
    if (auth.error) return auth.error;

    const where = auth.user.role === "ADMIN" ? {} : { userId: auth.user.id };
    const servers = await prisma.server.findMany({
        where,
        orderBy: [{ isFavorite: "desc" }, { name: "asc" }],
        select: {
            id: true,
            name: true,
            ip: true,
            os: true,
            status: true,
            isFavorite: true,
            tags: true,
            osPendingUpdates: true,
            osRebootRequired: true,
            osDiskCritical: true,
            osInventoryAt: true,
        },
    });

    return NextResponse.json({
        items: servers.map((s) => ({
            ...s,
            tags: (() => {
                try {
                    return JSON.parse(s.tags || "[]");
                } catch {
                    return [];
                }
            })(),
        })),
    });
}
