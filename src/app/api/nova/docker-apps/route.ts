import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions, prisma } from "@/lib/auth";
import { enqueueNovaJob } from "@/lib/queue";
import { logAudit } from "@/lib/audit";
import { isLocked } from "@/core/nova/locks";
import {
    appDelayDays,
    clampDelayDays,
    disableLocalUpdatesCron,
    getDockerAutoUpdates,
    setAppDelayDays,
    setDockerAutoUpdates,
    type DockerAppName,
} from "@/core/nova/dockerAutoUpdates";
import { isDockerAppName } from "@/core/nova/dockerAppCatalog";
import { disableNextcloudHostCron } from "@/core/nova/dockerApps";

/**
 * Admin docker app updates / auto-update config.
 * delayDays is always per-app (body.app + delayDays).
 */
export async function GET(req: Request) {
    const session = await getServerSession(authOptions);
    if (!session || (session.user as any).role !== "ADMIN") {
        return new NextResponse("Unauthorized", { status: 401 });
    }
    const serverId = new URL(req.url).searchParams.get("serverId") || "";
    if (!serverId) {
        return NextResponse.json({ error: "serverId requerido" }, { status: 400 });
    }
    const cfg = await getDockerAutoUpdates(serverId);
    return NextResponse.json({ serverId, autoUpdates: cfg });
}

export async function POST(req: Request) {
    const session = await getServerSession(authOptions);
    if (!session || (session.user as any).role !== "ADMIN") {
        return new NextResponse("Unauthorized", { status: 401 });
    }

    try {
        const body = await req.json();
        const serverId = String(body.serverId || "");
        const action = String(body.action || "dry-run");
        if (!serverId) {
            return NextResponse.json({ error: "serverId requerido" }, { status: 400 });
        }

        const server = await prisma.server.findUnique({
            where: { id: serverId },
            include: { novaAgent: true },
        });
        if (!server) {
            return NextResponse.json({ error: "Servidor no encontrado" }, { status: 404 });
        }

        const app = String(body.app || "n8n") as DockerAppName;
        const profile = String(body.profile || "docker-run") as "docker-run" | "compose";
        const container = body.container ? String(body.container) : undefined;
        const userId = (session.user as any).id;
        const current = await getDockerAutoUpdates(serverId);
        const delayDays = clampDelayDays(
            body.delayDays !== undefined ? body.delayDays : appDelayDays(current, app)
        );

        if (action === "set-delay") {
            if (!isDockerAppName(app)) {
                return NextResponse.json({ error: "app inválida" }, { status: 400 });
            }
            const cfg = await setAppDelayDays(serverId, app, delayDays, {
                profile: (current[app]?.profile || profile) as "docker-run" | "compose",
                container: container || current[app]?.container,
                enabled: current[app]?.enabled ?? false,
            });
            await logAudit(
                userId,
                "NOVA_DOCKER_SET_DELAY",
                "NovaAgent",
                serverId,
                `${app} delayDays=${delayDays}`,
                req.headers.get("x-forwarded-for") || undefined
            );
            return NextResponse.json({ ok: true, autoUpdates: cfg });
        }

        if (action === "disable-local-cron") {
            const dis = await disableLocalUpdatesCron(server, delayDays);
            const cfg = await setDockerAutoUpdates(serverId, { occManaged: true });
            await logAudit(
                userId,
                "NOVA_DOCKER_DISABLE_LOCAL_CRON",
                "NovaAgent",
                serverId,
                dis.message,
                req.headers.get("x-forwarded-for") || undefined
            );
            return NextResponse.json({ ok: dis.ok, autoUpdates: cfg, result: dis });
        }

        if (action === "enable-docker-auto" || action === "disable-docker-auto") {
            const allowedDockerRun = ["n8n", "fleet", "kuma"].includes(app) && profile === "docker-run";
            const allowedHostScript =
                app === "nextcloud" && (profile === "host-script" || profile === "compose" || profile === "docker-run");
            const allowedGlpi = app === "glpi";
            if (!allowedDockerRun && !allowedHostScript && !allowedGlpi) {
                return NextResponse.json(
                    { error: "Auto-update no soportado para esta app/perfil" },
                    { status: 400 }
                );
            }
            const enabled = action === "enable-docker-auto";
            const resolvedProfile =
                app === "nextcloud"
                    ? "host-script"
                    : app === "glpi"
                      ? "compose"
                      : "docker-run";
            const cfg = await setDockerAutoUpdates(serverId, {
                occManaged: true,
                [app]: {
                    enabled,
                    profile: resolvedProfile,
                    container,
                    delayDays,
                    ...(enabled
                        ? {}
                        : {
                              pendingDigest: undefined,
                              pendingSince: undefined,
                              pendingNotified: false,
                          }),
                },
            });
            if (enabled) {
                await disableLocalUpdatesCron(server, delayDays);
                if (app === "nextcloud") await disableNextcloudHostCron(server);
            }
            await logAudit(
                userId,
                enabled ? "NOVA_DOCKER_AUTO_ON" : "NOVA_DOCKER_AUTO_OFF",
                "NovaAgent",
                serverId,
                `${app} docker-run auto ${enabled ? "ON" : "OFF"} delay=${delayDays}d`,
                req.headers.get("x-forwarded-for") || undefined
            );
            return NextResponse.json({ ok: true, autoUpdates: cfg });
        }

        if (action === "enable-compose-auto" || action === "disable-compose-auto") {
            if (!isDockerAppName(app)) {
                return NextResponse.json({ error: "app inválida" }, { status: 400 });
            }
            const enabled = action === "enable-compose-auto";
            const cfg = await setDockerAutoUpdates(serverId, {
                occManaged: true,
                // clear legacy blanket flag when toggling per-app
                compose: { enabled: false },
                [app]: {
                    enabled,
                    profile: "compose",
                    delayDays,
                    ...(enabled
                        ? {}
                        : {
                              pendingDigest: undefined,
                              pendingSince: undefined,
                              pendingNotified: false,
                          }),
                },
            });
            if (enabled) {
                // still ensure manager exists / cron local off via job
                if (isLocked(server.novaAgent?.operationLockUntil)) {
                    return NextResponse.json({ error: "Operación en curso" }, { status: 409 });
                }
                const job = await enqueueNovaJob(
                    "nova-setup-compose-updates",
                    {
                        serverId,
                        userId,
                        app,
                        profile: "compose",
                        apply: true,
                        enableAuto: true,
                        delayDays,
                    },
                    { jobId: `nova-docker-enable-compose-${app}-${serverId}-${Date.now()}` }
                );
                await logAudit(
                    userId,
                    "NOVA_DOCKER_COMPOSE_AUTO_ON",
                    "NovaAgent",
                    serverId,
                    `${app} compose auto ON delay=${delayDays}d`,
                    req.headers.get("x-forwarded-for") || undefined
                );
                return NextResponse.json({ ok: true, queued: true, jobId: job.id, autoUpdates: cfg });
            }
            await executeDisableCompose(server);
            await logAudit(
                userId,
                "NOVA_DOCKER_COMPOSE_AUTO_OFF",
                "NovaAgent",
                serverId,
                `${app} compose auto OFF`,
                req.headers.get("x-forwarded-for") || undefined
            );
            return NextResponse.json({ ok: true, autoUpdates: cfg });
        }

        if (isLocked(server.novaAgent?.operationLockUntil)) {
            return NextResponse.json({ error: "Operación en curso" }, { status: 409 });
        }

        let jobName: "nova-docker-app-update" | "nova-setup-compose-updates" =
            "nova-docker-app-update";
        let apply = false;
        let enableAuto = false;

        if (action === "setup-compose") {
            jobName = "nova-setup-compose-updates";
            apply = true;
        } else if (action === "apply") {
            apply = true;
        } else if (action === "dry-run") {
            apply = false;
        } else {
            return NextResponse.json({ error: "Acción no válida" }, { status: 400 });
        }

        // apply/dry-run de apps con updater OCC (glpi, fleet docker-run, etc.)
        // NUNCA van a setup-updates — eso solo es action=setup-compose / enable-compose-auto.

        const job = await enqueueNovaJob(
            jobName,
            {
                serverId,
                userId,
                app,
                profile,
                container,
                apply,
                enableAuto,
                delayDays,
                targetVersion: body.targetVersion ? String(body.targetVersion) : undefined,
            },
            { jobId: `nova-docker-${action}-${app}-${serverId}-${Date.now()}` }
        );

        await logAudit(
            userId,
            `NOVA_DOCKER_${action.toUpperCase().replace(/-/g, "_")}`,
            "NovaAgent",
            serverId,
            `Docker app ${app}/${profile} action=${action} delay=${delayDays}`,
            req.headers.get("x-forwarded-for") || undefined
        );

        return NextResponse.json({ queued: true, jobId: job.id });
    } catch (e: any) {
        console.error("nova docker-apps error:", e?.message);
        return new NextResponse("Internal Error", { status: 500 });
    }
}

async function executeDisableCompose(server: {
    id: string;
    ip: string;
    sshPort: number;
    sshUser: string;
    authMethod: any;
    credential: string;
    sshHostFingerprint: string | null;
}) {
    const { executeSSHCommand } = await import("@/core/ssh/sshService");
    await executeSSHCommand(
        server as any,
        `
CONF=/opt/obenus-infra/config/auto-updates.conf
if [ -f "$CONF" ]; then sed -i -E 's/^ENABLED=.*/ENABLED=0/' "$CONF"; fi
if [ -f /etc/cron.d/obenus-auto-updates ]; then
  mv -f /etc/cron.d/obenus-auto-updates /etc/cron.d/obenus-auto-updates.disabled-by-occ
fi
true
`,
        { timeoutMs: 20_000 }
    );
}
