/**
 * GitHub release eligibility with delay.
 * Used by OCC so each app/server can have an independent delayDays.
 */

import type { DockerAppName } from "./dockerAppCatalog";

export type EligibleStatus = "up_to_date" | "update_ready" | "waiting_delay" | "unknown";

export type EligibleResult = {
    status: EligibleStatus;
    current: string;
    eligibleVersion?: string;
    eligiblePublishedAt?: string;
    latestVersion?: string;
    latestPublishedAt?: string;
    message: string;
};

type GithubApp = Extract<DockerAppName, "fleet" | "n8n" | "rustdesk" | "glpi" | "kuma">;

const REPOS: Record<GithubApp, string> = {
    fleet: "fleetdm/fleet",
    n8n: "n8n-io/n8n",
    rustdesk: "rustdesk/rustdesk-server",
    glpi: "glpi-project/glpi",
    kuma: "louislam/uptime-kuma",
};

function normTag(app: GithubApp, tag: string): string {
    let value = String(tag || "");
    value = value.replace(/^(?:fleet-|n8n@|v)/, "");
    if (value.startsWith("v")) value = value.slice(1);
    return value;
}

function verKey(version: string): number[] {
    return String(version)
        .replace(/^v/, "")
        .split(".")
        .map((x) => Number(x) || 0);
}

function cmpVer(a: string, b: string): number {
    const ka = verKey(a);
    const kb = verKey(b);
    const n = Math.max(ka.length, kb.length);
    for (let i = 0; i < n; i++) {
        const d = (ka[i] || 0) - (kb[i] || 0);
        if (d) return d;
    }
    return 0;
}

function isSemver(v: string): boolean {
    return /^\d+\.\d+\.\d+$/.test(String(v).replace(/^v/, ""));
}

export async function checkGithubEligible(
    app: GithubApp,
    currentRaw: string,
    delayDays: number
): Promise<EligibleResult> {
    const delay = Math.max(1, Math.min(30, Math.floor(Number(delayDays) || 3)));
    const current = normTag(app, currentRaw);
    if (!isSemver(current)) {
        return {
            status: "unknown",
            current: currentRaw,
            message: `versión actual no semver: ${currentRaw}`,
        };
    }

    const url = `https://api.github.com/repos/${REPOS[app]}/releases?per_page=40`;
    let releases: any[];
    try {
        const res = await fetch(url, {
            headers: {
                Accept: "application/vnd.github+json",
                "User-Agent": "obenus-control-center",
            },
            signal: AbortSignal.timeout(30_000),
        });
        if (!res.ok) {
            return { status: "unknown", current, message: `GitHub HTTP ${res.status}` };
        }
        releases = await res.json();
        if (!Array.isArray(releases)) {
            return { status: "unknown", current, message: "respuesta GitHub inesperada" };
        }
    } catch (e: any) {
        return {
            status: "unknown",
            current,
            message: `GitHub error: ${String(e?.message || e).slice(0, 120)}`,
        };
    }

    const cutoff = Date.now() - delay * 86_400_000;
    const parsed: Array<{ version: string; publishedAt: string; ts: number }> = [];

    for (const r of releases) {
        if (r?.prerelease || r?.draft) continue;
        const tag = String(r?.tag_name || "");
        const version = normTag(app, tag);
        if (!isSemver(version)) continue;
        // Stay on same major for n8n / glpi / kuma
        if (
            (app === "n8n" || app === "glpi" || app === "kuma") &&
            version.split(".")[0] !== current.split(".")[0]
        ) {
            continue;
        }
        const iso = String(r?.published_at || "");
        const ts = Date.parse(iso);
        if (!Number.isFinite(ts)) continue;
        const outVer = app === "fleet" ? `v${version}` : version;
        parsed.push({ version: outVer, publishedAt: iso, ts });
    }

    parsed.sort((a, b) => cmpVer(b.version, a.version) || b.ts - a.ts);
    if (!parsed.length) {
        return { status: "unknown", current, message: "sin releases válidos" };
    }

    const latest = parsed[0];
    const eligible = parsed.find((row) => row.ts <= cutoff);

    if (!eligible) {
        const waiting = cmpVer(latest.version, current) > 0;
        return {
            status: waiting ? "waiting_delay" : "up_to_date",
            current,
            latestVersion: latest.version,
            latestPublishedAt: latest.publishedAt,
            message: waiting
                ? `latest ${latest.version} aún en retardo ${delay}d`
                : "al día",
        };
    }

    if (cmpVer(eligible.version, current) > 0) {
        return {
            status: "update_ready",
            current,
            eligibleVersion: eligible.version,
            eligiblePublishedAt: eligible.publishedAt,
            latestVersion: latest.version,
            latestPublishedAt: latest.publishedAt,
            message: `listo ${current} → ${eligible.version} (delay ${delay}d)`,
        };
    }

    return {
        status: "up_to_date",
        current,
        eligibleVersion: eligible.version,
        eligiblePublishedAt: eligible.publishedAt,
        latestVersion: latest.version,
        latestPublishedAt: latest.publishedAt,
        message: "al día",
    };
}

export function imageForAppVersion(app: GithubApp, version: string): string {
    const v = normTag(app, version);
    if (app === "fleet") return `fleetdm/fleet:v${v}`;
    if (app === "n8n") return `n8nio/n8n:${v}`;
    if (app === "glpi") return `glpi/glpi:${v}`;
    if (app === "kuma") return `louislam/uptime-kuma:${v}`;
    return `rustdesk/rustdesk-server:${v}`;
}
