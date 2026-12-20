import { Worker, Queue } from "bullmq";
import { PrismaClient } from "@prisma/client";
import IORedis from "ioredis";
import { executeSSHCommand, REMOTE_TASK_TIMEOUT_MS, SshHostKeyError } from "../core/ssh/sshService";
import { fetchServerMetrics } from "../core/metrics/collector";
import { runNovaOperation, persistProbe, probeServerNova } from "../core/nova/novaService";
import { redactSecrets } from "../lib/novaConfig";
import { generateSecurityDailyReport } from "../core/security/dailyReport";
import { previousReportDay } from "../core/security/dailyReportFormat";

const prisma = new PrismaClient();
const redisUrl = process.env.REDIS_URL || "redis://localhost:6379";
const redisConnection = new IORedis(redisUrl, { maxRetriesPerRequest: null });

const METRICS_RETENTION_DAYS = Number(process.env.METRICS_RETENTION_DAYS || 30);
const TASKLOG_RETENTION_DAYS = Number(process.env.TASKLOG_RETENTION_DAYS || 90);

const NOVA_JOBS = new Set([
    "nova-install",
    "nova-update",
    "nova-reinstall",
    "nova-migrate",
    "nova-refresh",
    "nova-diagnose",
    "nova-test-telegram",
    "nova-configure",
    "nova-refresh-all",
    "nova-bulk-update",
    "nova-auto-update",
    "nova-repair-private-tmp",
    "nova-docker-app-update",
    "nova-setup-compose-updates",
    "nova-docker-auto-updates",
]);

async function pruneOldData() {
    const metricsCut = new Date(Date.now() - METRICS_RETENTION_DAYS * 86400_000);
    const logsCut = new Date(Date.now() - TASKLOG_RETENTION_DAYS * 86400_000);
    await prisma.metricHistory.deleteMany({ where: { createdAt: { lt: metricsCut } } });
    await prisma.taskLog.deleteMany({ where: { startedAt: { lt: logsCut } } });
}

async function handleNovaJob(job: { name: string; data: any }) {
    if (job.name === "nova-refresh-all") {
        const servers = await prisma.server.findMany({ where: { status: "ACTIVE" } });
        console.log(`NOVA refresh-all for ${servers.length} servers`);
        const stale: string[] = [];
        const degraded: string[] = [];
        const driftDetails: Array<{
            name: string;
            items: Array<{ key: string; remote: unknown; expected: unknown }>;
        }> = [];
        for (const server of servers) {
            try {
                const probe = await probeServerNova(server);
                await persistProbe(server.id, probe);
                if (probe.monitoringStatus === "stale" && probe.installedSha256) {
                    stale.push(server.name);
                }
                if (probe.activeAlerts > 0) degraded.push(`${server.name} (${probe.activeAlerts} alertas)`);
                if (probe.configDrift?.length) {
                    driftDetails.push({ name: server.name, items: probe.configDrift.slice(0, 8) });
                }
            } catch (e: any) {
                console.error(`NOVA refresh failed for ${server.name}:`, e?.message);
            }
        }
        try {
            const { getNovaConfig } = await import("../lib/novaConfig");
            const { notifyEvent } = await import("../lib/notifications");
            const novaCfg = await getNovaConfig();
            if (!novaCfg.emailCriticalFromNova && !novaCfg.criticalWebhookUrl) {
                /* nothing to notify */
            } else {
                const lines: string[] = [];
                if (stale.length) {
                    lines.push(
                        "SIN LATIDO (crítico)",
                        "El agente NOVA no ha escrito last_run en >15 minutos. Puede estar parado el cron o el script.",
                        `Servidores: ${stale.join(", ")}`,
                        ""
                    );
                }
                if (driftDetails.length) {
                    // Evitar spam: mismo drift como máximo 1 aviso / 24 h
                    const sig = driftDetails
                        .map((d) => `${d.name}:${d.items.map((i) => i.key).sort().join(",")}`)
                        .sort()
                        .join("|");
                    const markerKey = "NOVA_LAST_DRIFT_NOTIFY";
                    const prev = await prisma.appConfig.findUnique({ where: { key: markerKey } });
                    let shouldDrift = true;
                    try {
                        const parsed = prev ? JSON.parse(prev.value) : null;
                        if (
                            parsed?.sig === sig &&
                            parsed?.at &&
                            Date.now() - new Date(parsed.at).getTime() < 24 * 3600_000
                        ) {
                            shouldDrift = false;
                        }
                    } catch { /* notify */ }
                    if (shouldDrift) {
                        lines.push(
                            "DESALINEACIÓN DE CONFIG (drift)",
                            "Los umbrales en el servidor no coinciden con lo configurado en el Control Center.",
                            "No es una caída del servidor: hay que sincronizar (Configurar/Actualizar NOVA) o revisar Ajustes → NOVA.",
                            ""
                        );
                        for (const d of driftDetails) {
                            lines.push(`• ${d.name}:`);
                            for (const item of d.items.slice(0, 5)) {
                                lines.push(
                                    `   - ${item.key}: en servidor=${JSON.stringify(item.remote)} / en OCC=${JSON.stringify(item.expected)}`
                                );
                            }
                        }
                        lines.push("");
                        await prisma.appConfig.upsert({
                            where: { key: markerKey },
                            update: { value: JSON.stringify({ sig, at: new Date().toISOString() }) },
                            create: { key: markerKey, value: JSON.stringify({ sig, at: new Date().toISOString() }) },
                        });
                    }
                }
                if (lines.length && novaCfg.emailCriticalFromNova) {
                    await notifyEvent(
                        stale.length ? "NOVA: problema de monitorización" : "NOVA: config desalineada",
                        lines.join("\n").trim(),
                        stale.length ? "CRITICAL" : "ERROR"
                    );
                }
                if ((stale.length || driftDetails.length) && novaCfg.criticalWebhookUrl) {
                    await fetch(novaCfg.criticalWebhookUrl, {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({
                            source: "obenus-nova",
                            summary: lines.join("\n").trim(),
                            stale,
                            degraded,
                            drift: driftDetails,
                            ts: new Date().toISOString(),
                        }),
                        signal: AbortSignal.timeout(8000),
                    }).catch((e) => console.error("NOVA webhook failed:", e?.message));
                }
            }
        } catch (e: any) {
            console.error("NOVA critical notify failed:", e?.message);
        }
        try {
            await pruneOldData();
        } catch (e: any) {
            console.error("prune failed:", e?.message);
        }
        return { refreshed: servers.length, stale };
    }

    if (job.name === "nova-auto-update") {
        const outdated = await prisma.novaAgent.findMany({
            where: { installStatus: "UPDATE_AVAILABLE" },
            include: { server: true },
        });
        const results = [];
        for (const agent of outdated) {
            if (!agent.server || agent.server.status !== "ACTIVE") continue;
            try {
                const { pilotBlockReason } = await import("../core/nova/pilotHold");
                const blocked = await pilotBlockReason(agent.server.name, "update");
                if (blocked) {
                    results.push({ serverId: agent.serverId, ok: false, error: blocked });
                    continue;
                }
                const result = await runNovaOperation(agent.server, "update", job.data?.userId || null, {
                    disableLegacy: true,
                });
                results.push({ serverId: agent.serverId, ok: true, operationId: result.operationId });
            } catch (e: any) {
                results.push({ serverId: agent.serverId, ok: false, error: e?.message || "error" });
            }
        }
        return { updated: results.length, results };
    }

    if (job.name === "nova-docker-auto-updates") {
        const { runDockerAutoUpdatesCron } = await import("../core/nova/dockerAutoUpdates");
        console.log("Running docker-run auto-updates cron");
        return runDockerAutoUpdatesCron();
    }

    if (job.name === "nova-bulk-update") {
        const ids: string[] = Array.isArray(job.data.serverIds) ? job.data.serverIds : [];
        const results = [];
        for (const serverId of ids) {
            const server = await prisma.server.findUnique({ where: { id: serverId } });
            if (!server) {
                results.push({ serverId, error: "not_found" });
                continue;
            }
            try {
                const { pilotBlockReason } = await import("../core/nova/pilotHold");
                const blocked = await pilotBlockReason(server.name, "update");
                if (blocked) {
                    results.push({ serverId, ok: false, error: blocked });
                    continue;
                }
                const result = await runNovaOperation(server, "update", job.data.userId, {
                    disableLegacy: Boolean(job.data.disableLegacy),
                });
                results.push({ serverId, ok: true, operationId: result.operationId });
            } catch (e: any) {
                results.push({ serverId, ok: false, error: e?.message || "error" });
            }
        }
        return { results };
    }

    const { serverId, userId, force, disableLegacy } = job.data;
    const server = await prisma.server.findUnique({ where: { id: serverId } });
    if (!server) throw new Error("Server not found");

    if (job.name === "nova-docker-app-update" || job.name === "nova-setup-compose-updates") {
        const {
            updateDockerRunN8n,
            updateDockerRunFleet,
            updateDockerRunKuma,
            updateComposeGlpi,
            updateNextcloudHostScript,
            runComposeUpdatesSetup,
            applyComposeAppUpdate,
            getRemoteFleetVersion,
            getRemoteKumaVersion,
            getRemoteGlpiVersion,
            getRemoteN8nVersion,
            getRemoteNextcloudVersion,
        } = await import("../core/nova/dockerApps");
        const { checkGithubEligible } = await import("../core/nova/githubReleases");
        const { majorUpdateReview } = await import("../core/nova/majorUpdateReview");
        const apply = Boolean(job.data.apply);
        const enableAuto = Boolean(job.data.enableAuto);
        const app = String(job.data.app || "n8n");
        const profile = String(job.data.profile || "docker-run");
        const container = job.data.container ? String(job.data.container) : undefined;
        const delayDays = Number(job.data.delayDays) || 3;
        let fromVer = "";
        let toVer = "";

        let result;
        if (job.name === "nova-setup-compose-updates") {
            result = await runComposeUpdatesSetup(server, { apply, enableAuto, delayDays });
        } else if (app === "n8n" && profile === "docker-run") {
            fromVer = (await getRemoteN8nVersion(server, container)).version || "";
            result = await updateDockerRunN8n(server, { apply, container });
            if (apply && result.ok) toVer = (await getRemoteN8nVersion(server, container)).version || "";
        } else if (app === "fleet" && (profile === "docker-run" || profile === "compose")) {
            // Portainer/compose fleet: updater OCC (compose file o recreate); no setup-updates
            let targetVersion = job.data.targetVersion ? String(job.data.targetVersion) : "";
            if (!targetVersion) {
                const ver = await getRemoteFleetVersion(server, container);
                const elig = await checkGithubEligible("fleet", ver.version || "0.0.0", 1);
                targetVersion = elig.latestVersion || elig.eligibleVersion || "";
            }
            if (!targetVersion) throw new Error("No se pudo determinar versión objetivo de Fleet");
            fromVer = (await getRemoteFleetVersion(server, container)).version || "";
            toVer = targetVersion;
            result = await updateDockerRunFleet(server, { apply, container, targetVersion });
        } else if (app === "kuma") {
            let targetVersion = job.data.targetVersion ? String(job.data.targetVersion) : "";
            if (!targetVersion) {
                const ver = await getRemoteKumaVersion(server, container);
                const elig = await checkGithubEligible("kuma", ver.version || "0.0.0", 1);
                targetVersion = elig.latestVersion || elig.eligibleVersion || "";
            }
            if (!targetVersion) throw new Error("No se pudo determinar versión objetivo de Kuma");
            fromVer = (await getRemoteKumaVersion(server, container)).version || "";
            toVer = targetVersion;
            result = await updateDockerRunKuma(server, { apply, container, targetVersion });
        } else if (app === "glpi") {
            let targetVersion = job.data.targetVersion ? String(job.data.targetVersion) : "";
            if (!targetVersion) {
                const ver = await getRemoteGlpiVersion(server);
                const elig = await checkGithubEligible("glpi", ver.version || "0.0.0", 1);
                targetVersion = elig.latestVersion || elig.eligibleVersion || "";
            }
            if (!targetVersion) throw new Error("No se pudo determinar versión objetivo de GLPI");
            fromVer = (await getRemoteGlpiVersion(server)).version || "";
            toVer = targetVersion;
            result = await updateComposeGlpi(server, { apply, targetVersion });
        } else if (app === "nextcloud") {
            fromVer = (await getRemoteNextcloudVersion(server)).version || "";
            result = await updateNextcloudHostScript(server, { apply });
            if (apply && result.ok) toVer = (await getRemoteNextcloudVersion(server)).version || "";
        } else if (profile === "compose" && (app === "n8n" || app === "rustdesk")) {
            let targetVersion = job.data.targetVersion ? String(job.data.targetVersion) : "";
            if (!targetVersion) {
                const elig = await checkGithubEligible(app as "n8n" | "rustdesk", "0.0.0", 1);
                targetVersion = elig.latestVersion || elig.eligibleVersion || "";
            }
            if (!targetVersion) throw new Error(`No se pudo determinar versión objetivo de ${app}`);
            toVer = targetVersion;
            if (app === "n8n") {
                const current = await executeSSHCommand(
                    server,
                    "grep -E 'image:.*n8nio/n8n:' /opt/n8n/compose.yaml | head -1",
                    { timeoutMs: 15000 }
                );
                const match = String(current.stdout || "").match(/n8nio\/n8n:([0-9]+\.[0-9]+\.[0-9]+)/);
                fromVer = match?.[1] || "";
            } else if (app === "rustdesk") {
                const current = await executeSSHCommand(
                    server,
                    "grep -E 'image:.*rustdesk/rustdesk-server:' /opt/rustdesk/compose.yaml | head -1",
                    { timeoutMs: 15000 }
                );
                const match = String(current.stdout || "").match(/rustdesk-server:([0-9]+\.[0-9]+\.[0-9]+)/);
                fromVer = match?.[1] || "";
            }
            if (!apply) {
                result = {
                    ok: true,
                    app,
                    profile: "compose",
                    action: "dry-run",
                    message: `Dry-run ${app} → ${targetVersion}`,
                };
            } else {
                result = await applyComposeAppUpdate(server, app, targetVersion);
            }
        } else {
            throw new Error(`Perfil no soportado aún: ${app}/${profile}`);
        }

        const { notifyCard } = await import("../lib/notifications");
        const review = apply && result.ok ? majorUpdateReview(app, fromVer, toVer) : null;
        await notifyCard({
            subject: result.ok
                ? `${app}: actualización correcta · ${server.name}`
                : `${app}: falló la actualización · ${server.name}`,
            serverName: server.name,
            app,
            status: result.ok ? "ok" : "error",
            summary: result.ok
                ? review
                    ? `La actualización de ${app} se completó correctamente. Hay cambios de versión mayor que conviene revisar.`
                    : `La actualización de ${app} se completó correctamente.`
                : `No se pudo completar la actualización de ${app}. Revisa el detalle técnico.`,
            details: [
                { label: "Acción", value: String(result.action || "apply") },
                ...(fromVer || toVer ? [{ label: "Versión", value: `${fromVer || "?"} → ${toVer || fromVer || "?"}` }] : []),
                { label: "Resultado", value: String(result.message || "").slice(0, 300) },
                ...(review ? [{ label: "Revisar", value: review }] : []),
                ...(result.rolledBack ? [{ label: "Rollback", value: "Activado" }] : []),
            ],
            technical: result.ok
                ? undefined
                : redactSecrets([result.message, result.stdout || ""].filter(Boolean).join("\n")).slice(-2500),
            type: result.ok ? "SUCCESS" : "ERROR",
            serverId,
        });

        // refresh probe inventory
        try {
            const probe = await probeServerNova(server);
            await persistProbe(server.id, probe);
        } catch (e) {
            console.error("probe after docker update failed", e);
        }
        if (!result.ok) throw new Error(result.message);
        return result;
    }

    const typeMap: Record<string, any> = {
        "nova-install": "install",
        "nova-update": "update",
        "nova-reinstall": "reinstall",
        "nova-migrate": "migrate",
        "nova-refresh": "refresh",
        "nova-diagnose": "diagnose",
        "nova-test-telegram": "test_telegram",
        "nova-configure": "configure",
        "nova-repair-private-tmp": "repair_private_tmp",
    };

    const opType = typeMap[job.name];
    if (!opType) throw new Error(`Unknown NOVA job ${job.name}`);

    return runNovaOperation(server, opType, userId, {
        force: Boolean(force),
        disableLegacy: Boolean(disableLegacy),
    });
}

function metricValue(
    triggerMetric: string,
    metrics: { cpu: number; ram: number; disk: number }
): number {
    if (triggerMetric === "CPU") return metrics.cpu;
    if (triggerMetric === "RAM") return metrics.ram;
    return metrics.disk;
}

function isTripped(condition: string, value: number, threshold: number): boolean {
    return condition === "GT" ? value > threshold : value < threshold;
}

const worker = new Worker(
    "server-tasks",
    async (job) => {
        if (job.name === "collect-all-metrics") {
            const servers = await prisma.server.findMany({ where: { status: "ACTIVE" } });
            console.log(`Starting metrics collection for ${servers.length} servers`);

            for (const server of servers) {
                try {
                    const metrics = await fetchServerMetrics(server);
                    await prisma.metricHistory.create({
                        data: {
                            serverId: server.id,
                            cpu: metrics.cpu,
                            ram: metrics.ram,
                            disk: metrics.disk,
                        },
                    });

                    const triggers = await prisma.serverTrigger.findMany({
                        where: { serverId: server.id, isEnabled: true },
                    });

                    for (const trigger of triggers) {
                        const value = metricValue(trigger.metric, metrics);
                        if (!isTripped(trigger.condition, value, trigger.threshold)) continue;

                        const durationMins = Math.max(1, trigger.durationMins || 5);
                        const since = new Date(Date.now() - durationMins * 60_000);
                        const samples = await prisma.metricHistory.findMany({
                            where: { serverId: server.id, createdAt: { gte: since } },
                            orderBy: { createdAt: "asc" },
                        });
                        const minSamples = Math.max(1, Math.ceil(durationMins / 5));
                        if (samples.length < minSamples) continue;
                        const sustained = samples.every((s) =>
                            isTripped(
                                trigger.condition,
                                metricValue(trigger.metric, s),
                                trigger.threshold
                            )
                        );
                        if (!sustained) continue;

                        const cooldownMs = Math.max(durationMins, 30) * 60_000;
                        const cooldownAgo = new Date(Date.now() - cooldownMs);
                        if (trigger.lastTriggered && trigger.lastTriggered > cooldownAgo) continue;

                        const remoteTask = await prisma.remoteTask.findFirst({
                            where: { name: trigger.actionTaskName },
                        });
                        if (!remoteTask) {
                            console.error(
                                `Trigger ${trigger.id}: tarea desconocida ${trigger.actionTaskName}`
                            );
                            continue;
                        }

                        console.log(
                            `Trigger fired for ${server.name}: ${trigger.metric} ${trigger.condition} ${trigger.threshold} (${durationMins}m)`
                        );

                        const q = new Queue("server-tasks", { connection: redisConnection });
                        await q.add("execute-task", {
                            serverId: server.id,
                            taskName: trigger.actionTaskName,
                            userId: null,
                        });

                        await prisma.serverTrigger.update({
                            where: { id: trigger.id },
                            data: { lastTriggered: new Date() },
                        });
                    }
                } catch (e) {
                    console.error(`Error collecting metrics for ${server.name}:`, e);
                }
            }
            return;
        }

        if (job.name === "security-daily-report") {
            const day = typeof job.data?.day === "string" ? job.data.day : previousReportDay();
            const result = await generateSecurityDailyReport(day);
            console.log(
                result.stored
                    ? `Security report ${result.day}: ${result.findingCount} finding(s)`
                    : `Security report ${result.day}: no failures, nothing stored`
            );
            return result;
        }

        if (NOVA_JOBS.has(job.name)) {
            console.log(`Working on NOVA job ${job.name}`);
            return handleNovaJob(job);
        }

        const { serverId, taskName, userId } = job.data;
        if (!serverId || !taskName || typeof taskName !== "string") {
            throw new Error("Invalid job payload");
        }
        console.log(`Working on task ${taskName} for server ${serverId}`);

        const server = await prisma.server.findUnique({ where: { id: serverId } });
        if (!server) throw new Error("Server not found");

        const remoteTask = await prisma.remoteTask.findFirst({
            where: { name: taskName },
        });
        if (!remoteTask) {
            throw new Error(`Tarea no autorizada o inexistente: ${taskName}`);
        }

        let command: string;
        try {
            const parsed = JSON.parse(remoteTask.commandTemplate);
            command = Array.isArray(parsed) ? parsed.join("\n") : String(parsed);
        } catch {
            command = remoteTask.commandTemplate;
        }

        const startTime = Date.now();
        const taskLog = await prisma.taskLog.create({
            data: {
                serverId,
                userId,
                taskName,
                status: "RUNNING",
                startedAt: new Date(startTime),
            },
        });

        const guardPrivateTmp =
            /Mantenimiento VPS/i.test(taskName) || /Actualizaci[oó]n de Sistema/i.test(taskName);

        try {
            let ptBefore: { broken: number; units: string[] } | null = null;
            if (guardPrivateTmp) {
                try {
                    const { snapshotPrivateTmp } = await import("../core/nova/privateTmpGuard");
                    const snap = await snapshotPrivateTmp(server);
                    ptBefore = { broken: snap.broken, units: snap.units };
                } catch (e) {
                    console.error("PrivateTmp pre-check failed:", e);
                }
            }

            const { stdout, stderr, code } = await executeSSHCommand(server, command, {
                timeoutMs: REMOTE_TASK_TIMEOUT_MS,
            });
            const durationMs = Date.now() - startTime;
            let safeOut = redactSecrets(stdout).slice(-8000);
            const safeErr = redactSecrets(stderr).slice(-4000);

            let ptAfterNote = "";
            if (guardPrivateTmp) {
                try {
                    const { snapshotPrivateTmp } = await import("../core/nova/privateTmpGuard");
                    const snap = await snapshotPrivateTmp(server);
                    const beforeN = ptBefore?.broken ?? 0;
                    ptAfterNote = `PrivateTmp: antes=${beforeN} después=${snap.broken} (revisados ${snap.checked})`;
                    safeOut = `${safeOut}\n\n[OCC] ${ptAfterNote}`.slice(-8000);
                    if (snap.broken > beforeN && snap.broken > 0) {
                        const { notifyEvent } = await import("../lib/notifications");
                        await notifyEvent(
                            `PrivateTmp tras ${taskName}`,
                            `💻 ${server.name} (${server.ip})\n` +
                                `Tras la tarea OCC hay ${snap.broken} unidad(es) con PrivateTmp roto ` +
                                `(antes ${beforeN}).\nUnidades: ${snap.units.slice(0, 12).join(", ") || "—"}\n` +
                                `No se reinicia automáticamente. Usa «Reparar PrivateTmp» en OCC si procede.`,
                            "CRITICAL",
                            { serverId }
                        );
                    }
                } catch (e) {
                    console.error("PrivateTmp post-check failed:", e);
                }
            }

            await prisma.taskLog.update({
                where: { id: taskLog.id },
                data: {
                    status: code === 0 ? "SUCCESS" : "ERROR",
                    stdout: safeOut,
                    stderr: safeErr,
                    exitCode: code,
                    finishedAt: new Date(),
                    durationMs,
                },
            });

            const ok = code === 0;
            const shouldNotify = !ok || remoteTask.notifyOnSuccess;
            if (!shouldNotify) return { ok, skippedNotify: true };

            const { notifyCard } = await import("../lib/notifications");
            const details = [
                { label: "Duración", value: `${durationMs} ms` },
                ...(ptAfterNote ? [{ label: "PrivateTmp", value: ptAfterNote }] : []),
            ];
            await notifyCard({
                subject: ok
                    ? `Tarea completada · ${taskName}`
                    : `Tarea fallida · ${taskName}`,
                serverName: server.name,
                app: taskName,
                status: ok ? "ok" : "error",
                summary: ok
                    ? `La tarea remota «${taskName}» finalizó correctamente en ${server.name}.`
                    : `La tarea remota «${taskName}» falló en ${server.name}. Revisa el detalle técnico.`,
                details,
                technical: ok
                    ? undefined
                    : [safeErr.trim().slice(-1500), safeOut.trim().slice(-1500)].filter(Boolean).join("\n\n"),
                type: ok ? "SUCCESS" : "ERROR",
                serverId,
            });
        } catch (error: any) {
            const msg = error.message || "Unknown SSH Error";
            const isTimeout = /timeout/i.test(msg);
            const isHostKey = error instanceof SshHostKeyError;
            await prisma.taskLog.update({
                where: { id: taskLog.id },
                data: {
                    status: "ERROR",
                    stderr: redactSecrets(msg).slice(0, 2000),
                    finishedAt: new Date(),
                    durationMs: Date.now() - startTime,
                },
            });
            const { notifyCard } = await import("../lib/notifications");
            await notifyCard({
                subject: isTimeout
                    ? `Timeout · ${taskName}`
                    : isHostKey
                      ? `Host key · ${taskName}`
                      : `Fallo · ${taskName}`,
                serverName: server.name,
                app: taskName,
                status: "error",
                summary: isTimeout
                    ? `La tarea «${taskName}» en ${server.name} superó el tiempo máximo (${Math.round(REMOTE_TASK_TIMEOUT_MS / 60000)} min).`
                    : isHostKey
                      ? `La fingerprint SSH de ${server.name} no coincide. Confírmala en la ficha del servidor.`
                      : `No se pudo ejecutar «${taskName}» en ${server.name}.`,
                details: [{ label: "Error", value: redactSecrets(msg).slice(0, 300) }],
                technical: redactSecrets(msg).slice(0, 2500),
                type: "CRITICAL",
                serverId,
            });
            throw error;
        }
    },
    { connection: redisConnection }
);

worker.on("completed", (job) => console.log(`Job ${job.id} completed.`));
worker.on("failed", (job, err) => console.error(`Job ${job?.id} failed:`, err));

console.log("BullMQ Worker started successfully listening to 'server-tasks'");

function repeatableKeyFromJobId(jobId: string | undefined | null): string | null {
    if (!jobId) return null;
    const m = String(jobId).match(/^repeat:([^:]+):/);
    return m?.[1] || null;
}

/**
 * Rehidrata rutinas de AppConfig (SCHEDULES_*) que falten en Redis.
 * Tras un wipe/recreación de Redis (p.ej. al activar AUTH) Postgres conserva
 * la config pero BullMQ pierde los repeatables → rutinas "huérfanas".
 */
async function reconcileSchedulesFromConfig(q: Queue) {
    const configs = await prisma.appConfig.findMany({
        where: { key: { startsWith: "SCHEDULES_" } },
    });
    const live = await q.getRepeatableJobs();
    const liveKeys = new Set(live.map((r) => r.key));
    let restored = 0;

    for (const c of configs) {
        const serverId = c.key.replace(/^SCHEDULES_/, "");
        let list: any[] = [];
        try {
            list = JSON.parse(c.value);
        } catch {
            continue;
        }
        let changed = false;
        const nextList: any[] = [];

        for (const s of list) {
            const safeTask = String(s.taskName || "").trim();
            const safeCron = String(s.cron || "").trim();
            if (!safeTask || !safeCron) continue;

            const repeatJobId =
                s.repeatJobId ||
                `sched_${serverId}_${safeTask.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 80)}`;

            if (s.key && liveKeys.has(s.key)) {
                nextList.push(s);
                continue;
            }

            // Job ausente en Redis: recrear
            try {
                if (s.key) await q.removeRepeatableByKey(s.key).catch(() => undefined);
                const job = await q.add(
                    "execute-task",
                    { serverId, taskName: safeTask, userId: null },
                    { repeat: { pattern: safeCron, jobId: repeatJobId } }
                );
                let key = repeatableKeyFromJobId(job.id);
                if (!key) {
                    const reps = await q.getRepeatableJobs();
                    const created =
                        reps.find((j: any) => j.id === repeatJobId) ||
                        reps.find((j) => j.name === "execute-task" && j.pattern === safeCron);
                    key = created?.key || null;
                }
                if (key) {
                    nextList.push({
                        key,
                        taskName: safeTask,
                        cron: safeCron,
                        repeatJobId,
                        serverId,
                    });
                    liveKeys.add(key);
                    restored++;
                    changed = true;
                    console.log(`Restored schedule ${safeTask} on ${serverId} → ${key}`);
                } else {
                    nextList.push(s);
                    console.error(`Failed to restore schedule ${safeTask} on ${serverId}`);
                }
            } catch (e: any) {
                nextList.push(s);
                console.error(`Schedule restore error ${safeTask}:`, e?.message);
            }
        }

        if (changed) {
            await prisma.appConfig.update({
                where: { key: c.key },
                data: { value: JSON.stringify(nextList) },
            });
        }
    }

    if (restored) {
        console.log(`Reconciled ${restored} orphaned schedule(s) from AppConfig → Redis`);
    }
}

const setupRecurringJobs = async () => {
    const q = new Queue("server-tasks", { connection: redisConnection });
    await q.add(
        "collect-all-metrics",
        {},
        {
            repeat: { pattern: "*/5 * * * *" },
            jobId: "metrics_collector_cron",
        }
    );
    await q.add(
        "nova-refresh-all",
        {},
        {
            repeat: { pattern: "15 */6 * * *" },
            jobId: "nova_refresh_cron",
        }
    );
    // Auto-update outdated agents once a day at 04:20 (host local / container TZ)
    await q.add(
        "nova-auto-update",
        {},
        {
            repeat: { pattern: "20 4 * * *" },
            jobId: "nova_auto_update_cron",
        }
    );
    // Informe de seguridad del día anterior: solo se guarda si hubo fallos. 08:30 Europe/Madrid.
    await q.add(
        "security-daily-report",
        {},
        {
            repeat: { pattern: "30 8 * * *", tz: "Europe/Madrid" },
            jobId: "security_daily_report_cron",
        }
    );
    // Docker-run apps (n8n) auto-update when enabled per server — 04:45 daily
    await q.add(
        "nova-docker-auto-updates",
        {},
        {
            repeat: { pattern: "45 4 * * *" },
            jobId: "nova_docker_auto_updates_cron",
        }
    );
    console.log(
        "Recurring metrics (5m), NOVA refresh (6h), agent auto-update (04:20), security report (08:30 Madrid) and docker-run auto-update (04:45) registered"
    );

    try {
        await reconcileSchedulesFromConfig(q);
    } catch (e: any) {
        console.error("Schedule reconcile failed:", e?.message);
    }
};

setupRecurringJobs();
