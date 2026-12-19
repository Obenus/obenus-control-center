import { NextResponse } from "next/server";
import { prisma } from "@/lib/auth";
import { requireSessionOrApiKey } from "@/lib/access";

function csvEscape(v: string | number): string {
    const s = String(v);
    if (/[",\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
    return s;
}

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
    const auth = await requireSessionOrApiKey(req, ["metrics:read"]);
    if (auth.error) return auth.error;

    try {
        const { id: serverId } = await params;
        const server = await prisma.server.findUnique({ where: { id: serverId } });
        if (!server) return new NextResponse("Not Found", { status: 404 });

        if (auth.user.role !== "ADMIN" && server.userId !== auth.user.id) {
            return new NextResponse("Forbidden", { status: 403 });
        }

        const history = await prisma.metricHistory.findMany({
            where: {
                serverId,
                createdAt: {
                    gte: new Date(Date.now() - 24 * 60 * 60 * 1000),
                },
            },
            orderBy: { createdAt: "asc" },
            select: {
                cpu: true,
                ram: true,
                disk: true,
                createdAt: true,
            },
        });

        const url = new URL(req.url);
        if (url.searchParams.get("format") === "csv") {
            const lines = ["sampled_at,cpu,ram,disk"];
            for (const h of history) {
                lines.push(
                    [csvEscape(h.createdAt.toISOString()), csvEscape(h.cpu), csvEscape(h.ram), csvEscape(h.disk)].join(",")
                );
            }
            return new NextResponse(lines.join("\n") + "\n", {
                headers: {
                    "Content-Type": "text/csv; charset=utf-8",
                    "Content-Disposition": `attachment; filename="metrics-${serverId}.csv"`,
                },
            });
        }

        const formatted = history.map((h) => ({
            time: new Date(h.createdAt).toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" }),
            cpu: h.cpu,
            ram: h.ram,
            disk: h.disk,
        }));

        return NextResponse.json(formatted);
    } catch (error) {
        console.error(error);
        return new NextResponse("History Fetch Error", { status: 500 });
    }
}
