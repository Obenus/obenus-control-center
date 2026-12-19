import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions, prisma } from "@/lib/auth";
import { loadOfficialAgent } from "@/core/nova/agentPackage";
import { sanitizeWebHealthSettings, webHealthSupported } from "@/core/nova/webHealthConfig";
import { getNovaPilotHold } from "@/core/nova/pilotHold";
import { statusLabel } from "@/core/nova/statusLabel";
import { enqueueNovaJob } from "@/lib/queue";
import { isLocked } from "@/core/nova/locks";
import { logAudit } from "@/lib/audit";
import { getDockerAutoUpdates } from "@/core/nova/dockerAutoUpdates";
import {
    enrichDockerAppsVersions,
    mergeVersionIntoApps,
} from "@/core/nova/dockerAppVersions";

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
    const session = await getServerSession(authOptions);
    if (!session) return new NextResponse("Unauthorized", { status: 401 });

    const { id } = await params;
    const forceVersions = new URL(req.url).searchParams.get("refreshVersions") === "1";
    const server = await prisma.server.findUnique({
        where: { id },
        include: {
            novaAgent: {
                include: {
                    operations: { orderBy: { startedAt: "desc" }, take: 15 },
                },
            },
        },
    });

    if (!server) return new NextResponse("Not Found", { status: 404 });
    if ((session.user as any).role !== "ADMIN" && server.userId !== (session.user as any).id) {
        return new NextResponse("Unauthorized", { status: 401 });
    }
    // Lectura para owner; mutaciones solo admin en POST
    const official = await loadOfficialAgent();
    const pilot = await getNovaPilotHold();
    const a = server.novaAgent;
    const dockerAutoUpdates =
        (session.user as any).role === "ADMIN" ? await getDockerAutoUpdates(id) : {};
    let dockerApps: any[] = [];
    if (a?.capabilities) {
        try {
            const c = JSON.parse(a.capabilities);
            dockerApps = Array.isArray(c.dockerApps) ? c.dockerApps : [];
        } catch {
            dockerApps = [];
        }
    }
    if ((session.user as any).role === "ADMIN" && dockerApps.length) {
        try {
            const versions = await enrichDockerAppsVersions(id, dockerApps, dockerAutoUpdates, {
                force: forceVersions,
            });
            dockerApps = mergeVersionIntoApps(dockerApps, versions);
        } catch {
            /* keep raw inventory */
        }
    }
    return NextResponse.json({
        serverId: server.id,
        name: server.name,
        hostname: server.hostname,
        ip: server.ip,
        os: server.os,
        officialVersion: official.version,
        officialSha256: official.sha256,
        pilot,
        dockerAutoUpdates,
        agent: a
            ? {
                installStatus: a.installStatus,
                installStatusLabel: statusLabel(a.installStatus),
                installedVersion: a.installedVersion,
                installedSha256: a.installedSha256,
                lastCheckedAt: a.lastCheckedAt,
                lastRunAt: a.lastRunAt,
                monitoringStatus: a.monitoringStatus,
                activeAlerts: a.activeAlerts,
                alertsDetail: a.alertsDetail ? (() => { try { return JSON.parse(a.alertsDetail!); } catch { return []; } })() : [],
                alertsHistory: a.alertsHistory ? (() => { try { return JSON.parse(a.alertsHistory!); } catch { return []; } })() : [],
                configDrift: a.configDrift ? (() => { try { return JSON.parse(a.configDrift!); } catch { return []; } })() : [],
                modules: a.modules ? JSON.parse(a.modules) : { linux: true, docker: false, plesk: false, s3: false },
                thresholds: a.thresholds ? JSON.parse(a.thresholds) : null,
                capabilities: a.capabilities ? (() => { try { return JSON.parse(a.capabilities!); } catch { return null; } })() : null,
                webHealth: a.capabilities ? (() => { try { return JSON.parse(a.capabilities!).webHealth || null; } catch { return null; } })() : null,
                dockerApps,
                updatesManagerPresent: a.capabilities ? (() => {
                    try {
                        return Boolean(JSON.parse(a.capabilities!).updatesManagerPresent);
                    } catch { return false; }
                })() : false,
                lastError: a.lastError,
                locked: isLocked(a.operationLockUntil),
                operations: a.operations.map((op) => ({
                    id: op.id,
                    type: op.type,
                    status: op.status,
                    progress: op.progress,
                    startedAt: op.startedAt,
                    finishedAt: op.finishedAt,
                    durationMs: op.durationMs,
                    stdout: op.stdout?.slice(0, 4000) || null,
                    stderr: op.stderr?.slice(0, 2000) || null,
                })),
            }
            : null,
    });
}

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
    const session = await getServerSession(authOptions);
    if (!session || (session.user as any).role !== "ADMIN") {
        return new NextResponse("Unauthorized", { status: 401 });
    }

    const { id } = await params;
    const server = await prisma.server.findUnique({ where: { id } });
    if (!server) return new NextResponse("Not Found", { status: 404 });

    const body = await req.json();
    const existing = await prisma.novaAgent.findUnique({ where: { serverId: id } });
    let previousThresholds: Record<string, unknown> = {};
    try {
        previousThresholds = existing?.thresholds ? JSON.parse(existing.thresholds) : {};
    } catch {
        previousThresholds = {};
    }
    const data: { modules?: string; thresholds?: string } = {};
    if (body.modules && typeof body.modules === "object") {
        data.modules = JSON.stringify({
            linux: Boolean(body.modules.linux ?? true),
            docker: Boolean(body.modules.docker),
            plesk: Boolean(body.modules.plesk),
            s3: Boolean(body.modules.s3),
        });
    }
    if (body.thresholds && typeof body.thresholds === "object") {
        data.thresholds = JSON.stringify({
            ...body.thresholds,
            webHealth: previousThresholds.webHealth,
        });
    }
    if (body.webHealth && typeof body.webHealth === "object") {
        if (!webHealthSupported(existing?.installedVersion)) {
            return NextResponse.json(
                { error: "Web Health requiere Nova 1.5.0 o superior en este servidor." },
                { status: 409 }
            );
        }
        const current = data.thresholds
            ? JSON.parse(data.thresholds)
            : previousThresholds;
        data.thresholds = JSON.stringify({
            ...current,
            webHealth: sanitizeWebHealthSettings(body.webHealth),
        });
    }

    await prisma.novaAgent.upsert({
        where: { serverId: id },
        update: data,
        create: { serverId: id, installStatus: "UNKNOWN", ...data },
    });

    // Push config to remote
    await enqueueNovaJob("nova-configure", {
        serverId: id,
        userId: (session.user as any).id,
    });

    await logAudit((session.user as any).id, "NOVA_CONFIGURE_SERVER", "Server", id, "Módulos/umbrales NOVA actualizados", req.headers.get("x-forwarded-for") || undefined);

    return NextResponse.json({ success: true });
}
