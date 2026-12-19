/**
 * Enrich docker app inventory with installed + available versions for the OCC UI.
 * Resolves installed versions via SSH when the stored probe lacks them.
 * Available versions come from GitHub releases (cached 30m per server).
 */

import { prisma } from "../../lib/auth";
import { executeSSHCommand, uploadSSHFile } from "../ssh/sshService";
import {
    appDelayDays,
    type DockerAutoUpdatesCfg,
} from "./dockerAutoUpdates";
import { checkGithubEligible, type EligibleStatus } from "./githubReleases";
import type { DockerAppName } from "./dockerAppCatalog";
import { isDockerAppName } from "./dockerAppCatalog";

export type DockerAppVersionInfo = {
    app: string;
    installed?: string;
    available?: string;
    eligible?: string;
    status: EligibleStatus | "unknown" | "pending_digest";
    delayDays: number;
    /** Days until latest becomes eligible (approx), if waiting. */
    daysUntilEligible?: number;
    availablePublishedAt?: string;
    message?: string;
};

type CachePayload = {
    updatedAt: string;
    apps: DockerAppVersionInfo[];
};

const CACHE_TTL_MS = 30 * 60_000;

function cacheKey(serverId: string) {
    return `DOCKER_APP_VERSIONS_${serverId}`;
}

/** Extract semver-ish version from image tag or raw version string. */
export function parseVersionFromImage(imageOrVersion?: string | null): string | undefined {
    if (!imageOrVersion) return undefined;
    const s = String(imageOrVersion).trim();
    let m = s.match(/^v?(\d+\.\d+\.\d+(?:\.\d+)?)$/);
    if (m) return m[1];
    m = s.match(/:v?(\d+\.\d+\.\d+(?:\.\d+)?)\b/);
    if (m) return m[1];
    // Fleet sometimes stores "4.93.2" already
    m = s.match(/\bv?(\d+\.\d+\.\d+(?:\.\d+)?)\b/);
    if (m && !/:latest\b/i.test(s) && !/sha256:/i.test(s)) return m[1];
    return undefined;
}

function toTriple(v: string): string {
    const parts = v.replace(/^v/, "").split(".");
    while (parts.length < 3) parts.push("0");
    return parts.slice(0, 3).join(".");
}

function githubAppFor(app: string): "fleet" | "n8n" | "glpi" | "kuma" | "rustdesk" | null {
    if (app === "fleet" || app === "n8n" || app === "glpi" || app === "kuma" || app === "rustdesk") {
        return app;
    }
    return null;
}

function cacheIsUseful(apps: DockerAppVersionInfo[], dockerApps: any[]): boolean {
    if (!Array.isArray(apps) || !apps.length) return false;
    const byApp = new Map(apps.map((a) => [a.app, a]));
    for (const raw of dockerApps || []) {
        const name = String(raw.app || "");
        if (!isDockerAppName(name)) continue;
        const info = byApp.get(name);
        if (!info?.installed) return false;
    }
    return true;
}

async function checkNextcloudGithub(
    currentRaw: string,
    delayDays: number
): Promise<{
    status: EligibleStatus;
    current: string;
    latestVersion?: string;
    eligibleVersion?: string;
    latestPublishedAt?: string;
    message: string;
}> {
    const current = toTriple(currentRaw);
    const delay = Math.max(1, Math.min(30, Math.floor(delayDays || 3)));
    try {
        const res = await fetch("https://api.github.com/repos/nextcloud/server/releases?per_page=30", {
            headers: {
                Accept: "application/vnd.github+json",
                "User-Agent": "obenus-control-center",
            },
            signal: AbortSignal.timeout(25_000),
        });
        if (!res.ok) {
            return { status: "unknown", current: currentRaw, message: `GitHub HTTP ${res.status}` };
        }
        const releases = await res.json();
        if (!Array.isArray(releases)) {
            return { status: "unknown", current: currentRaw, message: "respuesta inesperada" };
        }
        const major = current.split(".")[0];
        const cutoff = Date.now() - delay * 86_400_000;
        const parsed: Array<{ version: string; publishedAt: string; ts: number }> = [];
        for (const r of releases) {
            if (r?.prerelease || r?.draft) continue;
            const tag = String(r?.tag_name || "").replace(/^v/, "");
            if (!/^\d+\.\d+\.\d+$/.test(tag)) continue;
            if (tag.split(".")[0] !== major) continue;
            const iso = String(r?.published_at || "");
            const ts = Date.parse(iso);
            if (!Number.isFinite(ts)) continue;
            parsed.push({ version: tag, publishedAt: iso, ts });
        }
        parsed.sort((a, b) => {
            const pa = a.version.split(".").map(Number);
            const pb = b.version.split(".").map(Number);
            for (let i = 0; i < 3; i++) {
                const d = (pb[i] || 0) - (pa[i] || 0);
                if (d) return d;
            }
            return b.ts - a.ts;
        });
        if (!parsed.length) {
            return { status: "unknown", current: currentRaw, message: "sin releases" };
        }
        const latest = parsed[0];
        const eligible = parsed.find((p) => p.ts <= cutoff);
        const cmp = (a: string, b: string) => {
            const pa = a.split(".").map(Number);
            const pb = b.split(".").map(Number);
            for (let i = 0; i < 3; i++) {
                const d = (pa[i] || 0) - (pb[i] || 0);
                if (d) return d;
            }
            return 0;
        };
        if (!eligible) {
            const waiting = cmp(latest.version, current) > 0;
            return {
                status: waiting ? "waiting_delay" : "up_to_date",
                current: currentRaw,
                latestVersion: latest.version,
                latestPublishedAt: latest.publishedAt,
                message: waiting ? `latest ${latest.version} en retardo` : "al día",
            };
        }
        if (cmp(eligible.version, current) > 0) {
            return {
                status: "update_ready",
                current: currentRaw,
                eligibleVersion: eligible.version,
                latestVersion: latest.version,
                latestPublishedAt: latest.publishedAt,
                message: `listo → ${eligible.version}`,
            };
        }
        return {
            status: "up_to_date",
            current: currentRaw,
            eligibleVersion: eligible.version,
            latestVersion: latest.version,
            latestPublishedAt: latest.publishedAt,
            message: "al día",
        };
    } catch (e: any) {
        return {
            status: "unknown",
            current: currentRaw,
            message: String(e?.message || e).slice(0, 100),
        };
    }
}

function daysUntil(publishedAt?: string, delayDays?: number): number | undefined {
    if (!publishedAt || delayDays === undefined) return undefined;
    const pub = Date.parse(publishedAt);
    if (!Number.isFinite(pub)) return undefined;
    const eligibleAt = pub + delayDays * 86_400_000;
    const left = (eligibleAt - Date.now()) / 86_400_000;
    return left > 0 ? Math.ceil(left * 10) / 10 : 0;
}

const RESOLVE_VERSIONS_SCRIPT = `
import json, re, subprocess, sys
from pathlib import Path

apps = json.loads(sys.stdin.read() or "[]")
out = {}

def tag(img):
    m = re.search(r":v?(\\d+\\.\\d+\\.\\d+(?:\\.\\d+)?)\\b", img or "")
    return m.group(1) if m else ""

def insp(cname):
    try:
        return subprocess.check_output(
            ["docker", "inspect", "--format",
             '{{.Config.Image}}|{{index .Config.Labels "org.opencontainers.image.version"}}',
             cname],
            universal_newlines=True, timeout=12,
        ).strip()
    except Exception:
        return ""

def compose_ver(path, patterns):
    try:
        text = Path(path).read_text()
    except Exception:
        return ""
    for pat in patterns:
        m = re.search(pat, text)
        if m:
            return m.group(1)
    return ""

def docker_exec(cname, cmd):
    try:
        return subprocess.check_output(
            ["docker", "exec", cname] + cmd,
            universal_newlines=True, timeout=20,
        ).strip()
    except Exception:
        return ""

COMPOSE_PAT = {
    "glpi": [r"glpi/glpi:v?(\\d+\\.\\d+\\.\\d+)"],
    "fleet": [r"fleetdm/fleet:v?(\\d+\\.\\d+\\.\\d+)"],
    "n8n": [r"n8nio/n8n:v?(\\d+\\.\\d+\\.\\d+)"],
    "rustdesk": [r"rustdesk/rustdesk-server:v?(\\d+\\.\\d+\\.\\d+)"],
    "nextcloud": [r"nextcloud:(\\d+\\.\\d+(?:\\.\\d+)?)"],
    "kuma": [r"louislam/uptime-kuma:(\\d+\\.\\d+\\.\\d+)"],
}

# Prefer running containers by image match
running = {}
try:
    ps = subprocess.check_output(
        ["docker", "ps", "--format", "{{.Names}}|{{.Image}}"],
        universal_newlines=True, timeout=15,
    )
    for line in ps.splitlines():
        if "|" not in line:
            continue
        n, img = line.split("|", 1)
        running[n] = img
except Exception:
    pass

def find_container(app, hint):
    if hint and hint in running:
        return hint
    for n, img in running.items():
        low = img.lower()
        blob = insp(n).lower()
        if app == "n8n" and ("n8nio/n8n" in low or "n8nio/n8n" in blob):
            return n
        if app == "fleet" and ("fleetdm/fleet" in low or "fleetdm/fleet" in blob):
            return n
        if app == "glpi" and ("glpi/glpi" in low or "glpi/glpi" in blob):
            return n
        if app == "nextcloud" and "nextcloud" in low and n in ("nextcloud", "nextcloud-app", "nextcloud-nextcloud-1"):
            return n
        if app == "kuma" and ("uptime-kuma" in low or "louislam/uptime-kuma" in low):
            return n
        if app == "rustdesk" and "rustdesk/rustdesk-server" in low:
            return n
    return hint or ""

for a in apps:
    name = a.get("app") or ""
    if not name or name in out:
        continue
    ver = ""
    # 1) already known
    if a.get("version"):
        ver = tag("x:" + str(a["version"])) or str(a["version"]).lstrip("v")
    # 2) image tag
    if not re.match(r"^\\d+\\.\\d+", ver or ""):
        ver = tag(a.get("image") or "")
    cname = find_container(name, a.get("container") or "")
    # 3) OCI label / image from running container
    if not re.match(r"^\\d+\\.\\d+", ver or "") and cname:
        blob = insp(cname)
        parts = blob.split("|") if blob else []
        if len(parts) > 1 and parts[1].strip():
            ver = parts[1].strip().lstrip("v")
        if not re.match(r"^\\d+\\.\\d+", ver or "") and parts:
            ver = tag(parts[0])
    # 4) app-specific live version
    if not re.match(r"^\\d+\\.\\d+", ver or "") and cname:
        if name == "nextcloud":
            ver = docker_exec(cname, ["php", "-r", 'require "/var/www/html/version.php"; echo implode(".", $OC_Version);'])
        elif name == "kuma":
            ver = docker_exec(cname, ["node", "-p", "require('/app/package.json').version"])
        elif name == "n8n":
            raw = docker_exec(cname, ["n8n", "--version"]) or docker_exec(cname, ["node", "-p", "require('/usr/local/lib/node_modules/n8n/package.json').version"])
            m = re.search(r"(\\d+\\.\\d+\\.\\d+)", raw or "")
            ver = m.group(1) if m else ""
        elif name == "glpi":
            raw = docker_exec(cname, ["php", "-r", "echo phpversion('glpi');"]) 
            if not raw:
                # try version file inside image
                raw = docker_exec(cname, ["sh", "-c", "grep -oE '[0-9]+\\\\.[0-9]+\\\\.[0-9]+' /var/www/glpi/version 2>/dev/null | head -1"])
            m = re.search(r"(\\d+\\.\\d+\\.\\d+)", raw or "")
            ver = m.group(1) if m else ver
    # 5) compose file
    if not re.match(r"^\\d+\\.\\d+", ver or ""):
        cp = a.get("composePath") or ""
        if cp and name in COMPOSE_PAT:
            ver = compose_ver(cp, COMPOSE_PAT[name])
    if ver and re.match(r"^\\d+", ver):
        out[name] = ver.lstrip("v")

print(json.dumps(out))
`.trim();

/** Resolve installed versions on the remote host when probe data lacks them. */
export async function resolveInstalledVersions(
    serverId: string,
    dockerApps: any[]
): Promise<Record<string, string>> {
    const need = (dockerApps || []).filter((a) => {
        const name = String(a?.app || "");
        if (!isDockerAppName(name)) return false;
        return !(
            parseVersionFromImage(a.version) || parseVersionFromImage(a.image)
        );
    });
    // Always resolve floating tags (:latest, :2) even if parse failed
    const floating = (dockerApps || []).filter((a) => {
        const img = String(a?.image || "");
        return /:(latest|\d+)\s*$/i.test(img) && !parseVersionFromImage(img);
    });
    const targets = [...need];
    for (const a of floating) {
        if (!targets.some((t) => t.app === a.app)) targets.push(a);
    }
    // Also re-resolve apps that only have compose path (no version)
    for (const a of dockerApps || []) {
        if (!a?.version && a?.composePath && !targets.some((t) => t.app === a.app)) {
            targets.push(a);
        }
    }
    if (!targets.length && (dockerApps || []).every((a) => parseVersionFromImage(a.version) || parseVersionFromImage(a.image))) {
        const map: Record<string, string> = {};
        for (const a of dockerApps || []) {
            const v = parseVersionFromImage(a.version) || parseVersionFromImage(a.image);
            if (v) map[String(a.app)] = v;
        }
        return map;
    }

    const server = await prisma.server.findUnique({ where: { id: serverId } });
    if (!server) return {};

    const remote = `/tmp/.occ-app-versions-${Date.now()}.py`;
    try {
        await uploadSSHFile(server, remote, RESOLVE_VERSIONS_SCRIPT, 0o700, 20000);
        const payload = JSON.stringify(
            (dockerApps || []).map((a) => ({
                app: a.app,
                version: a.version || null,
                image: a.image || null,
                container: a.container || null,
                composePath: a.composePath || null,
            }))
        );
        // Avoid shell-injection: write payload to a temp file too
        const remoteIn = `/tmp/.occ-app-versions-in-${Date.now()}.json`;
        await uploadSSHFile(server, remoteIn, payload, 0o600, 15000);
        const { stdout, code } = await executeSSHCommand(
            server,
            `python3 ${remote} < ${remoteIn}; ec=$?; rm -f ${remote} ${remoteIn}; exit $ec`,
            { timeoutMs: 60000 }
        );
        if (code !== 0) return {};
        const line = (stdout || "").trim().split("\n").pop() || "{}";
        const parsed = JSON.parse(line);
        if (!parsed || typeof parsed !== "object") return {};
        const map: Record<string, string> = {};
        for (const [k, v] of Object.entries(parsed)) {
            const ver = parseVersionFromImage(String(v)) || String(v).replace(/^v/, "");
            if (ver && /^\d+/.test(ver)) map[k] = ver;
        }
        return map;
    } catch {
        return {};
    }
}

const enrichInFlight = new Map<string, Promise<DockerAppVersionInfo[]>>();

export async function enrichDockerAppsVersions(
    serverId: string,
    dockerApps: any[],
    autoCfg: DockerAutoUpdatesCfg,
    opts?: { force?: boolean }
): Promise<DockerAppVersionInfo[]> {
    if (!opts?.force) {
        const cached = await prisma.appConfig.findUnique({ where: { key: cacheKey(serverId) } });
        if (cached) {
            try {
                const payload = JSON.parse(cached.value) as CachePayload;
                const age = Date.now() - Date.parse(payload.updatedAt);
                if (
                    Number.isFinite(age) &&
                    age < CACHE_TTL_MS &&
                    Array.isArray(payload.apps) &&
                    cacheIsUseful(payload.apps, dockerApps)
                ) {
                    return payload.apps;
                }
            } catch {
                /* refresh */
            }
        }
        const pending = enrichInFlight.get(serverId);
        if (pending) return pending;
    }

    const run = doEnrichDockerAppsVersions(serverId, dockerApps, autoCfg);
    enrichInFlight.set(serverId, run);
    try {
        return await run;
    } finally {
        enrichInFlight.delete(serverId);
    }
}

async function doEnrichDockerAppsVersions(
    serverId: string,
    dockerApps: any[],
    autoCfg: DockerAutoUpdatesCfg
): Promise<DockerAppVersionInfo[]> {
    // Fill missing installed versions from the host (SSH) once per enrich
    const resolved = await resolveInstalledVersions(serverId, dockerApps);
    const appsWithVer = (dockerApps || []).map((a) => {
        const name = String(a.app || "");
        const fromProbe =
            parseVersionFromImage(a.version) || parseVersionFromImage(a.image);
        const fromSsh = resolved[name];
        return {
            ...a,
            version: fromProbe || fromSsh || a.version || undefined,
        };
    });

    // Persist resolved versions back into capabilities so next poll is fast
    if (Object.keys(resolved).length) {
        try {
            const agent = await prisma.novaAgent.findUnique({ where: { serverId } });
            if (agent?.capabilities) {
                const caps = JSON.parse(agent.capabilities);
                if (Array.isArray(caps.dockerApps)) {
                    caps.dockerApps = caps.dockerApps.map((a: any) => {
                        const v = resolved[String(a.app)];
                        if (!v) return a;
                        return { ...a, version: a.version || v };
                    });
                    await prisma.novaAgent.update({
                        where: { serverId },
                        data: { capabilities: JSON.stringify(caps) },
                    });
                }
            }
        } catch {
            /* non-fatal */
        }
    }

    const results: DockerAppVersionInfo[] = [];

    for (const app of appsWithVer) {
        const name = String(app.app || "");
        if (!isDockerAppName(name)) {
            results.push({
                app: name,
                installed: parseVersionFromImage(app.version || app.image),
                status: "unknown",
                delayDays: 3,
                message: "app no gestionada",
            });
            continue;
        }

        const delayDays = appDelayDays(autoCfg, name as DockerAppName);
        const installed =
            parseVersionFromImage(app.version) ||
            parseVersionFromImage(app.image) ||
            resolved[name] ||
            undefined;

        // n8n on :latest without resolvable semver
        if (name === "n8n" && !installed) {
            const pending = autoCfg.n8n?.pendingDigest;
            // Still surface latest GitHub release as "available"
            let available: string | undefined;
            try {
                const elig = await checkGithubEligible("n8n", "1.0.0", delayDays);
                available = elig.latestVersion?.replace(/^v/, "");
            } catch {
                /* ignore */
            }
            results.push({
                app: name,
                installed: "latest",
                available: pending ? "nueva imagen detectada" : available,
                status: pending ? "pending_digest" : "unknown",
                delayDays,
                message: pending
                    ? `pendiente retardo (${autoCfg.n8n?.pendingSince || "?"})`
                    : "canal :latest (sin tag semver)",
            });
            continue;
        }

        if (name === "nextcloud") {
            if (!installed) {
                results.push({
                    app: name,
                    status: "unknown",
                    delayDays,
                    message: "sin versión en probe",
                });
                continue;
            }
            const elig = await checkNextcloudGithub(installed, delayDays);
            results.push({
                app: name,
                installed,
                available: elig.latestVersion,
                eligible: elig.eligibleVersion,
                status: elig.status,
                delayDays,
                daysUntilEligible:
                    elig.status === "waiting_delay"
                        ? daysUntil(elig.latestPublishedAt, delayDays)
                        : undefined,
                availablePublishedAt: elig.latestPublishedAt,
                message: elig.message,
            });
            continue;
        }

        const gh = githubAppFor(name);
        if (!gh || !installed) {
            results.push({
                app: name,
                installed,
                status: "unknown",
                delayDays,
                message: installed ? "sin fuente de releases" : "sin versión instalada",
            });
            continue;
        }

        const elig = await checkGithubEligible(gh, toTriple(installed), delayDays);
        results.push({
            app: name,
            installed,
            available: elig.latestVersion?.replace(/^v/, ""),
            eligible: elig.eligibleVersion?.replace(/^v/, ""),
            status: elig.status,
            delayDays,
            daysUntilEligible:
                elig.status === "waiting_delay"
                    ? daysUntil(elig.latestPublishedAt, delayDays)
                    : undefined,
            availablePublishedAt: elig.latestPublishedAt,
            message: elig.message,
        });
    }

    const payload: CachePayload = { updatedAt: new Date().toISOString(), apps: results };
    // Only cache when we actually got installed versions (avoid sticky "sin versión")
    if (cacheIsUseful(results, dockerApps)) {
        await prisma.appConfig.upsert({
            where: { key: cacheKey(serverId) },
            create: { key: cacheKey(serverId), value: JSON.stringify(payload) },
            update: { value: JSON.stringify(payload) },
        });
    } else {
        await prisma.appConfig.deleteMany({ where: { key: cacheKey(serverId) } }).catch(() => {});
    }
    return results;
}

export function mergeVersionIntoApps(dockerApps: any[], versions: DockerAppVersionInfo[]): any[] {
    const byApp = new Map(versions.map((v) => [v.app, v]));
    return (dockerApps || []).map((app) => {
        const v = byApp.get(String(app.app));
        if (!v) return app;
        return {
            ...app,
            version: app.version || v.installed,
            versionInfo: v,
        };
    });
}
