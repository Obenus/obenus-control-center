import { NextResponse } from "next/server";
import { prisma } from "@/lib/auth";
import { tasksQueue } from "@/lib/queue";
import { requireServerAccess, requireSessionOrApiKey } from "@/lib/access";
import { logAudit } from "@/lib/audit";

function csvEscape(v: string | number | null | undefined): string {
    const s = v == null ? "" : String(v);
    if (/[",\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
    return s;
}

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
    try {
        const { id: serverId } = await params;
        const access = await requireServerAccess(serverId);
        if (access.error) return access.error;

        const body = await req.json();
        const taskName = typeof body.taskName === "string" ? body.taskName.trim() : "";
        if (!taskName || taskName.length > 120) {
            return NextResponse.json({ error: "Tarea inválida" }, { status: 400 });
        }

        const remoteTask = await prisma.remoteTask.findFirst({ where: { name: taskName } });
        if (!remoteTask) {
            return NextResponse.json({ error: "Tarea no autorizada" }, { status: 400 });
        }

        const job = await tasksQueue.add("execute-task", {
            serverId,
            userId: access.user.id,
            taskName,
        });

        await logAudit(
            access.user.id,
            "RUN_TASK",
            "Server",
            serverId,
            taskName,
            req.headers.get("x-forwarded-for") || undefined
        );

        return NextResponse.json({ jobId: job.id, queued: true });
    } catch {
        return new NextResponse("Internal Error", { status: 500 });
    }
}

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
    try {
        const { id: serverId } = await params;
        const url = new URL(req.url);
        const asCsv = url.searchParams.get("format") === "csv";

        if (asCsv) {
            const auth = await requireSessionOrApiKey(req, ["export:read"]);
            if (auth.error) return auth.error;
            const server = await prisma.server.findUnique({ where: { id: serverId } });
            if (!server) return new NextResponse("Not Found", { status: 404 });
            if (auth.user.role !== "ADMIN" && server.userId !== auth.user.id) {
                return new NextResponse("Forbidden", { status: 403 });
            }
            const taskLogs = await prisma.taskLog.findMany({
                where: { serverId },
                orderBy: { startedAt: "desc" },
                take: 500,
            });
            const lines = ["id,task_name,status,exit_code,started_at,finished_at,duration_ms"];
            for (const t of taskLogs) {
                lines.push(
                    [
                        csvEscape(t.id),
                        csvEscape(t.taskName),
                        csvEscape(t.status),
                        csvEscape(t.exitCode),
                        csvEscape(t.startedAt.toISOString()),
                        csvEscape(t.finishedAt?.toISOString()),
                        csvEscape(t.durationMs),
                    ].join(",")
                );
            }
            return new NextResponse(lines.join("\n") + "\n", {
                headers: {
                    "Content-Type": "text/csv; charset=utf-8",
                    "Content-Disposition": `attachment; filename="tasks-${serverId}.csv"`,
                },
            });
        }

        const access = await requireServerAccess(serverId);
        if (access.error) return access.error;

        const taskLogs = await prisma.taskLog.findMany({
            where: { serverId },
            orderBy: { startedAt: "desc" },
            take: 20,
        });

        return NextResponse.json(taskLogs);
    } catch {
        return new NextResponse("Internal Error", { status: 500 });
    }
}
