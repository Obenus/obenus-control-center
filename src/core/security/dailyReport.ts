import { PrismaClient, type Server } from "@prisma/client";
import { executeSSHCommand } from "../ssh/sshService";

const prisma = new PrismaClient();
import {
    findingsFromSnapshot,
    isPrivateOrLocalIp,
    isReportDay,
    parseSecuritySnapshot,
    previousReportDay,
    REPORT_TZ,
    securityCollectCommand,
    type SecurityDailyPayload,
    type ServerSecurityFinding,
} from "./dailyReportFormat";

const COLLECT_TIMEOUT_MS = 60_000;
const RETENTION_DAYS = 90;

function trustedFromEnv(): string[] {
    return (process.env.SECURITY_REPORT_TRUSTED_IPS || "")
        .split(",")
        .map((s) => s.trim())
        .filter((s) => s.length > 0 && s.length <= 45);
}

async function detectOccEgressIp(): Promise<string | null> {
    try {
        const res = await fetch("https://api.ipify.org", { signal: AbortSignal.timeout(5000) });
        if (!res.ok) return null;
        const ip = (await res.text()).trim();
        return /^(?:\d{1,3}\.){3}\d{1,3}$/.test(ip) ? ip : null;
    } catch {
        return null;
    }
}

async function collectServer(
    server: Server,
    day: string,
    trusted: Set<string>,
    flagUnexpectedLogins: boolean
): Promise<ServerSecurityFinding | null> {
    const base = {
        serverId: server.id,
        name: server.name,
        hostname: server.hostname,
        sshFailed: 0,
        sshBans: 0,
        mailFailed: 0,
        mailBans: 0,
        modsec: 0,
        topIps: [] as ServerSecurityFinding["topIps"],
        unexpectedLogins: [] as ServerSecurityFinding["unexpectedLogins"],
    };
    try {
        const result = await executeSSHCommand(server, securityCollectCommand(day), {
            timeoutMs: COLLECT_TIMEOUT_MS,
        });
        const snap = parseSecuritySnapshot(result.stdout || "");
        if (!snap || result.code !== 0) {
            return {
                ...base,
                findings: ["No se pudo recoger el estado de seguridad"],
                collectError: "recogida incompleta",
            };
        }
        const localTrusted = new Set(trusted);
        if (server.ip) localTrusted.add(server.ip);
        const findings = findingsFromSnapshot(snap, localTrusted, flagUnexpectedLogins);
        if (!findings.length) return null;
        const unexpectedLogins = flagUnexpectedLogins
            ? snap.unexpectedLogins.filter((hit) => !localTrusted.has(hit.ip) && !isPrivateOrLocalIp(hit.ip))
            : [];
        return {
            ...base,
            findings,
            sshFailed: snap.sshFailed,
            sshBans: snap.sshBans,
            mailFailed: snap.mailFailed,
            mailBans: snap.mailBans,
            modsec: snap.modsec,
            topIps: snap.topSshIps,
            unexpectedLogins: unexpectedLogins.slice(0, 20),
            collectError: null,
        };
    } catch (e: any) {
        const msg = typeof e?.message === "string" ? e.message.slice(0, 160) : "error de conexión";
        return {
            ...base,
            findings: ["No se pudo conectar para revisar la seguridad"],
            collectError: msg,
        };
    }
}

/**
 * Genera el informe del día solo si hubo fallos.
 * Si no hay hallazgos, borra un informe previo de ese día para que n8n no actúe.
 */
export async function generateSecurityDailyReport(day = previousReportDay()): Promise<{
    day: string;
    stored: boolean;
    findingCount: number;
}> {
    if (!isReportDay(day)) throw new Error("Día de informe inválido");

    const trusted = new Set(trustedFromEnv());
    const egress = await detectOccEgressIp();
    if (egress) trusted.add(egress);
    const flagUnexpectedLogins = trusted.size > 0;

    const servers = await prisma.server.findMany({
        where: { status: "ACTIVE" },
        orderBy: { name: "asc" },
    });
    for (const server of servers) {
        if (server.ip) trusted.add(server.ip);
    }

    const findings: ServerSecurityFinding[] = [];
    for (const server of servers) {
        const row = await collectServer(server, day, trusted, flagUnexpectedLogins);
        if (row) findings.push(row);
    }

    if (!findings.length) {
        await prisma.securityDailyReport.deleteMany({ where: { day } });
        return { day, stored: false, findingCount: 0 };
    }

    const payload: SecurityDailyPayload = {
        day,
        timezone: REPORT_TZ,
        generatedAt: new Date().toISOString(),
        servers: findings,
    };
    const findingCount = findings.reduce((n, s) => n + s.findings.length, 0);
    await prisma.securityDailyReport.upsert({
        where: { day },
        create: { day, findingCount, payload: JSON.stringify(payload) },
        update: { findingCount, payload: JSON.stringify(payload) },
    });

    const cut = new Date(Date.now() - RETENTION_DAYS * 86400_000);
    await prisma.securityDailyReport.deleteMany({ where: { createdAt: { lt: cut } } });

    return { day, stored: true, findingCount };
}

export async function readSecurityDailyReport(day: string): Promise<SecurityDailyPayload | null> {
    if (!isReportDay(day)) return null;
    const row = await prisma.securityDailyReport.findUnique({ where: { day } });
    if (!row) return null;
    try {
        return JSON.parse(row.payload) as SecurityDailyPayload;
    } catch {
        return null;
    }
}
