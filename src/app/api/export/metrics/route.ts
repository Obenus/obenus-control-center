import { NextResponse } from "next/server";
import { prisma } from "@/lib/auth";
import { requireSessionOrApiKey } from "@/lib/access";

function csvEscape(v: string | number): string {
    const s = String(v);
    if (/[",\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
    return s;
}

export async function GET(req: Request) {
    const auth = await requireSessionOrApiKey(req, ["export:read", "metrics:read"]);
    if (auth.error) return auth.error;

    const url = new URL(req.url);
    const idsRaw = (url.searchParams.get("ids") || "").split(",").map((x) => x.trim()).filter(Boolean);
    const ids = idsRaw.slice(0, 20);
    if (!ids.length) {
        return NextResponse.json({ error: "ids requerido" }, { status: 400 });
    }

    const servers = await prisma.server.findMany({
        where: {
            id: { in: ids },
            ...(auth.user.role === "ADMIN" ? {} : { userId: auth.user.id }),
        },
        select: { id: true, name: true },
    });
    if (!servers.length) return new NextResponse("Not Found", { status: 404 });

    const allowed = new Set(servers.map((s) => s.id));
    const nameById = Object.fromEntries(servers.map((s) => [s.id, s.name]));

    const history = await prisma.metricHistory.findMany({
        where: {
            serverId: { in: [...allowed] },
            createdAt: { gte: new Date(Date.now() - 24 * 60 * 60 * 1000) },
        },
        orderBy: [{ serverId: "asc" }, { createdAt: "asc" }],
    });

    const lines = ["server_id,server_name,sampled_at,cpu,ram,disk"];
    for (const h of history) {
        lines.push(
            [
                csvEscape(h.serverId),
                csvEscape(nameById[h.serverId] || ""),
                csvEscape(h.createdAt.toISOString()),
                csvEscape(h.cpu),
                csvEscape(h.ram),
                csvEscape(h.disk),
            ].join(",")
        );
    }

    return new NextResponse(lines.join("\n") + "\n", {
        status: 200,
        headers: {
            "Content-Type": "text/csv; charset=utf-8",
            "Content-Disposition": `attachment; filename="metrics-export.csv"`,
        },
    });
}
