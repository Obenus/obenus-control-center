import { prisma } from "./auth";
import { decrypt, encrypt } from "./encryption";

export const NOVA_CONFIG_KEY = "NOVA_CONFIG";

export type NovaMaintenance = {
    enabled: boolean;
    timezone: string;
    windows: Array<{ days?: number[]; start: string; end: string }>;
};

export type NovaTelegramConfig = {
    botToken: string;
    chatId: string;
    alertsEnabled: boolean;
    dailyReportEnabled: boolean;
    reportHour: number;
    reportTimezone: string;
    reportOnlyProblems: boolean;
    reportSkipIfOk: boolean;
    systemdFailedEnabled: boolean;
    dockerIgnoreNamePatterns: string[];
    maintenance: NovaMaintenance;
    /** Webhook opcional para eventos críticos OCC (stale / drift grave) */
    criticalWebhookUrl: string;
    emailCriticalFromNova: boolean;
    thresholds: {
        memory: number;
        disk: number;
        dockerMemory: number;
        sslDays: number;
        backupMaxAgeHours: number;
        processCriticalPct: number;
        processHighPct: number;
        processGrowthPct: number;
        processIgnore: string[];
        loadPerCpuThreshold: number;
        inodeThreshold: number;
        flapThreshold: number;
    };
};

const DEFAULTS: NovaTelegramConfig = {
    botToken: "",
    chatId: "",
    alertsEnabled: true,
    dailyReportEnabled: true,
    reportHour: 9,
    reportTimezone: "Europe/Madrid",
    reportOnlyProblems: false,
    reportSkipIfOk: true,
    systemdFailedEnabled: true,
    dockerIgnoreNamePatterns: ["-init", "_init-", "migrate", "oneshot"],
    maintenance: { enabled: false, timezone: "Europe/Madrid", windows: [] },
    criticalWebhookUrl: "",
    emailCriticalFromNova: true,
    thresholds: {
        memory: 90,
        disk: 90,
        dockerMemory: 85,
        sslDays: 15,
        backupMaxAgeHours: 36,
        processCriticalPct: 65,
        processHighPct: 50,
        processGrowthPct: 15,
        processIgnore: [],
        loadPerCpuThreshold: 1.5,
        inodeThreshold: 90,
        flapThreshold: 6,
    },
};

type StoredNovaConfig = {
    botTokenEnc?: string;
    chatIdEnc?: string;
    alertsEnabled?: boolean;
    dailyReportEnabled?: boolean;
    reportHour?: number;
    reportTimezone?: string;
    reportOnlyProblems?: boolean;
    reportSkipIfOk?: boolean;
    systemdFailedEnabled?: boolean;
    dockerIgnoreNamePatterns?: string[];
    maintenance?: NovaMaintenance;
    criticalWebhookUrl?: string;
    emailCriticalFromNova?: boolean;
    thresholds?: Partial<NovaTelegramConfig["thresholds"]> | Record<string, unknown>;
};

function safeDecrypt(value?: string): string {
    if (!value) return "";
    try {
        return decrypt(value);
    } catch {
        return "";
    }
}

function sanitizeNameList(raw: unknown, fallback: string[]): string[] {
    let items: string[] = fallback;
    if (Array.isArray(raw)) {
        items = raw.map((x) => String(x || "").trim());
    } else if (typeof raw === "string") {
        items = raw.split(/[,;\s]+/).map((x) => x.trim());
    }
    return items.filter((x) => /^[A-Za-z0-9_.:%-]{1,64}$/.test(x)).slice(0, 50);
}

function normalizeMaintenance(raw?: NovaMaintenance | null): NovaMaintenance {
    const base = { ...DEFAULTS.maintenance, ...(raw || {}) };
    const windows = Array.isArray(base.windows)
        ? base.windows
              .map((w) => ({
                  days: Array.isArray(w.days) ? w.days.map((d) => Number(d)).filter((d) => d >= 0 && d <= 6) : undefined,
                  start: String(w.start || "00:00").slice(0, 5),
                  end: String(w.end || "00:00").slice(0, 5),
              }))
              .slice(0, 14)
        : [];
    return {
        enabled: Boolean(base.enabled),
        timezone: String(base.timezone || DEFAULTS.maintenance.timezone).slice(0, 64),
        windows,
    };
}

function normalizeThresholds(
    stored?: Partial<NovaTelegramConfig["thresholds"]> | Record<string, unknown>
): NovaTelegramConfig["thresholds"] {
    const merged = { ...DEFAULTS.thresholds, ...(stored || {}) } as NovaTelegramConfig["thresholds"];
    return {
        memory: Number(merged.memory) || DEFAULTS.thresholds.memory,
        disk: Number(merged.disk) || DEFAULTS.thresholds.disk,
        dockerMemory: Number(merged.dockerMemory) || DEFAULTS.thresholds.dockerMemory,
        sslDays: Number(merged.sslDays) || DEFAULTS.thresholds.sslDays,
        backupMaxAgeHours: Number(merged.backupMaxAgeHours) || DEFAULTS.thresholds.backupMaxAgeHours,
        processCriticalPct: Number(merged.processCriticalPct) || DEFAULTS.thresholds.processCriticalPct,
        processHighPct: Number(merged.processHighPct) || DEFAULTS.thresholds.processHighPct,
        processGrowthPct: Number(merged.processGrowthPct) || DEFAULTS.thresholds.processGrowthPct,
        processIgnore: sanitizeNameList(
            (stored as { processIgnore?: unknown } | undefined)?.processIgnore,
            DEFAULTS.thresholds.processIgnore
        ),
        loadPerCpuThreshold: Number(merged.loadPerCpuThreshold) || DEFAULTS.thresholds.loadPerCpuThreshold,
        inodeThreshold: Number(merged.inodeThreshold) || DEFAULTS.thresholds.inodeThreshold,
        flapThreshold: Number(merged.flapThreshold) || DEFAULTS.thresholds.flapThreshold,
    };
}

export async function getNovaConfig(): Promise<NovaTelegramConfig> {
    const row = await prisma.appConfig.findUnique({ where: { key: NOVA_CONFIG_KEY } });
    if (!row) {
        return {
            ...DEFAULTS,
            thresholds: { ...DEFAULTS.thresholds, processIgnore: [] },
            dockerIgnoreNamePatterns: [...DEFAULTS.dockerIgnoreNamePatterns],
            maintenance: { ...DEFAULTS.maintenance, windows: [] },
        };
    }

    let stored: StoredNovaConfig = {};
    try {
        stored = JSON.parse(row.value);
    } catch {
        stored = {};
    }

    return {
        botToken: safeDecrypt(stored.botTokenEnc),
        chatId: safeDecrypt(stored.chatIdEnc),
        alertsEnabled: stored.alertsEnabled ?? DEFAULTS.alertsEnabled,
        dailyReportEnabled: stored.dailyReportEnabled ?? DEFAULTS.dailyReportEnabled,
        reportHour: stored.reportHour ?? DEFAULTS.reportHour,
        reportTimezone: stored.reportTimezone || DEFAULTS.reportTimezone,
        reportOnlyProblems: stored.reportOnlyProblems ?? DEFAULTS.reportOnlyProblems,
        reportSkipIfOk: stored.reportSkipIfOk ?? DEFAULTS.reportSkipIfOk,
        systemdFailedEnabled: stored.systemdFailedEnabled ?? DEFAULTS.systemdFailedEnabled,
        dockerIgnoreNamePatterns: sanitizeNameList(
            stored.dockerIgnoreNamePatterns,
            DEFAULTS.dockerIgnoreNamePatterns
        ),
        maintenance: normalizeMaintenance(stored.maintenance),
        criticalWebhookUrl: typeof stored.criticalWebhookUrl === "string" ? stored.criticalWebhookUrl : "",
        emailCriticalFromNova: stored.emailCriticalFromNova !== false,
        thresholds: normalizeThresholds(stored.thresholds),
    };
}

/** Public view: never exposes raw secrets */
export async function getNovaConfigPublic() {
    const cfg = await getNovaConfig();
    return {
        hasBotToken: Boolean(cfg.botToken),
        hasChatId: Boolean(cfg.chatId),
        botTokenMasked: cfg.botToken ? `${cfg.botToken.slice(0, 6)}…` : "",
        chatIdMasked: cfg.chatId ? `${cfg.chatId.slice(0, 2)}…${cfg.chatId.slice(-2)}` : "",
        alertsEnabled: cfg.alertsEnabled,
        dailyReportEnabled: cfg.dailyReportEnabled,
        reportHour: cfg.reportHour,
        reportTimezone: cfg.reportTimezone,
        reportOnlyProblems: cfg.reportOnlyProblems,
        reportSkipIfOk: cfg.reportSkipIfOk,
        systemdFailedEnabled: cfg.systemdFailedEnabled,
        dockerIgnoreNamePatterns: cfg.dockerIgnoreNamePatterns,
        maintenance: cfg.maintenance,
        criticalWebhookUrl: cfg.criticalWebhookUrl ? "[configurado]" : "",
        hasCriticalWebhook: Boolean(cfg.criticalWebhookUrl),
        emailCriticalFromNova: cfg.emailCriticalFromNova,
        thresholds: cfg.thresholds,
    };
}

export async function saveNovaConfig(input: {
    botToken?: string;
    chatId?: string;
    alertsEnabled?: boolean;
    dailyReportEnabled?: boolean;
    reportHour?: number;
    reportTimezone?: string;
    reportOnlyProblems?: boolean;
    reportSkipIfOk?: boolean;
    systemdFailedEnabled?: boolean;
    dockerIgnoreNamePatterns?: string[];
    maintenance?: Partial<NovaMaintenance>;
    criticalWebhookUrl?: string;
    emailCriticalFromNova?: boolean;
    thresholds?: Partial<NovaTelegramConfig["thresholds"]>;
}): Promise<void> {
    const current = await getNovaConfig();
    const next: NovaTelegramConfig = {
        botToken: input.botToken !== undefined && input.botToken !== "" ? input.botToken : current.botToken,
        chatId: input.chatId !== undefined && input.chatId !== "" ? input.chatId : current.chatId,
        alertsEnabled: input.alertsEnabled ?? current.alertsEnabled,
        dailyReportEnabled: input.dailyReportEnabled ?? current.dailyReportEnabled,
        reportHour: input.reportHour ?? current.reportHour,
        reportTimezone: input.reportTimezone ?? current.reportTimezone,
        reportOnlyProblems: input.reportOnlyProblems ?? current.reportOnlyProblems,
        reportSkipIfOk: input.reportSkipIfOk ?? current.reportSkipIfOk,
        systemdFailedEnabled: input.systemdFailedEnabled ?? current.systemdFailedEnabled,
        dockerIgnoreNamePatterns: sanitizeNameList(
            input.dockerIgnoreNamePatterns ?? current.dockerIgnoreNamePatterns,
            DEFAULTS.dockerIgnoreNamePatterns
        ),
        maintenance: normalizeMaintenance({
            ...current.maintenance,
            ...(input.maintenance || {}),
            windows: input.maintenance?.windows ?? current.maintenance.windows,
        }),
        criticalWebhookUrl:
            input.criticalWebhookUrl !== undefined
                ? String(input.criticalWebhookUrl || "").trim().slice(0, 500)
                : current.criticalWebhookUrl,
        emailCriticalFromNova: input.emailCriticalFromNova ?? current.emailCriticalFromNova,
        thresholds: normalizeThresholds({ ...current.thresholds, ...(input.thresholds || {}) }),
    };

    if (next.criticalWebhookUrl && !/^https:\/\//i.test(next.criticalWebhookUrl)) {
        throw new Error("criticalWebhookUrl debe ser HTTPS");
    }

    const stored: StoredNovaConfig = {
        botTokenEnc: next.botToken ? encrypt(next.botToken) : "",
        chatIdEnc: next.chatId ? encrypt(next.chatId) : "",
        alertsEnabled: next.alertsEnabled,
        dailyReportEnabled: next.dailyReportEnabled,
        reportHour: next.reportHour,
        reportTimezone: next.reportTimezone,
        reportOnlyProblems: next.reportOnlyProblems,
        reportSkipIfOk: next.reportSkipIfOk,
        systemdFailedEnabled: next.systemdFailedEnabled,
        dockerIgnoreNamePatterns: next.dockerIgnoreNamePatterns,
        maintenance: next.maintenance,
        criticalWebhookUrl: next.criticalWebhookUrl,
        emailCriticalFromNova: next.emailCriticalFromNova,
        thresholds: next.thresholds,
    };

    await prisma.appConfig.upsert({
        where: { key: NOVA_CONFIG_KEY },
        update: { value: JSON.stringify(stored) },
        create: { key: NOVA_CONFIG_KEY, value: JSON.stringify(stored) },
    });
}

/** Redact secrets from free-form logs before persisting/returning */
export function redactSecrets(text: string, secrets: string[] = []): string {
    let out = text || "";
    for (const secret of secrets) {
        if (secret && secret.length > 3) {
            out = out.split(secret).join("[REDACTED]");
        }
    }
    out = out.replace(/\d+:[A-Za-z0-9_-]{20,}/g, "[REDACTED_TOKEN]");
    return out;
}
