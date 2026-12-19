const DOMAIN_RE = /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const SEVERITIES = new Set(["info", "medium", "high", "critical"]);

export type WebHealthSettings = {
    enabled: boolean;
    wordpressEnabled: boolean;
    httpFallback: boolean;
    minSeverity: "info" | "medium" | "high" | "critical";
    httpIntervalSeconds: number;
    logIntervalSeconds: number;
    discoverIntervalSeconds: number;
    httpFailConfirm: number;
    httpRecoverConfirm: number;
    phpWarnThreshold: number;
    remindSeconds: number;
    maxDomains: number;
    authOkDomains: string[];
    excludeDomains: string[];
};

export const WEB_HEALTH_DEFAULTS: WebHealthSettings = {
    enabled: false,
    wordpressEnabled: false,
    httpFallback: false,
    minSeverity: "medium",
    httpIntervalSeconds: 300,
    logIntervalSeconds: 60,
    discoverIntervalSeconds: 3600,
    httpFailConfirm: 2,
    httpRecoverConfirm: 2,
    phpWarnThreshold: 20,
    remindSeconds: 3600,
    maxDomains: 0,
    authOkDomains: [],
    excludeDomains: [],
};

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
    const n = typeof value === "number" ? value : Number(value);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, Math.round(n)));
}

function asBool(value: unknown): boolean {
    return value === true || value === "true" || value === 1;
}

function domainList(value: unknown): string[] {
    const raw = Array.isArray(value)
        ? value
        : String(value || "")
              .split(/[\s,;]+/)
              .filter(Boolean);
    const out: string[] = [];
    for (const item of raw) {
        const name = String(item || "")
            .trim()
            .toLowerCase()
            .replace(/\.$/, "");
        if (!DOMAIN_RE.test(name) || out.includes(name)) continue;
        out.push(name);
        if (out.length >= 80) break;
    }
    return out;
}

export function sanitizeWebHealthSettings(input: unknown): WebHealthSettings {
    const src = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
    const severity = String(src.minSeverity || "medium");
    return {
        enabled: asBool(src.enabled),
        wordpressEnabled: asBool(src.wordpressEnabled),
        httpFallback: asBool(src.httpFallback),
        minSeverity: SEVERITIES.has(severity) ? (severity as WebHealthSettings["minSeverity"]) : "medium",
        httpIntervalSeconds: clampInt(src.httpIntervalSeconds, 300, 60, 3600),
        logIntervalSeconds: clampInt(src.logIntervalSeconds, 60, 30, 3600),
        discoverIntervalSeconds: clampInt(src.discoverIntervalSeconds, 3600, 300, 86400),
        httpFailConfirm: clampInt(src.httpFailConfirm, 2, 1, 10),
        httpRecoverConfirm: clampInt(src.httpRecoverConfirm, 2, 1, 10),
        phpWarnThreshold: clampInt(src.phpWarnThreshold, 20, 1, 500),
        remindSeconds: clampInt(src.remindSeconds, 3600, 0, 86400),
        maxDomains: clampInt(src.maxDomains, 0, 0, 200),
        authOkDomains: domainList(src.authOkDomains),
        excludeDomains: domainList(src.excludeDomains),
    };
}

export function webHealthSupported(version: string | null | undefined): boolean {
    if (!version) return false;
    const parts = String(version)
        .split(/[^0-9]+/)
        .filter(Boolean)
        .map((x) => parseInt(x, 10) || 0);
    const need = [1, 5, 0];
    for (let i = 0; i < need.length; i++) {
        const a = parts[i] || 0;
        const b = need[i];
        if (a > b) return true;
        if (a < b) return false;
    }
    return true;
}

export function webHealthSettingsToAgent(settings: WebHealthSettings): Record<string, unknown> {
    return {
        web_health_enabled: settings.enabled,
        web_health_wordpress_enabled: settings.wordpressEnabled,
        web_health_http_fallback: settings.httpFallback,
        web_health_min_severity: settings.minSeverity,
        web_health_http_interval_seconds: settings.httpIntervalSeconds,
        web_health_log_interval_seconds: settings.logIntervalSeconds,
        web_health_discover_interval_seconds: settings.discoverIntervalSeconds,
        web_health_http_fail_confirm: settings.httpFailConfirm,
        web_health_http_recover_confirm: settings.httpRecoverConfirm,
        web_health_php_warn_threshold: settings.phpWarnThreshold,
        web_health_remind_seconds: settings.remindSeconds,
        web_health_max_domains: settings.maxDomains,
        web_health_auth_ok_domains: settings.authOkDomains,
        web_health_exclude_domains: settings.excludeDomains,
    };
}
