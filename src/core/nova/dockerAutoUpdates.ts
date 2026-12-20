import { prisma } from "../../lib/auth";
import { Server } from "@prisma/client";
import { executeSSHCommand, uploadSSHFile } from "../ssh/sshService";
import {
    applyComposeAppUpdate,
    checkNextcloudNeedsUpdate,
    disableNextcloudHostCron,
    getRemoteFleetVersion,
    getRemoteGlpiVersion,
    getRemoteKumaVersion,
    getRemoteN8nVersion,
    getRemoteNextcloudVersion,
    updateComposeGlpi,
    updateDockerRunFleet,
    updateDockerRunKuma,
    updateDockerRunN8n,
    updateNextcloudHostScript,
} from "./dockerApps";
import { DOCKER_APP_NAMES, type DockerAppName } from "./dockerAppCatalog";
import { checkGithubEligible } from "./githubReleases";
import { majorUpdateReview } from "./majorUpdateReview";
import { notifyCard } from "../../lib/notifications";
import { redactSecrets } from "../../lib/novaConfig";

async function notifyAutoUpdate(opts: {
    serverId: string;
    serverName: string;
    app: string;
    ok?: boolean;
    pending?: boolean;
    delayDays?: number;
    fromVer?: string;
    toVer?: string;
    message: string;
    technical?: string;
    rolledBack?: boolean;
}) {
    const status = opts.pending ? "pending" : opts.ok ? "ok" : "error";
    const subject = opts.pending
        ? `${opts.app}: actualización en espera · ${opts.serverName}`
        : opts.ok
          ? `${opts.app}: actualización correcta · ${opts.serverName}`
          : `${opts.app}: falló la actualización · ${opts.serverName}`;
    const summary = opts.pending
        ? `Hay una versión nueva de ${opts.app}, pero el retardo configurado aún no ha terminado.`
        : opts.ok
          ? `La actualización automática de ${opts.app} se completó correctamente.`
          : `No se pudo completar la actualización automática de ${opts.app}. Revisa el detalle técnico.`;
    const details: Array<{ label: string; value: string }> = [];
    if (opts.fromVer || opts.toVer) {
        details.push({
            label: "Versión",
            value: `${opts.fromVer || "?"} → ${opts.toVer || "?"}`,
        });
    }
    if (opts.delayDays != null) details.push({ label: "Retardo de la app", value: `${opts.delayDays} días` });
    if (opts.message) details.push({ label: "Resultado", value: opts.message.slice(0, 300) });
    if (opts.rolledBack) details.push({ label: "Rollback", value: "Activado" });
    const review = status === "ok" ? majorUpdateReview(opts.app, opts.fromVer, opts.toVer) : null;
    if (review) details.push({ label: "Revisar", value: review });
    await notifyCard({
        subject,
        serverName: opts.serverName,
        app: opts.app,
        status,
        summary: review
            ? `${summary} Hay cambios de versión mayor que conviene revisar.`
            : summary,
        details,
        technical: opts.technical || (status === "error" ? opts.message : undefined),
        type: status === "ok" ? "SUCCESS" : status === "pending" ? "WARNING" : "ERROR",
        serverId: opts.serverId,
    });
}

export type { DockerAppName } from "./dockerAppCatalog";

export type DockerAutoAppCfg = {
    enabled: boolean;
    profile: "docker-run" | "compose" | "host-script";
    container?: string;
    image?: string;
    composePath?: string;
    hostScript?: string;
    /** Independent delay (days) for this app on this server. Default 3. */
    delayDays?: number;
    /** Digest/tag/version first seen as newer (delay tracking). */
    pendingDigest?: string;
    pendingSince?: string;
    pendingNotified?: boolean;
};

export type DockerAutoUpdatesCfg = {
    /** @deprecated Prefer per-app delayDays. Kept as fallback default. */
    delayDays?: number;
    occManaged?: boolean;
    n8n?: DockerAutoAppCfg;
    fleet?: DockerAutoAppCfg;
    rustdesk?: DockerAutoAppCfg;
    nextcloud?: DockerAutoAppCfg;
    glpi?: DockerAutoAppCfg;
    kuma?: DockerAutoAppCfg;
    /** @deprecated Prefer per-app enabled flags. Migrated on read. */
    compose?: { enabled: boolean };
};

const DEFAULT_DELAY_DAYS = 3;
const MIN_DELAY_DAYS = 1;
const MAX_DELAY_DAYS = 30;

function configKey(serverId: string) {
    return `DOCKER_AUTO_UPDATES_${serverId}`;
}

export function clampDelayDays(raw: unknown): number {
    const n = Number(raw);
    if (!Number.isFinite(n)) return DEFAULT_DELAY_DAYS;
    return Math.min(MAX_DELAY_DAYS, Math.max(MIN_DELAY_DAYS, Math.floor(n)));
}

export function appDelayDays(cfg: DockerAutoUpdatesCfg, app: DockerAppName): number {
    const specific = cfg[app]?.delayDays;
    if (specific !== undefined) return clampDelayDays(specific);
    return clampDelayDays(cfg.delayDays ?? DEFAULT_DELAY_DAYS);
}

function migrateCfg(raw: DockerAutoUpdatesCfg): DockerAutoUpdatesCfg {
    const cfg: DockerAutoUpdatesCfg = { ...raw, occManaged: raw.occManaged ?? true };
    // Legacy compose.enabled → enable each compose app with fallback delay
    if (cfg.compose?.enabled) {
        const d = clampDelayDays(cfg.delayDays ?? DEFAULT_DELAY_DAYS);
        for (const app of ["fleet", "n8n", "rustdesk"] as const) {
            if (!cfg[app]?.enabled) {
                cfg[app] = {
                    ...(cfg[app] || { enabled: false, profile: "compose" }),
                    enabled: true,
                    profile: "compose",
                    delayDays: cfg[app]?.delayDays ?? d,
                };
            }
        }
    }
    for (const app of DOCKER_APP_NAMES) {
        if (cfg[app] && cfg[app]!.delayDays === undefined) {
            cfg[app] = {
                ...cfg[app]!,
                delayDays: clampDelayDays(cfg.delayDays ?? DEFAULT_DELAY_DAYS),
            };
        }
    }
    return cfg;
}

export async function getDockerAutoUpdates(serverId: string): Promise<DockerAutoUpdatesCfg> {
    const row = await prisma.appConfig.findUnique({ where: { key: configKey(serverId) } });
    if (!row) return { delayDays: DEFAULT_DELAY_DAYS };
    try {
        const v = JSON.parse(row.value);
        if (!v || typeof v !== "object") return { delayDays: DEFAULT_DELAY_DAYS };
        return migrateCfg(v);
    } catch {
        return { delayDays: DEFAULT_DELAY_DAYS };
    }
}

export async function setDockerAutoUpdates(
    serverId: string,
    patch: DockerAutoUpdatesCfg
): Promise<DockerAutoUpdatesCfg> {
    const current = await getDockerAutoUpdates(serverId);
    const next: DockerAutoUpdatesCfg = { ...current, ...patch };

    if (patch.delayDays !== undefined) {
        next.delayDays = clampDelayDays(patch.delayDays);
    }

    for (const app of DOCKER_APP_NAMES) {
        if (patch[app]) {
            const merged = {
                ...(current[app] || { enabled: false, profile: "docker-run" as const }),
                ...patch[app],
            };
            if (patch[app]!.delayDays !== undefined) {
                merged.delayDays = clampDelayDays(patch[app]!.delayDays);
            } else if (merged.delayDays === undefined) {
                merged.delayDays = clampDelayDays(next.delayDays ?? DEFAULT_DELAY_DAYS);
            }
            next[app] = merged;
        }
    }
    if (patch.compose) {
        next.compose = { ...(current.compose || { enabled: false }), ...patch.compose };
    }
    next.occManaged = true;

    await prisma.appConfig.upsert({
        where: { key: configKey(serverId) },
        create: { key: configKey(serverId), value: JSON.stringify(next) },
        update: { value: JSON.stringify(next) },
    });
    return next;
}

/** Set delay for one app on one server. */
export async function setAppDelayDays(
    serverId: string,
    app: DockerAppName,
    delayDays: number,
    extras?: Partial<DockerAutoAppCfg>
): Promise<DockerAutoUpdatesCfg> {
    const current = await getDockerAutoUpdates(serverId);
    const prev = current[app] || { enabled: false, profile: "docker-run" as const };
    return setDockerAutoUpdates(serverId, {
        [app]: {
            ...prev,
            ...extras,
            delayDays: clampDelayDays(delayDays),
        },
    });
}

/** Disable host cron for obenus-updates; keep ENABLED so OCC can trigger per-app updates. */
export async function disableLocalUpdatesCron(
    server: Server,
    delayDays?: number
): Promise<{ ok: boolean; message: string; stdout?: string }> {
    const delay = clampDelayDays(delayDays ?? DEFAULT_DELAY_DAYS);
    const script = `
set -euo pipefail
CONF=/opt/obenus-infra/config/auto-updates.conf
CRON=/etc/cron.d/obenus-auto-updates
DISABLED=/etc/cron.d/obenus-auto-updates.disabled-by-occ
if [ -f "$CRON" ]; then
  mv -f "$CRON" "$DISABLED"
  echo "cron_disabled"
elif [ -f "$DISABLED" ]; then
  echo "cron_already_disabled"
else
  echo "cron_absent"
fi
if [ -f "$CONF" ]; then
  tmp=$(mktemp)
  grep -vE '^(ENABLED|DELAY_DAYS|DRY_RUN)=' "$CONF" > "$tmp" || true
  {
    echo "ENABLED=1"
    echo "DELAY_DAYS=${delay}"
    echo "DRY_RUN=0"
    cat "$tmp"
  } > "$CONF"
  rm -f "$tmp"
  chmod 640 "$CONF"
  echo "conf_updated delay=${delay}"
fi
for f in /root/docker/update_n8n.sh /root/docker/update_fleet.sh; do
  if [ -f "$f" ] && [ ! -e "\${f}.disabled-by-occ" ]; then
    mv -f "$f" "\${f}.disabled-by-occ"
    echo "disabled_script $f"
  fi
done
true
`.trim();
    const { stdout, stderr, code } = await executeSSHCommand(server, script, { timeoutMs: 30_000 });
    const text = redactSecrets((stdout || "") + "\n" + (stderr || ""));
    return {
        ok: code === 0,
        message: code === 0 ? "Cron local desactivado" : "No se pudo desactivar cron local",
        stdout: text.slice(-2000),
    };
}

/** @deprecated Prefer per-app applyComposeAppUpdate. Kept for manual one-shot. */
export async function runComposeAutoUpdateOnce(
    server: Server,
    delayDays: number
): Promise<{ ok: boolean; message: string; stdout?: string }> {
    const delay = clampDelayDays(delayDays);
    const cmd =
        `export OBENUS_UPDATE_DELAY_DAYS=${delay}; ` +
        `if [ -x /usr/local/sbin/obenus-updates ]; then /usr/local/sbin/obenus-updates --auto; ` +
        `elif [ -x /opt/obenus-infra/updates/update-manager.sh ]; then /opt/obenus-infra/updates/update-manager.sh --auto; ` +
        `else echo "NO_UPDATES_MANAGER"; exit 2; fi`;
    const { stdout, stderr, code } = await executeSSHCommand(server, cmd, { timeoutMs: 1_800_000 });
    const text = redactSecrets((stdout || "") + "\n" + (stderr || ""));
    return {
        ok: code === 0,
        message: code === 0 ? `Compose auto-update OK (delay ${delay}d)` : `Compose auto-update falló`,
        stdout: text.slice(-6000),
    };
}

export async function checkDockerRunN8nNeedsUpdate(
    server: Server,
    container?: string
): Promise<{ needsUpdate: boolean; currentId?: string; latestId?: string; message: string }> {
    const preferred = String(container || "").replace(/[^a-zA-Z0-9_.-]/g, "");
    const remote = `/tmp/.nova-n8n-check-${Date.now()}.py`;
    const script = `
import json, subprocess

PREFERRED = ${JSON.stringify(preferred)}
IMAGE = "n8nio/n8n:latest"

def run(cmd, timeout=300):
    p = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    try:
        out_b, err_b = p.communicate(timeout=timeout)
    except Exception:
        p.kill(); out_b, err_b = p.communicate(); raise
    out = (out_b or b"").decode("utf-8", errors="replace")
    err = (err_b or b"").decode("utf-8", errors="replace")
    class R(object): pass
    r = R(); r.returncode = p.returncode; r.stdout = out; r.stderr = err
    return r

def looks_n8n(image, name):
    low = (image or "").lower()
    if "n8nio/n8n" in low or "n8n.io/n8nio/n8n" in low: return True
    try:
        ins = run(["docker", "inspect", "--format",
                   "{{.Config.Image}}|{{range .RepoTags}}{{.}} {{end}}", name], timeout=20)
        blob = (ins.stdout or "").lower()
        return ("n8nio/n8n" in blob) or ("n8n.io/n8nio/n8n" in blob)
    except Exception:
        return False

ps = run(["docker", "ps", "--format", "{{.Names}}|{{.Image}}"], timeout=30).stdout
cname = None
if PREFERRED:
    for line in ps.splitlines():
        if "|" not in line: continue
        name, image = line.split("|", 1)
        if name == PREFERRED:
            cname = name; break
if not cname:
    for line in ps.splitlines():
        if "|" not in line: continue
        name, image = line.split("|", 1)
        if looks_n8n(image, name):
            if PREFERRED and name != PREFERRED: continue
            cname = name; break
if not cname:
    print(json.dumps({"needsUpdate": False, "message": "sin contenedor n8n"}))
    raise SystemExit(0)

cur = run(["docker", "inspect", "-f", "{{.Image}}", cname], timeout=30)
current_id = (cur.stdout or "").strip()
pull = run(["docker", "pull", IMAGE], timeout=600)
lat = run(["docker", "image", "inspect", "-f", "{{.Id}}", IMAGE], timeout=30)
latest_id = (lat.stdout or "").strip()
needs = bool(current_id and latest_id and current_id != latest_id)
print(json.dumps({
  "needsUpdate": needs, "currentId": current_id, "latestId": latest_id,
  "container": cname,
  "message": "hay actualización" if needs else "ya está en latest",
  "pull_rc": pull.returncode,
}))
`.trim();

    await uploadSSHFile(server, remote, script, 0o700, 20000);
    const { stdout, code } = await executeSSHCommand(
        server,
        `python3 ${remote}; ec=$?; rm -f ${remote}; exit $ec`,
        { timeoutMs: 700_000 }
    );
    try {
        const line = [...(stdout || "").split("\n")].reverse().find((l) => l.trim().startsWith("{"));
        const data = JSON.parse(line || "{}");
        return {
            needsUpdate: Boolean(data.needsUpdate) && code === 0,
            currentId: data.currentId,
            latestId: data.latestId,
            message: String(data.message || ""),
        };
    } catch {
        return { needsUpdate: false, message: "check parse failed" };
    }
}

function daysElapsed(iso: string | undefined): number {
    if (!iso) return 0;
    const t = Date.parse(iso);
    if (!Number.isFinite(t)) return 0;
    return (Date.now() - t) / 86_400_000;
}

async function clearPending(serverId: string, app: DockerAppName, cfg: DockerAutoAppCfg) {
    await setDockerAutoUpdates(serverId, {
        [app]: {
            ...cfg,
            pendingDigest: undefined,
            pendingSince: undefined,
            pendingNotified: false,
        },
    });
}

async function trackPending(
    serverId: string,
    app: DockerAppName,
    cfg: DockerAutoAppCfg,
    key: string
): Promise<DockerAutoAppCfg> {
    if (cfg.pendingDigest === key) return cfg;
    const next = {
        ...cfg,
        pendingDigest: key,
        pendingSince: new Date().toISOString(),
        pendingNotified: false,
    };
    await setDockerAutoUpdates(serverId, { [app]: next });
    return next;
}

/**
 * Daily runner: each enabled app on each server uses its own delayDays.
 */
export async function runDockerAutoUpdatesCron(): Promise<{
    checked: number;
    updated: number;
    skipped: number;
    pending: number;
    errors: number;
    details: Array<Record<string, unknown>>;
}> {
    const configs = await prisma.appConfig.findMany({
        where: { key: { startsWith: "DOCKER_AUTO_UPDATES_" } },
    });
    const details: Array<Record<string, unknown>> = [];
    let checked = 0;
    let updated = 0;
    let skipped = 0;
    let pending = 0;
    let errors = 0;

    for (const row of configs) {
        const serverId = row.key.replace(/^DOCKER_AUTO_UPDATES_/, "");
        let cfg: DockerAutoUpdatesCfg = {};
        try {
            cfg = migrateCfg(JSON.parse(row.value));
        } catch {
            continue;
        }

        const server = await prisma.server.findUnique({ where: { id: serverId } });
        if (!server || server.status !== "ACTIVE") continue;

        const apps: DockerAppName[] = [...DOCKER_APP_NAMES];
        const anyEnabled = apps.some((a) => cfg[a]?.enabled);
        if (!anyEnabled && !cfg.compose?.enabled) continue;

        if (cfg.occManaged !== false) {
            try {
                await disableLocalUpdatesCron(server, cfg.delayDays);
            } catch {
                /* non-fatal */
            }
            if (cfg.nextcloud?.enabled) {
                try {
                    await disableNextcloudHostCron(server);
                } catch {
                    /* non-fatal */
                }
            }
        }

        for (const app of apps) {
            const appCfg = cfg[app];
            if (!appCfg?.enabled) continue;
            const delayDays = appDelayDays(cfg, app);
            checked++;

            try {
                // ---- Nextcloud host-script ----
                if (app === "nextcloud" && (appCfg.profile === "host-script" || appCfg.profile === "compose")) {
                    const check = await checkNextcloudNeedsUpdate(server);
                    if (check.blocked) {
                        errors++;
                        details.push({
                            serverId,
                            name: server.name,
                            app,
                            status: "blocked",
                            delayDays,
                            message: check.message,
                        });
                        continue;
                    }
                    if (!check.needsUpdate) {
                        await clearPending(serverId, app, appCfg);
                        skipped++;
                        details.push({
                            serverId,
                            name: server.name,
                            app,
                            status: "up_to_date",
                            delayDays,
                            message: check.message,
                        });
                        continue;
                    }
                    const key = `nc-${check.current || "new"}-${check.message}`;
                    let tracked = await trackPending(serverId, app, appCfg, key);
                    const waited = daysElapsed(tracked.pendingSince);
                    if (waited < delayDays) {
                        pending++;
                        if (!tracked.pendingNotified) {
                            await notifyAutoUpdate({
                                serverId,
                                serverName: server.name,
                                app: "nextcloud",
                                pending: true,
                                delayDays,
                                fromVer: check.current,
                                message: check.message,
                            });
                            await setDockerAutoUpdates(serverId, {
                                nextcloud: { ...tracked, pendingNotified: true },
                            });
                        }
                        details.push({
                            serverId,
                            name: server.name,
                            app,
                            status: "waiting_delay",
                            waitedDays: waited,
                            delayDays,
                            message: check.message,
                        });
                        continue;
                    }
                    const result = await updateNextcloudHostScript(server, { apply: true });
                    const nextcloudAfter = result.ok ? await getRemoteNextcloudVersion(server) : { version: undefined };
                    await notifyAutoUpdate({
                        serverId,
                        serverName: server.name,
                        app: "nextcloud",
                        ok: result.ok,
                        delayDays,
                        fromVer: check.current,
                        toVer: nextcloudAfter.version,
                        message: result.message,
                        technical: result.ok
                            ? undefined
                            : redactSecrets(
                                  [result.message, result.stdout || ""].filter(Boolean).join("\n")
                              ).slice(-2500),
                    });
                    if (result.ok) {
                        updated++;
                        await clearPending(serverId, app, appCfg);
                    } else errors++;
                    details.push({
                        serverId,
                        name: server.name,
                        app,
                        status: result.ok ? "updated" : "failed",
                        delayDays,
                        message: result.message,
                    });
                    continue;
                }

                // ---- GLPI compose ----
                if (app === "glpi") {
                    const cur = await getRemoteGlpiVersion(server);
                    if (!cur.version) {
                        errors++;
                        details.push({
                            serverId,
                            name: server.name,
                            app,
                            status: "error",
                            message: cur.message,
                        });
                        continue;
                    }
                    const elig = await checkGithubEligible("glpi", cur.version, delayDays);
                    if (elig.status === "up_to_date") {
                        await clearPending(serverId, app, appCfg);
                        skipped++;
                        details.push({
                            serverId,
                            name: server.name,
                            app,
                            status: "up_to_date",
                            delayDays,
                            message: elig.message,
                        });
                        continue;
                    }
                    if (elig.status !== "update_ready" || !elig.eligibleVersion) {
                        pending++;
                        let tracked = await trackPending(
                            serverId,
                            app,
                            appCfg,
                            elig.latestVersion || "waiting"
                        );
                        if (!tracked.pendingNotified) {
                            await notifyAutoUpdate({
                                serverId,
                                serverName: server.name,
                                app: "glpi",
                                pending: true,
                                delayDays,
                                fromVer: cur.version,
                                toVer: elig.latestVersion,
                                message: elig.message || "Esperando retardo",
                            });
                            await setDockerAutoUpdates(serverId, {
                                glpi: { ...tracked, pendingNotified: true },
                            });
                        }
                        details.push({
                            serverId,
                            name: server.name,
                            app,
                            status: "waiting_delay",
                            delayDays,
                            message: elig.message,
                        });
                        continue;
                    }
                    const result = await updateComposeGlpi(server, {
                        apply: true,
                        targetVersion: elig.eligibleVersion,
                    });
                    await notifyAutoUpdate({
                        serverId,
                        serverName: server.name,
                        app: "glpi",
                        ok: result.ok,
                        delayDays,
                        fromVer: cur.version,
                        toVer: elig.eligibleVersion,
                        message: result.message,
                        technical: result.ok
                            ? undefined
                            : redactSecrets(
                                  [result.message, result.stdout || ""].filter(Boolean).join("\n")
                              ).slice(-2500),
                        rolledBack: result.rolledBack,
                    });
                    if (result.ok) {
                        updated++;
                        await clearPending(serverId, app, appCfg);
                    } else errors++;
                    details.push({
                        serverId,
                        name: server.name,
                        app,
                        status: result.ok ? "updated" : "failed",
                        delayDays,
                        message: result.message,
                    });
                    continue;
                }

                // ---- Kuma docker-run ----
                if (app === "kuma") {
                    const ver = await getRemoteKumaVersion(server, appCfg.container);
                    if (!ver.version) {
                        errors++;
                        details.push({
                            serverId,
                            name: server.name,
                            app,
                            status: "error",
                            message: ver.message,
                        });
                        continue;
                    }
                    const elig = await checkGithubEligible("kuma", ver.version, delayDays);
                    if (elig.status === "up_to_date") {
                        await clearPending(serverId, app, appCfg);
                        skipped++;
                        details.push({
                            serverId,
                            name: server.name,
                            app,
                            status: "up_to_date",
                            delayDays,
                            message: elig.message,
                        });
                        continue;
                    }
                    if (elig.status !== "update_ready" || !elig.eligibleVersion) {
                        pending++;
                        let tracked = await trackPending(
                            serverId,
                            app,
                            appCfg,
                            elig.latestVersion || "waiting"
                        );
                        if (!tracked.pendingNotified) {
                            await notifyAutoUpdate({
                                serverId,
                                serverName: server.name,
                                app: "kuma",
                                pending: true,
                                delayDays,
                                fromVer: ver.version,
                                toVer: elig.latestVersion,
                                message: elig.message || "Esperando retardo",
                            });
                            await setDockerAutoUpdates(serverId, {
                                kuma: { ...tracked, pendingNotified: true },
                            });
                        }
                        details.push({
                            serverId,
                            name: server.name,
                            app,
                            status: "waiting_delay",
                            delayDays,
                            message: elig.message,
                        });
                        continue;
                    }
                    const result = await updateDockerRunKuma(server, {
                        apply: true,
                        container: appCfg.container || ver.container,
                        targetVersion: elig.eligibleVersion,
                    });
                    await notifyAutoUpdate({
                        serverId,
                        serverName: server.name,
                        app: "kuma",
                        ok: result.ok,
                        delayDays,
                        fromVer: ver.version,
                        toVer: elig.eligibleVersion,
                        message: result.message,
                        technical: result.ok
                            ? undefined
                            : redactSecrets(
                                  [result.message, result.stdout || ""].filter(Boolean).join("\n")
                              ).slice(-2500),
                        rolledBack: result.rolledBack,
                    });
                    if (result.ok) {
                        updated++;
                        await clearPending(serverId, app, appCfg);
                    } else errors++;
                    details.push({
                        serverId,
                        name: server.name,
                        app,
                        status: result.ok ? "updated" : "failed",
                        delayDays,
                        message: result.message,
                    });
                    continue;
                }

                // ---- compose (canonical obenus-updates: fleet/n8n/rustdesk) ----
                if (appCfg.profile === "compose" && (app === "fleet" || app === "n8n" || app === "rustdesk")) {
                    // current version via remote eligible helper is heavy; use GitHub vs probe later.
                    // Ask remote for current tag through compose image:
                    const cur = await getComposeCurrentVersion(server, app);
                    if (!cur.version) {
                        skipped++;
                        details.push({
                            serverId,
                            name: server.name,
                            app,
                            status: "unknown_version",
                            message: cur.message,
                        });
                        continue;
                    }
                    const elig = await checkGithubEligible(app, cur.version, delayDays);
                    if (elig.status === "up_to_date") {
                        await clearPending(serverId, app, appCfg);
                        skipped++;
                        details.push({
                            serverId,
                            name: server.name,
                            app,
                            status: "up_to_date",
                            delayDays,
                            message: elig.message,
                        });
                        continue;
                    }
                    if (elig.status === "waiting_delay" || !elig.eligibleVersion) {
                        pending++;
                        let tracked = await trackPending(
                            serverId,
                            app,
                            appCfg,
                            elig.latestVersion || "waiting"
                        );
                        if (!tracked.pendingNotified) {
                            await notifyAutoUpdate({
                                serverId,
                                serverName: server.name,
                                app,
                                pending: true,
                                delayDays,
                                fromVer: cur.version,
                                toVer: elig.latestVersion,
                                message: elig.message || "Esperando retardo",
                            });
                            await setDockerAutoUpdates(serverId, {
                                [app]: { ...tracked, pendingNotified: true },
                            });
                        }
                        details.push({
                            serverId,
                            name: server.name,
                            app,
                            status: "waiting_delay",
                            delayDays,
                            message: elig.message,
                        });
                        continue;
                    }
                    // update_ready — GitHub published_at already aged past delayDays
                    const result = await applyComposeAppUpdate(server, app, elig.eligibleVersion);
                    await notifyAutoUpdate({
                        serverId,
                        serverName: server.name,
                        app,
                        ok: result.ok,
                        delayDays,
                        fromVer: cur.version,
                        toVer: elig.eligibleVersion,
                        message: result.message,
                        technical: result.ok
                            ? undefined
                            : redactSecrets(
                                  [result.message, result.stdout || ""].filter(Boolean).join("\n")
                              ).slice(-2500),
                        rolledBack: result.rolledBack,
                    });
                    if (result.ok) {
                        updated++;
                        await clearPending(serverId, app, appCfg);
                    } else errors++;
                    details.push({
                        serverId,
                        name: server.name,
                        app,
                        status: result.ok ? "updated" : "failed",
                        delayDays,
                        message: result.message,
                    });
                    continue;
                }

                // ---- docker-run fleet ----
                if (app === "fleet" && appCfg.profile === "docker-run") {
                    const ver = await getRemoteFleetVersion(server, appCfg.container);
                    if (!ver.version) {
                        errors++;
                        details.push({
                            serverId,
                            name: server.name,
                            app,
                            status: "error",
                            message: ver.message,
                        });
                        continue;
                    }
                    const elig = await checkGithubEligible("fleet", ver.version, delayDays);
                    if (elig.status === "up_to_date") {
                        await clearPending(serverId, app, appCfg);
                        skipped++;
                        details.push({
                            serverId,
                            name: server.name,
                            app,
                            status: "up_to_date",
                            delayDays,
                            message: elig.message,
                        });
                        continue;
                    }
                    if (elig.status !== "update_ready" || !elig.eligibleVersion) {
                        pending++;
                        let tracked = await trackPending(
                            serverId,
                            app,
                            appCfg,
                            elig.latestVersion || "waiting"
                        );
                        if (!tracked.pendingNotified) {
                            await notifyAutoUpdate({
                                serverId,
                                serverName: server.name,
                                app: "fleet",
                                pending: true,
                                delayDays,
                                fromVer: ver.version,
                                toVer: elig.latestVersion,
                                message: elig.message || "Esperando retardo",
                            });
                            await setDockerAutoUpdates(serverId, {
                                [app]: { ...tracked, pendingNotified: true },
                            });
                        }
                        details.push({
                            serverId,
                            name: server.name,
                            app,
                            status: "waiting_delay",
                            delayDays,
                            message: elig.message,
                        });
                        continue;
                    }
                    const result = await updateDockerRunFleet(server, {
                        apply: true,
                        container: appCfg.container || ver.container,
                        targetVersion: elig.eligibleVersion,
                    });
                    await notifyAutoUpdate({
                        serverId,
                        serverName: server.name,
                        app: "fleet",
                        ok: result.ok,
                        delayDays,
                        fromVer: ver.version,
                        toVer: elig.eligibleVersion,
                        message: result.message,
                        technical: result.ok
                            ? undefined
                            : redactSecrets(
                                  [result.message, result.stdout || ""].filter(Boolean).join("\n")
                              ).slice(-2500),
                        rolledBack: result.rolledBack,
                    });
                    if (result.ok) {
                        updated++;
                        await clearPending(serverId, app, appCfg);
                    } else errors++;
                    details.push({
                        serverId,
                        name: server.name,
                        app,
                        status: result.ok ? "updated" : "failed",
                        delayDays,
                        message: result.message,
                    });
                    continue;
                }

                // ---- docker-run n8n (digest + first-seen delay) ----
                if (app === "n8n" && appCfg.profile === "docker-run") {
                    const check = await checkDockerRunN8nNeedsUpdate(server, appCfg.container);
                    if (!check.needsUpdate || !check.latestId) {
                        await clearPending(serverId, app, appCfg);
                        skipped++;
                        details.push({
                            serverId,
                            name: server.name,
                            app,
                            status: "up_to_date",
                            delayDays,
                            message: check.message,
                        });
                        continue;
                    }
                    let tracked = await trackPending(serverId, app, appCfg, check.latestId);
                    const waited = daysElapsed(tracked.pendingSince);
                    if (waited < delayDays) {
                        pending++;
                        if (!tracked.pendingNotified) {
                            await notifyAutoUpdate({
                                serverId,
                                serverName: server.name,
                                app: "n8n",
                                pending: true,
                                delayDays,
                                message: `Imagen latest nueva · ${waited.toFixed(1)}d de ${delayDays}d transcurridos`,
                            });
                            await setDockerAutoUpdates(serverId, {
                                n8n: { ...tracked, pendingNotified: true },
                            });
                        }
                        details.push({
                            serverId,
                            name: server.name,
                            app,
                            status: "waiting_delay",
                            waitedDays: waited,
                            delayDays,
                            message: check.message,
                        });
                        continue;
                    }
                    const n8nBefore = await getRemoteN8nVersion(server, appCfg.container);
                    const result = await updateDockerRunN8n(server, {
                        apply: true,
                        container: appCfg.container,
                    });
                    const n8nAfter = result.ok
                        ? await getRemoteN8nVersion(server, appCfg.container)
                        : { version: undefined };
                    await notifyAutoUpdate({
                        serverId,
                        serverName: server.name,
                        app: "n8n",
                        ok: result.ok,
                        delayDays,
                        fromVer: n8nBefore.version,
                        toVer: n8nAfter.version,
                        message: result.message,
                        technical: result.ok
                            ? undefined
                            : redactSecrets(
                                  [result.message, result.stdout || ""].filter(Boolean).join("\n")
                              ).slice(-2500),
                        rolledBack: result.rolledBack,
                    });
                    if (result.ok) {
                        updated++;
                        await clearPending(serverId, app, appCfg);
                    } else errors++;
                    details.push({
                        serverId,
                        name: server.name,
                        app,
                        status: result.ok ? "updated" : "failed",
                        delayDays,
                        message: result.message,
                    });
                    continue;
                }

                skipped++;
                details.push({
                    serverId,
                    name: server.name,
                    app,
                    status: "unsupported_profile",
                    message: `${app}/${appCfg.profile}`,
                });
            } catch (e: any) {
                errors++;
                details.push({
                    serverId,
                    name: server.name,
                    app,
                    status: "error",
                    message: e?.message || "error",
                });
                try {
                    await notifyAutoUpdate({
                        serverId,
                        serverName: server.name,
                        app,
                        ok: false,
                        message: String(e?.message || e).slice(0, 400),
                        technical: String(e?.stack || e?.message || e).slice(0, 2500),
                    });
                } catch {
                    /* ignore */
                }
            }
        }
    }

    return { checked, updated, skipped, pending, errors, details };
}

async function getComposeCurrentVersion(
    server: Server,
    app: DockerAppName
): Promise<{ version?: string; message: string }> {
    const paths: Partial<Record<DockerAppName, string>> = {
        fleet: "/opt/fleetdm/compose.yaml",
        n8n: "/opt/n8n/compose.yaml",
        rustdesk: "/opt/rustdesk/compose.yaml",
        glpi: "/opt/glpi/docker-compose.yml",
    };
    if (!paths[app]) return { message: "sin path compose" };
    const cmd = `
python3 - <<'PY'
import re, pathlib, json, subprocess, sys
path = pathlib.Path(${JSON.stringify(paths[app])})
if not path.is_file():
    print(json.dumps({"message":"sin compose"})); sys.exit(0)
text = path.read_text()
try:
    out = subprocess.check_output(
        ["docker","ps","--format","{{.Names}}|{{.Image}}"],
        universal_newlines=True, timeout=20)
except Exception:
    out = ""
img = ""
appname = ${JSON.stringify(app)}
for line in out.splitlines():
    if "|" not in line: continue
    name, image = line.split("|",1)
    low = image.lower()
    if appname == "fleet" and "fleetdm/fleet" in low:
        img = image; break
    if appname == "n8n" and ("n8nio/n8n" in low or "n8n.io/n8nio/n8n" in low):
        img = image; break
    if appname == "rustdesk" and "rustdesk/rustdesk-server" in low:
        img = image; break
    if appname == "glpi" and "glpi/glpi" in low:
        img = image; break
m = re.search(r":(v?\\d+\\.\\d+\\.\\d+)\\b", img) if img else None
if not m:
    m = re.search(r"image:\\s*[^\\s:]+:(v?\\d+\\.\\d+\\.\\d+)", text)
ver = m.group(1) if m else ""
print(json.dumps({"version": ver, "message": "ok" if ver else "sin tag"}))
PY
`;
    const { stdout, code } = await executeSSHCommand(server, cmd, { timeoutMs: 30_000 });
    try {
        const line = [...(stdout || "").split("\n")].reverse().find((l) => l.trim().startsWith("{"));
        const data = JSON.parse(line || "{}");
        return { version: data.version || undefined, message: String(data.message || "") };
    } catch {
        return { message: code === 0 ? "parse fail" : "ssh fail" };
    }
}
