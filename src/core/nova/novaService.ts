import { NovaInstallStatus, Server } from "@prisma/client";
import { prisma } from "../../lib/auth";
import { getNovaConfig, redactSecrets } from "../../lib/novaConfig";
import { executeSSHCommand, testSSHConnectivity, uploadSSHFile } from "../ssh/sshService";
import { compareAgentHash, loadOfficialAgent } from "./agentPackage";
import { acquireNovaLock, releaseNovaLock } from "./locks";
import { pilotBlockReason } from "./pilotHold";
import { sanitizeWebHealthSettings, webHealthSettingsToAgent, webHealthSupported } from "./webHealthConfig";

const REMOTE_AGENT = "/usr/local/sbin/obenus-nova.py";
const REMOTE_CONFIG = "/etc/obenus-monitor/nova.json";
const REMOTE_STATE = "/var/lib/obenus-monitor/nova-state.json";
const REMOTE_CRON = "/etc/cron.d/obenus-nova";
const LEGACY_CRONS = [
    "/etc/cron.d/obenus-alertas",
    "/etc/cron.d/obenus-monitor",
    "/etc/cron.d/nova-s3-monitor",
];

export type NovaProbeResult = {
    connected: boolean;
    installStatus: NovaInstallStatus;
    installedVersion: string | null;
    installedSha256: string | null;
    officialVersion: string;
    officialSha256: string;
    lastRunAt: string | null;
    activeAlerts: number;
    alertList: Array<{
        key: string;
        message?: string;
        count?: number;
        notified?: boolean;
        since?: string;
        acked?: boolean;
        ack?: unknown;
    }>;
    mutes: Record<string, unknown>;
    acks: Record<string, unknown>;
    configPublic: Record<string, unknown>;
    configDrift: Array<{ key: string; remote: unknown; expected: unknown }>;
    monitoringStatus: string;
    capabilities: {
        docker: boolean;
        plesk: boolean;
        s3: boolean;
        pythonOk: boolean;
        distro: string;
        isRootCapable: boolean;
    };
    modules: {
        linux: boolean;
        docker: boolean;
        plesk: boolean;
        s3: boolean;
    };
    dockerApps: Array<{
        app: string;
        profile: string;
        composePath?: string;
        container?: string;
        image?: string;
        autoUpdateEligible?: boolean;
        notes?: string;
    }>;
    updatesManagerPresent: boolean;
    webHealth: {
        present: boolean;
        enabled: boolean;
        domains: number;
        incidents: number;
        suspended: boolean;
        lastRun: number | null;
        durationMs: number | null;
        items: Array<{ id: string; title: string; domain: string; severity: string; status: string }>;
        monitored: number;
        skipped: number;
        avail24h: number | null;
        avail7d: number | null;
        coverage: string;
        domainRows: Array<{
            name: string;
            monitor: boolean;
            skipReason: string;
            wordpress: boolean;
            php: string;
            ok: boolean | null;
            status: number | null;
            ms: number | null;
            error: string;
            sampleTs: number | null;
        }>;
        history: Array<{ id: string; title: string; domain: string; status: string; resolvedAt: number | null }>;
        config: ReturnType<typeof sanitizeWebHealthSettings> | null;
    };
    legacyDetected: string[];
    lastError: string | null;
    raw?: string;
};

function mapStatus(probe: Partial<NovaProbeResult>, officialSha: string): NovaInstallStatus {
    if (!probe.connected) return "CONNECTION_ERROR";
    if (!probe.installedSha256) return "NOT_INSTALLED";
    if (compareAgentHash(probe.installedSha256, officialSha)) return "INSTALLED";
    return "UPDATE_AVAILABLE";
}

async function ensureAgentRow(serverId: string) {
    return prisma.novaAgent.upsert({
        where: { serverId },
        update: {},
        create: { serverId, installStatus: "UNKNOWN" },
    });
}

export async function probeServerNova(server: Server): Promise<NovaProbeResult> {
    const official = await loadOfficialAgent();
    const base: NovaProbeResult = {
        connected: false,
        installStatus: "UNKNOWN",
        installedVersion: null,
        installedSha256: null,
        officialVersion: official.version,
        officialSha256: official.sha256,
        lastRunAt: null,
        activeAlerts: 0,
        alertList: [],
        mutes: {},
        acks: {},
        configPublic: {},
        configDrift: [],
        monitoringStatus: "unknown",
        capabilities: {
            docker: false,
            plesk: false,
            s3: false,
            pythonOk: false,
            distro: "unknown",
            isRootCapable: false,
        },
        modules: { linux: true, docker: false, plesk: false, s3: false },
        dockerApps: [],
        updatesManagerPresent: false,
        webHealth: {
            present: false,
            enabled: false,
            domains: 0,
            incidents: 0,
            suspended: false,
            lastRun: null,
            durationMs: null,
            items: [],
            monitored: 0,
            skipped: 0,
            avail24h: null,
            avail7d: null,
            coverage: "",
            domainRows: [],
            history: [],
            config: null,
        },
        legacyDetected: [],
        lastError: null,
    };

    const connectivity = await testSSHConnectivity(server);
    if (!connectivity.ok) {
        return { ...base, installStatus: "CONNECTION_ERROR", lastError: connectivity.message };
    }
    base.connected = true;

    // Single remote probe script — no secrets, JSON stdout only
    const probeScript = `
import json, os, shutil, hashlib, platform
from pathlib import Path
TARGET=Path(${JSON.stringify(REMOTE_AGENT)})
CONFIG=Path(${JSON.stringify(REMOTE_CONFIG)})
STATE=Path(${JSON.stringify(REMOTE_STATE)})
CRON=Path(${JSON.stringify(REMOTE_CRON)})
LEGACY=${JSON.stringify(LEGACY_CRONS)}
LEGACY_SCRIPTS=[
  "/usr/local/sbin/obenus-alertas.py",
  "/usr/local/sbin/obenus-monitor.sh",
  "/usr/local/sbin/nova-s3-monitor.py",
  "/usr/sbin/obenus-alertas.py",
  "/usr/sbin/obenus-monitor.sh",
]
out={
  "python_ok": True,
  "distro": "",
  "uid": os.geteuid() if hasattr(os,"geteuid") else -1,
  "docker": bool(shutil.which("docker")),
  "plesk": bool(shutil.which("plesk")),
  "agent_exists": TARGET.exists(),
  "sha256": None,
  "version": None,
  "cron": CRON.exists(),
  "last_run": None,
  "alerts": 0,
  "alert_list": [],
  "mutes": {},
  "acks": {},
  "config_public": {},
  "modules": {"linux": True, "docker": False, "plesk": False, "s3": False},
  "s3_enabled": False,
  "web_health": {"present": False, "enabled": False, "domains": 0, "incidents": 0, "suspended": False, "last_run": None, "duration_ms": None, "items": []},
  "legacy": [p for p in LEGACY if Path(p).exists()],
  "legacy_scripts": [p for p in LEGACY_SCRIPTS if Path(p).is_file()],
}
try:
  import distro as d
  out["distro"]=d.id()
except Exception:
  # Alma/RHEL: leer /etc/os-release sin depender del paquete distro
  try:
    for line in Path("/etc/os-release").read_text().splitlines():
      if line.startswith("ID="):
        out["distro"]=line.split("=",1)[1].strip().strip('"')
        break
    if not out["distro"]:
      out["distro"]=platform.system().lower()
  except Exception:
    out["distro"]=platform.system().lower()
if TARGET.exists():
  data=TARGET.read_bytes()
  out["sha256"]=hashlib.sha256(data).hexdigest()
  import re
  m=re.search(rb"VERSION\\s*=\\s*['\\\"]([^'\\\"]+)['\\\"]", data)
  out["version"]=m.group(1).decode() if m else None
if STATE.exists():
  try:
    st=json.loads(STATE.read_text())
    out["last_run"]=st.get("last_run")
    alerts=st.get("alerts") or {}
    out["alerts"]=sum(1 for x in alerts.values() if x.get("notified"))
    snap=st.get("alerts_snapshot")
    if isinstance(snap, list) and snap:
      out["alert_list"]=snap[:50]
    else:
      out["alert_list"]=[{
        "key": k,
        "message": (v or {}).get("message"),
        "count": (v or {}).get("count"),
        "notified": bool((v or {}).get("notified")),
        "since": (v or {}).get("since"),
      } for k, v in list(alerts.items())[:50] if (v or {}).get("notified")]
    out["mutes"]=st.get("mutes") or {}
    out["acks"]=st.get("acks") or {}
    wh=st.get("web_health") if isinstance(st.get("web_health"), dict) else {}
    incidents=wh.get("incidents") if isinstance(wh.get("incidents"), dict) else {}
    items=[]
    for iid, rec in list(incidents.items())[:8]:
      if not isinstance(rec, dict):
        continue
      items.append({
        "id": str(iid)[:80],
        "title": str(rec.get("title") or "")[:120],
        "domain": str(rec.get("domain") or "")[:120],
        "severity": str(rec.get("severity") or "")[:20],
        "status": str(rec.get("status") or "")[:40],
      })
    domains=wh.get("domains") if isinstance(wh.get("domains"), list) else []
    http_domain=wh.get("http_domain") if isinstance(wh.get("http_domain"), dict) else {}
    domain_rows=[]
    monitored=0
    skipped=0
    for dom in domains[:80]:
      if not isinstance(dom, dict):
        continue
      name=str(dom.get("name") or "")[:120]
      if not name:
        continue
      sample=http_domain.get(name) if isinstance(http_domain.get(name), dict) else {}
      monitor=bool(dom.get("monitor"))
      if monitor:
        monitored+=1
      else:
        skipped+=1
      err=str(sample.get("error") or "")
      if "?" in err:
        err=err.split("?",1)[0]+"?[oculto]"
      status=sample.get("final_status")
      if status is None:
        status=sample.get("status")
      try:
        status=int(status) if status is not None else None
      except Exception:
        status=None
      try:
        ms=int(sample.get("total_ms")) if sample.get("total_ms") is not None else None
      except Exception:
        ms=None
      domain_rows.append({
        "name": name,
        "monitor": monitor,
        "skip_reason": str(dom.get("skip_reason") or "")[:80],
        "wordpress": bool(dom.get("wordpress")),
        "php": str(dom.get("php") or "")[:20],
        "ok": sample.get("ok") if sample else None,
        "status": status,
        "ms": ms,
        "error": err[:80],
        "sample_ts": sample.get("sample_ts") if isinstance(sample.get("sample_ts"), (int, float)) else None,
      })
    history=[]
    for rec in list(wh.get("history") or [])[-6:]:
      if not isinstance(rec, dict):
        continue
      history.append({
        "id": str(rec.get("id") or "")[:80],
        "title": str(rec.get("title") or "")[:120],
        "domain": str(rec.get("domain") or "")[:120],
        "status": str(rec.get("status") or "")[:40],
        "resolved_at": rec.get("resolved_at") if isinstance(rec.get("resolved_at"), (int, float)) else None,
      })
    def _avail(window):
      now_ts=wh.get("last_run") or 0
      try:
        now_ts=float(now_ts)
      except Exception:
        now_ts=0
      rows=[s for s in (wh.get("samples") or []) if isinstance(s, dict) and now_ts - float(s.get("ts") or 0) <= window]
      total=sum(int(s.get("n") or 0) for s in rows)
      ok=sum(int(s.get("ok") or 0) for s in rows)
      if total<=0:
        return None
      return round(100.0 * ok / float(total), 2)
    out["web_health"]={
      "present": bool(wh),
      "enabled": bool(out["web_health"].get("enabled")),
      "domains": len(domains),
      "incidents": len(incidents),
      "suspended": bool(wh.get("suspended")),
      "last_run": wh.get("last_run"),
      "duration_ms": wh.get("last_duration_ms"),
      "items": items,
      "monitored": monitored,
      "skipped": skipped,
      "avail_24h": _avail(86400),
      "avail_7d": _avail(86400*7),
      "coverage": "{}/{}".format(monitored, len(domains)),
      "domain_rows": domain_rows,
      "history": history,
    }
  except Exception:
    pass
if CONFIG.exists():
  try:
    cfg=json.loads(CONFIG.read_text())
    out["s3_enabled"]=bool(cfg.get("s3_enabled"))
    out["modules"]={
      "linux": True,
      "docker": bool(shutil.which("docker")),
      "plesk": bool(cfg.get("plesk_ssl_autodiscovery")) or bool(shutil.which("plesk")),
      "s3": bool(cfg.get("s3_enabled")),
    }
    # Public subset for OCC drift detection (no secrets)
    out["config_public"]={
      "memory_threshold": cfg.get("memory_threshold"),
      "disk_threshold": cfg.get("disk_threshold"),
      "docker_memory_threshold": cfg.get("docker_memory_threshold"),
      "process_critical_pct": cfg.get("process_critical_pct"),
      "process_high_pct": cfg.get("process_high_pct"),
      "process_growth_pct": cfg.get("process_growth_pct"),
      "process_ignore": cfg.get("process_ignore") or [],
      "load_per_cpu_threshold": cfg.get("load_per_cpu_threshold"),
      "inode_threshold": cfg.get("inode_threshold"),
      "flap_threshold": cfg.get("flap_threshold"),
      "report_hour": cfg.get("report_hour"),
      "report_timezone": cfg.get("report_timezone"),
      "systemd_failed_enabled": cfg.get("systemd_failed_enabled"),
      "connectivity_check_enabled": cfg.get("connectivity_check_enabled"),
      "s3_enabled": bool(cfg.get("s3_enabled")),
      "plesk_ssl_autodiscovery": bool(cfg.get("plesk_ssl_autodiscovery")),
      "web_health_enabled": bool(cfg.get("web_health_enabled")),
    }
    wh=out.get("web_health") if isinstance(out.get("web_health"), dict) else {}
    wh["enabled"]=bool(cfg.get("web_health_enabled"))
    wh["config"]={
      "enabled": bool(cfg.get("web_health_enabled")),
      "wordpressEnabled": bool(cfg.get("web_health_wordpress_enabled")),
      "httpFallback": bool(cfg.get("web_health_http_fallback")),
      "minSeverity": str(cfg.get("web_health_min_severity") or "medium"),
      "httpIntervalSeconds": cfg.get("web_health_http_interval_seconds"),
      "logIntervalSeconds": cfg.get("web_health_log_interval_seconds"),
      "discoverIntervalSeconds": cfg.get("web_health_discover_interval_seconds"),
      "httpFailConfirm": cfg.get("web_health_http_fail_confirm"),
      "httpRecoverConfirm": cfg.get("web_health_http_recover_confirm"),
      "phpWarnThreshold": cfg.get("web_health_php_warn_threshold"),
      "remindSeconds": cfg.get("web_health_remind_seconds"),
      "maxDomains": cfg.get("web_health_max_domains"),
      "authOkDomains": cfg.get("web_health_auth_ok_domains") or [],
      "excludeDomains": cfg.get("web_health_exclude_domains") or [],
    }
    out["web_health"]=wh
  except Exception:
    pass
else:
  out["modules"]["docker"]=out["docker"]
  out["modules"]["plesk"]=out["plesk"]
# Docker apps inventory (n8n / rustdesk / fleet) — no secrets
apps=[]
for name,p in (("fleet","/opt/fleetdm/compose.yaml"),("rustdesk","/opt/rustdesk/compose.yaml"),("n8n","/opt/n8n/compose.yaml"),("glpi","/opt/glpi/docker-compose.yml"),("nextcloud","/opt/nextcloud-docker/docker-compose.yml")):
  if Path(p).is_file() and not any(a["app"]==name for a in apps):
    apps.append({"app":name,"profile":"compose","composePath":p,"autoUpdateEligible":True})
nc_script=Path("/opt/nextcloud-docker/update-nextcloud.sh")
if nc_script.is_file():
  hit=next((a for a in apps if a["app"]=="nextcloud"), None)
  if hit:
    hit["profile"]="host-script"; hit["hostScript"]=str(nc_script)
    hit["notes"]="Updater local OCC-managed"
  else:
    apps.append({"app":"nextcloud","profile":"host-script","hostScript":str(nc_script),"autoUpdateEligible":True,"notes":"Updater local OCC-managed"})
if out.get("docker"):
  try:
    import subprocess
    ps=subprocess.check_output(["docker","ps","--format","{{.Names}}|{{.Image}}"],universal_newlines=True,timeout=15)
  except Exception:
    ps=""
  seen={a["app"] for a in apps}
  def _insp(cname):
    try:
      return subprocess.check_output(
        ["docker","inspect","--format",'{{.Config.Image}}|{{index .Config.Labels "org.opencontainers.image.version"}}', cname],
        universal_newlines=True, timeout=10).strip()
    except Exception:
      return ""
  for line in ps.splitlines():
    if "|" not in line: continue
    n,img=line.split("|",1)
    low=img.lower(); blob=_insp(n).lower()
    import re as _re
    def _tag_ver(image):
      m=_re.search(r':v?(\\d+\\.\\d+\\.\\d+(?:\\.\\d+)?)\\b', image or '')
      return m.group(1) if m else ''
    if "n8n" not in seen and ("n8nio/n8n" in low or "n8n.io/n8nio/n8n" in low or "n8nio/n8n" in blob):
      apps.append({"app":"n8n","profile":"docker-run","container":n,"image":img,"version":_tag_ver(img) or None,"autoUpdateEligible":True}); seen.add("n8n")
    if "fleet" not in seen and ("fleetdm/fleet" in low or "fleetdm/fleet" in blob):
      ver=_insp(n).split("|")[1] if "|" in _insp(n) else ""
      apps.append({"app":"fleet","profile":"docker-run","container":n,"image":img,"version":ver or _tag_ver(img) or None,"autoUpdateEligible":True,"notes":"Fleet OCC"}); seen.add("fleet")
    if "rustdesk" not in seen and "rustdesk/rustdesk-server" in low:
      apps.append({"app":"rustdesk","profile":"docker-run","container":n,"image":img,"version":_tag_ver(img) or None,"autoUpdateEligible":False}); seen.add("rustdesk")
    if "glpi" not in seen and ("glpi/glpi" in low or "glpi/glpi" in blob):
      apps.append({"app":"glpi","profile":"compose" if Path("/opt/glpi/docker-compose.yml").is_file() else "docker-run","composePath":"/opt/glpi/docker-compose.yml" if Path("/opt/glpi/docker-compose.yml").is_file() else None,"container":n,"image":img,"version":_tag_ver(img) or None,"autoUpdateEligible":True}); seen.add("glpi")
    if "nextcloud" not in seen and "nextcloud" in low and n in ("nextcloud","nextcloud-app","nextcloud-nextcloud-1"):
      ncver=''
      try:
        ncver=subprocess.check_output(
          ['docker','exec','-u','www-data',n,'php','-r',
           'require "/var/www/html/version.php"; echo implode(".", $OC_Version);'],
          universal_newlines=True, timeout=15).strip()
      except Exception:
        ncver=_tag_ver(img)
      apps.append({"app":"nextcloud","profile":"host-script" if nc_script.is_file() else "docker-run","hostScript":str(nc_script) if nc_script.is_file() else None,"container":n,"image":img,"version":ncver or None,"autoUpdateEligible":True}); seen.add("nextcloud")
    if "kuma" not in seen and ("uptime-kuma" in low or "louislam/uptime-kuma" in low or "uptime-kuma" in blob):
      kv=_tag_ver(img)
      if not kv or kv in ('2','1'):
        try:
          kv=subprocess.check_output(['docker','exec',n,'node','-p',"require('/app/package.json').version"],universal_newlines=True,timeout=15).strip()
        except Exception:
          pass
      apps.append({"app":"kuma","profile":"docker-run","container":n,"image":img,"version":kv or None,"autoUpdateEligible":True,"notes":"Uptime Kuma OCC"}); seen.add("kuma")
# Fill versions for compose-only entries / missing probe version
import re as _re_fill
_COMPOSE_IMG={
  'glpi': r'glpi/glpi:v?(\\d+\\.\\d+\\.\\d+)',
  'fleet': r'fleetdm/fleet:v?(\\d+\\.\\d+\\.\\d+)',
  'n8n': r'n8nio/n8n:v?(\\d+\\.\\d+\\.\\d+)',
  'rustdesk': r'rustdesk/rustdesk-server:v?(\\d+\\.\\d+\\.\\d+)',
  'nextcloud': r'nextcloud:(\\d+\\.\\d+(?:\\.\\d+)?)',
  'kuma': r'louislam/uptime-kuma:(\\d+\\.\\d+\\.\\d+)',
}
for a in apps:
  if a.get('version'): continue
  c=a.get('container')
  if c and out.get('docker'):
    try:
      blob=subprocess.check_output(
        ['docker','inspect','--format','{{.Config.Image}}|{{index .Config.Labels "org.opencontainers.image.version"}}', c],
        universal_newlines=True, timeout=10).strip()
      parts=blob.split('|')
      if len(parts)>1 and parts[1].strip():
        a['version']=parts[1].strip(); continue
      m=_re_fill.search(r':v?(\\d+\\.\\d+\\.\\d+(?:\\.\\d+)?)\\b', parts[0] if parts else '')
      if m: a['version']=m.group(1); continue
    except Exception:
      pass
  cp=a.get('composePath')
  pat=_COMPOSE_IMG.get(a['app'])
  if cp and pat:
    try:
      m=_re_fill.search(pat, Path(cp).read_text())
      if m: a['version']=m.group(1)
    except Exception:
      pass
out["docker_apps"]=apps
out["updates_manager"]=Path("/usr/local/sbin/obenus-updates").exists() or Path("/opt/obenus-infra/updates/update-manager.sh").exists()
print(json.dumps(out))
`.trim();

    try {
        const remoteTmp = `/tmp/.nova-probe-${Date.now()}.py`;
        await uploadSSHFile(server, remoteTmp, probeScript, 0o700, 25000);
        const { stdout, stderr, code } = await executeSSHCommand(
            server,
            `python3 ${remoteTmp}; ec=$?; rm -f ${remoteTmp}; exit $ec`,
            { timeoutMs: 25000 }
        );
        if (code !== 0) {
            return {
                ...base,
                installStatus: "UNKNOWN",
                lastError: redactSecrets((stderr || stdout || "probe failed").slice(0, 300)),
            };
        }
        const data = JSON.parse(stdout.trim().split("\n").pop() || "{}");
        base.capabilities = {
            docker: Boolean(data.docker),
            plesk: Boolean(data.plesk),
            s3: Boolean(data.s3_enabled) || (Boolean(data.plesk) && Boolean(data.s3_enabled)),
            pythonOk: Boolean(data.python_ok),
            distro: String(data.distro || "unknown"),
            isRootCapable: Number(data.uid) === 0,
        };
        base.installedSha256 = data.sha256 || null;
        base.installedVersion = data.version || null;
        base.lastRunAt = data.last_run || null;
        base.alertList = Array.isArray(data.alert_list) ? data.alert_list.slice(0, 50) : [];
        base.mutes = data.mutes && typeof data.mutes === "object" ? data.mutes : {};
        base.acks = data.acks && typeof data.acks === "object" ? data.acks : {};
        base.configPublic = data.config_public && typeof data.config_public === "object" ? data.config_public : {};
        // Active = notificadas y no acked (si hay snapshot)
        base.activeAlerts = base.alertList.length
            ? base.alertList.filter((a) => !a.acked).length
            : Number(data.alerts || 0);
        base.modules = data.modules || base.modules;
        base.dockerApps = Array.isArray(data.docker_apps) ? data.docker_apps : [];
        base.updatesManagerPresent = Boolean(data.updates_manager);
        const wh = data.web_health && typeof data.web_health === "object" ? data.web_health : {};
        base.webHealth = {
            present: Boolean(wh.present),
            enabled: Boolean(wh.enabled),
            domains: Number(wh.domains || 0) || 0,
            incidents: Number(wh.incidents || 0) || 0,
            suspended: Boolean(wh.suspended),
            lastRun: typeof wh.last_run === "number" ? wh.last_run : null,
            durationMs: typeof wh.duration_ms === "number" ? wh.duration_ms : null,
            items: Array.isArray(wh.items) ? wh.items.slice(0, 8) : [],
            monitored: Number(wh.monitored || 0) || 0,
            skipped: Number(wh.skipped || 0) || 0,
            avail24h: typeof wh.avail_24h === "number" ? wh.avail_24h : null,
            avail7d: typeof wh.avail_7d === "number" ? wh.avail_7d : null,
            coverage: String(wh.coverage || ""),
            domainRows: Array.isArray(wh.domain_rows)
                ? wh.domain_rows.slice(0, 80).map((row: Record<string, unknown>) => ({
                    name: String(row.name || "").slice(0, 120),
                    monitor: Boolean(row.monitor),
                    skipReason: String(row.skipReason || row.skip_reason || "").slice(0, 80),
                    wordpress: Boolean(row.wordpress),
                    php: String(row.php || "").slice(0, 20),
                    ok: typeof row.ok === "boolean" ? row.ok : null,
                    status: Number.isFinite(Number(row.status)) ? Number(row.status) : null,
                    ms: Number.isFinite(Number(row.ms)) ? Number(row.ms) : null,
                    error: String(row.error || "").slice(0, 80),
                    sampleTs: Number.isFinite(Number(row.sampleTs ?? row.sample_ts))
                        ? Number(row.sampleTs ?? row.sample_ts)
                        : null,
                })).filter((row: { name: string }) => row.name)
                : [],
            history: Array.isArray(wh.history)
                ? wh.history.slice(0, 6).map((row: Record<string, unknown>) => ({
                    id: String(row.id || "").slice(0, 80),
                    title: String(row.title || "").slice(0, 120),
                    domain: String(row.domain || "").slice(0, 120),
                    status: String(row.status || "").slice(0, 40),
                    resolvedAt: Number.isFinite(Number(row.resolvedAt ?? row.resolved_at))
                        ? Number(row.resolvedAt ?? row.resolved_at)
                        : null,
                }))
                : [],
            config: wh.config ? sanitizeWebHealthSettings(wh.config) : null,
        };
        try {
            const expected = await buildExpectedConfigPublic(server.id);
            base.configDrift = diffConfigPublic(base.configPublic, expected);
        } catch {
            base.configDrift = [];
        }
        // Stale agent: installed but last_run too old
        if (base.installedSha256 && base.lastRunAt) {
            const ageMs = Date.now() - new Date(base.lastRunAt).getTime();
            if (Number.isFinite(ageMs) && ageMs > 15 * 60_000) {
                base.monitoringStatus = "stale";
            }
        } else if (base.installedSha256 && !base.lastRunAt) {
            base.monitoringStatus = "stale";
        }
        base.legacyDetected = Array.isArray(data.legacy) ? data.legacy : [];
        // También detectar scripts legacy aunque /etc/cron.d aún no esté listado
        if (!data.agent_exists && Array.isArray(data.legacy_scripts)) {
            for (const p of data.legacy_scripts) {
                if (p && !base.legacyDetected.includes(p)) base.legacyDetected.push(p);
            }
        }
        if (base.monitoringStatus !== "stale") {
            base.monitoringStatus = data.agent_exists
                ? (base.activeAlerts > 0 ? "degraded" : "ok")
                : (base.legacyDetected.length ? "legacy" : "unknown");
        }
        base.installStatus = mapStatus(base, official.sha256);
        if (base.installStatus === "NOT_INSTALLED" && base.legacyDetected.length) {
            base.lastError = `Instalación antigua detectada (${base.legacyDetected.length} restos). Use Migrar para instalar el agente unificado.`;
        }
        base.raw = stdout.slice(0, 2000);
        return base;
    } catch (e: any) {
        return {
            ...base,
            installStatus: "CONNECTION_ERROR",
            lastError: redactSecrets(e?.message || "Error de sonda NOVA"),
        };
    }
}

export async function persistProbe(serverId: string, probe: NovaProbeResult) {
    await ensureAgentRow(serverId);
    const existing = await prisma.novaAgent.findUnique({ where: { serverId } });
    let history: Array<{ t: string; alerts: number }> = [];
    try {
        history = existing?.alertsHistory ? JSON.parse(existing.alertsHistory) : [];
        if (!Array.isArray(history)) history = [];
    } catch {
        history = [];
    }
    history.push({ t: new Date().toISOString(), alerts: probe.activeAlerts });
    history = history.slice(-48); // ~48 samples (refresh every 6h ≈ 12 days; also used on manual refresh)

    await prisma.novaAgent.update({
        where: { serverId },
        data: {
            installStatus: probe.installStatus,
            installedVersion: probe.installedVersion,
            installedSha256: probe.installedSha256,
            lastCheckedAt: new Date(),
            lastRunAt: probe.lastRunAt ? new Date(probe.lastRunAt) : undefined,
            monitoringStatus: probe.monitoringStatus,
            activeAlerts: probe.activeAlerts,
            alertsDetail: JSON.stringify(probe.alertList || []),
            alertsHistory: JSON.stringify(history),
            alertsAck: JSON.stringify(probe.acks || {}),
            configDrift: JSON.stringify(probe.configDrift || []),
            modules: JSON.stringify(probe.modules),
            capabilities: JSON.stringify({
                ...probe.capabilities,
                dockerApps: probe.dockerApps || [],
                updatesManagerPresent: Boolean(probe.updatesManagerPresent),
                webHealth: probe.webHealth,
            }),
            lastError: probe.lastError,
        },
    });
}

async function buildExpectedConfigPublic(serverId: string): Promise<Record<string, unknown>> {
    const novaCfg = await getNovaConfig();
    const agent = await prisma.novaAgent.findUnique({ where: { serverId } });
    let thresholds = { ...novaCfg.thresholds };
    let modules = { linux: true, docker: true, plesk: true, s3: false };
    try {
        if (agent?.modules) modules = { ...modules, ...JSON.parse(agent.modules) };
        if (agent?.thresholds) thresholds = { ...thresholds, ...JSON.parse(agent.thresholds) };
    } catch { /* defaults */ }
    const processIgnore = Array.isArray(thresholds.processIgnore) ? thresholds.processIgnore : [];
    return {
        memory_threshold: thresholds.memory,
        disk_threshold: thresholds.disk,
        docker_memory_threshold: thresholds.dockerMemory,
        process_critical_pct: thresholds.processCriticalPct,
        process_high_pct: thresholds.processHighPct,
        process_growth_pct: thresholds.processGrowthPct,
        process_ignore: processIgnore,
        load_per_cpu_threshold: thresholds.loadPerCpuThreshold,
        inode_threshold: thresholds.inodeThreshold,
        flap_threshold: thresholds.flapThreshold,
        report_hour: novaCfg.reportHour,
        report_timezone: novaCfg.reportTimezone,
        systemd_failed_enabled: novaCfg.systemdFailedEnabled,
        connectivity_check_enabled: true,
        s3_enabled: Boolean(modules.s3),
        plesk_ssl_autodiscovery: Boolean(modules.plesk),
    };
}

function diffConfigPublic(
    remote: Record<string, unknown>,
    expected: Record<string, unknown>
): Array<{ key: string; remote: unknown; expected: unknown }> {
    const drift: Array<{ key: string; remote: unknown; expected: unknown }> = [];
    for (const key of Object.keys(expected)) {
        const exp = expected[key];
        const rem = remote[key];
        if (exp === undefined) continue;
        const same =
            Array.isArray(exp) && Array.isArray(rem)
                ? JSON.stringify([...exp].map(String).sort()) === JSON.stringify([...rem].map(String).sort())
                : String(exp) === String(rem);
        if (!same && rem !== undefined && rem !== null) {
            drift.push({ key, remote: rem, expected: exp });
        }
    }
    return drift.slice(0, 30);
}

/** Acknowledge an alert on the remote agent (suppress Telegram until cleared/recovered). */
export async function ackNovaAlert(
    server: Server,
    alertKey: string,
    opts: { by: string; note?: string }
) {
    const key = String(alertKey || "").trim().slice(0, 200);
    if (!/^[A-Za-z0-9_.:%-]{1,200}$/.test(key)) {
        throw new Error("Clave de alerta no válida");
    }
    const by = String(opts.by || "admin").slice(0, 120);
    const note = String(opts.note || "").slice(0, 300);
    const script = `
import json, datetime
from pathlib import Path
p=Path(${JSON.stringify(REMOTE_STATE)})
state=json.loads(p.read_text()) if p.exists() else {}
acks=state.setdefault('acks', {})
acks[${JSON.stringify(key)}]={'by': ${JSON.stringify(by)}, 'at': datetime.datetime.now().isoformat(), 'note': ${JSON.stringify(note)}}
state['acks']=acks
tmp=p.with_suffix('.tmp')
tmp.write_text(json.dumps(state))
tmp.chmod(0o600)
tmp.replace(p)
print('acked', ${JSON.stringify(key)})
`;
    const remote = `/tmp/.nova-ack-${Date.now()}.py`;
    await uploadSSHFile(server, remote, script, 0o700);
    await executeSSHCommand(server, `python3 ${remote}; rm -f ${remote}`, { timeoutMs: 20000 });
}

/** Mute an alert key on the remote agent state (seconds from now). */
export async function muteNovaAlert(server: Server, alertKey: string, minutes: number) {
    const key = String(alertKey || "").trim().slice(0, 200);
    if (!/^[A-Za-z0-9_.:%-]{1,200}$/.test(key)) {
        throw new Error("Clave de alerta no válida");
    }
    const mins = Math.max(1, Math.min(60 * 24 * 30, Math.floor(Number(minutes) || 60)));
    const until = Math.floor(Date.now() / 1000) + mins * 60;
    const script = `
import json, time
from pathlib import Path
p=Path(${JSON.stringify(REMOTE_STATE)})
state=json.loads(p.read_text()) if p.exists() else {}
mutes=state.setdefault('mutes', {})
mutes[${JSON.stringify(key)}]=${until}
alerts=state.get('alerts') or {}
alerts.pop(${JSON.stringify(key)}, None)
# refresh snapshot
state['alerts']=alerts
state['alerts_snapshot']=[{
  'key': k, 'message': v.get('message'), 'count': v.get('count'),
  'notified': bool(v.get('notified')), 'since': v.get('since'),
} for k,v in sorted(alerts.items()) if v.get('notified')]
state['mutes']=mutes
tmp=p.with_suffix('.tmp')
tmp.write_text(json.dumps(state))
tmp.chmod(0o600)
tmp.replace(p)
print('muted', ${JSON.stringify(key)}, 'until', ${until})
`;
    const remote = `/tmp/.nova-mute-${Date.now()}.py`;
    await uploadSSHFile(server, remote, script, 0o700);
    await executeSSHCommand(server, `python3 ${remote}; rm -f ${remote}`, { timeoutMs: 20000 });
}

async function pushTelegramEnvFile(server: Server, remoteEnvPath: string) {
    const cfg = await getNovaConfig();
    if (!cfg.botToken || !cfg.chatId) return false;
    // Secrets only via SFTP file (mode 600), never as process argv
    const body = [
        `NOVA_TELEGRAM_TOKEN='${cfg.botToken.replace(/'/g, `'\"'\"'`)}'`,
        `NOVA_TELEGRAM_CHAT_ID='${cfg.chatId.replace(/'/g, `'\"'\"'`)}'`,
        "",
    ].join("\n");
    await uploadSSHFile(server, remoteEnvPath, body, 0o600, 20000);
    return true;
}

async function applyThresholdsRemote(server: Server) {
    const novaCfg = await getNovaConfig();
    const agent = await prisma.novaAgent.findUnique({ where: { serverId: server.id } });
    let modules = { linux: true, docker: true, plesk: true, s3: false };
    let thresholds = { ...novaCfg.thresholds };
    let webHealthOverlay: ReturnType<typeof sanitizeWebHealthSettings> | null = null;
    try {
        if (agent?.modules) modules = { ...modules, ...JSON.parse(agent.modules) };
        if (agent?.thresholds) {
            const overlay = JSON.parse(agent.thresholds);
            thresholds = { ...thresholds, ...overlay };
            if (Array.isArray(overlay.processIgnore)) {
                thresholds.processIgnore = overlay.processIgnore;
            }
            if (overlay.webHealth && webHealthSupported(agent?.installedVersion)) {
                webHealthOverlay = sanitizeWebHealthSettings(overlay.webHealth);
            }
        }
    } catch { /* keep defaults */ }

    const processIgnore = (Array.isArray(thresholds.processIgnore) ? thresholds.processIgnore : [])
        .map((x: unknown) => String(x || "").trim())
        .filter((x: string) => /^[A-Za-z0-9_.:-]{1,64}$/.test(x))
        .slice(0, 50);

    const mergeScript = `
import json
from pathlib import Path
cfg_path=Path(${JSON.stringify(REMOTE_CONFIG)})
cfg=json.loads(cfg_path.read_text()) if cfg_path.exists() else {}
cfg['memory_threshold']=${Number(thresholds.memory)}
cfg['disk_threshold']=${Number(thresholds.disk)}
cfg['docker_memory_threshold']=${Number(thresholds.dockerMemory)}
cfg['ssl_days_threshold']=${Number(thresholds.sslDays)}
cfg['backup_max_age_hours']=${Number(thresholds.backupMaxAgeHours)}
cfg['process_critical_pct']=${Number(thresholds.processCriticalPct)}
cfg['process_high_pct']=${Number(thresholds.processHighPct)}
cfg['process_growth_pct']=${Number(thresholds.processGrowthPct)}
cfg['process_ignore']=${JSON.stringify(processIgnore)}
cfg['load_per_cpu_threshold']=${Number(thresholds.loadPerCpuThreshold ?? 1.5)}
cfg['inode_threshold']=${Number(thresholds.inodeThreshold ?? 90)}
cfg['flap_threshold']=${Number(thresholds.flapThreshold ?? 6)}
cfg['report_hour']=${Number(novaCfg.reportHour)}
cfg['report_timezone']=${JSON.stringify(novaCfg.reportTimezone || "Europe/Madrid")}
cfg['report_only_problems']=${Boolean(novaCfg.reportOnlyProblems)}
cfg['report_skip_if_ok']=${novaCfg.reportSkipIfOk !== false}
cfg['systemd_failed_enabled']=${novaCfg.systemdFailedEnabled !== false}
cfg['connectivity_check_enabled']=True
cfg['connectivity_url']='https://1.1.1.1'
cfg['systemd_ignore_units']=['cloud-init.service','cloud-init-local.service','cloud-config.service','cloud-final.service','snap.lxd.activate.service']
cfg['systemd_ignore_patterns']=['cloud-init','cloud-config','cloud-final','snap.','.activate.service']
cfg['maintenance']=${JSON.stringify(novaCfg.maintenance || { enabled: false, timezone: "Europe/Madrid", windows: [] })}
cfg['docker_ignore_name_patterns']=${JSON.stringify(novaCfg.dockerIgnoreNamePatterns || ["-init", "_init-", "migrate", "oneshot"])}
modules=${JSON.stringify(modules)}
if not modules.get('plesk'):
  cfg['plesk_ssl_autodiscovery']=False
if not modules.get('s3'):
  cfg['s3_enabled']=False
web_health=${webHealthOverlay ? JSON.stringify(webHealthSettingsToAgent(webHealthOverlay)) : "None"}
if isinstance(web_health, dict):
  cfg.update(web_health)
cfg_path.parent.mkdir(parents=True, exist_ok=True)
tmp=cfg_path.with_suffix('.tmp')
tmp.write_text(json.dumps(cfg, indent=2)+'\\n')
tmp.chmod(0o600)
tmp.replace(cfg_path)
print('OK')
`;
    const remote = `/tmp/.nova-merge-${Date.now()}.py`;
    await uploadSSHFile(server, remote, mergeScript, 0o700);
    await executeSSHCommand(server, `python3 ${remote}; rm -f ${remote}`, { timeoutMs: 20000 });
}

async function disableLegacyCrons(server: Server, legacyPaths: string[]) {
    const allowed = legacyPaths.filter((p) => LEGACY_CRONS.includes(p));
    if (!allowed.length) return;
    // cronie (Alma/RHEL) puede seguir ejecutando ficheros *.disabled dentro de /etc/cron.d.
    // Sacar el legacy a /etc/obenus-monitor/legacy-cron/.
    const script = `
import shutil, time
from pathlib import Path
paths=${JSON.stringify(allowed)}
stamp=time.strftime('%Y%m%d-%H%M%S')
legacy_dir=Path('/etc/obenus-monitor/legacy-cron')
legacy_dir.mkdir(parents=True, exist_ok=True)
for p in paths:
  src=Path(p)
  if not src.is_file():
    continue
  bak=legacy_dir / (src.name + '.bak-nova-' + stamp)
  shutil.copy2(str(src), str(bak))
  dest=legacy_dir / (src.name + '.disabled')
  src.replace(dest)
  print('moved', p, '->', dest, 'backup', bak)
# Lista cerrada (igual que agente 1.1.0): nunca infra/backups/monitoring/nova
bases=('obenus-alertas','obenus-monitor','nova-s3-monitor')
protect=('obenus-nova','obenus-infra-','obenus-backups','obenus-monitoring')
for path in Path('/etc/cron.d').iterdir():
  if not path.is_file():
    continue
  name=path.name
  if any(name==p.rstrip('-') or name.startswith(p) for p in protect):
    continue
  ok=False
  for base in bases:
    if name==base or name.startswith(base+'.'):
      if base=='obenus-monitor' and name.startswith('obenus-monitoring'):
        continue
      ok=True
      break
  if not ok:
    continue
  dest=legacy_dir / name
  shutil.move(str(path), str(dest))
  print('swept', path, '->', dest)
`;
    const remote = `/tmp/.nova-legacy-${Date.now()}.py`;
    await uploadSSHFile(server, remote, script, 0o700);
    await executeSSHCommand(server, `python3 ${remote}; rm -f ${remote}`, { timeoutMs: 20000 });
}

export type NovaOpType =
    | "install"
    | "update"
    | "reinstall"
    | "diagnose"
    | "refresh"
    | "test_telegram"
    | "configure"
    | "migrate"
    | "repair_private_tmp";

/** Compare dotted versions; returns true if a >= b (numeric segments). */
export function versionAtLeast(a: string | null | undefined, b: string): boolean {
    if (!a) return false;
    const pa = String(a).split(/[^0-9]+/).filter(Boolean).map((x) => parseInt(x, 10) || 0);
    const pb = String(b).split(/[^0-9]+/).filter(Boolean).map((x) => parseInt(x, 10) || 0);
    const n = Math.max(pa.length, pb.length);
    for (let i = 0; i < n; i++) {
        const x = pa[i] || 0;
        const y = pb[i] || 0;
        if (x > y) return true;
        if (x < y) return false;
    }
    return true;
}

export async function runNovaOperation(
    server: Server,
    type: NovaOpType,
    userId?: string | null,
    options?: { force?: boolean; disableLegacy?: boolean }
) {
    const blocked = await pilotBlockReason(server.name, type);
    if (blocked) {
        throw new Error(blocked);
    }

    const agent = await ensureAgentRow(server.id);
    const locked = await acquireNovaLock(server.id);
    if (!locked) {
        throw new Error("Ya hay una operación NOVA en curso en este servidor");
    }

    const op = await prisma.novaOperation.create({
        data: {
            agentId: agent.id,
            type,
            status: "RUNNING",
            userId: userId || null,
            progress: "Iniciando",
        },
    });

    const secrets: string[] = [];
    try {
        const cfg = await getNovaConfig();
        if (cfg.botToken) secrets.push(cfg.botToken);
        if (cfg.chatId) secrets.push(cfg.chatId);

        if (type === "refresh") {
            await prisma.novaOperation.update({ where: { id: op.id }, data: { progress: "Sondeando" } });
            const probe = await probeServerNova(server);
            await persistProbe(server.id, probe);
            await prisma.novaOperation.update({
                where: { id: op.id },
                data: {
                    status: "SUCCESS",
                    progress: "Completado",
                    stdout: redactSecrets(JSON.stringify({
                        installStatus: probe.installStatus,
                        version: probe.installedVersion,
                        sha256: probe.installedSha256,
                        alerts: probe.activeAlerts,
                    }), secrets),
                    finishedAt: new Date(),
                    durationMs: Date.now() - op.startedAt.getTime(),
                },
            });
            return { operationId: op.id, probe };
        }

        if (type === "diagnose") {
            const { stdout, stderr, code } = await executeSSHCommand(
                server,
                `test -f ${REMOTE_AGENT} && python3 ${REMOTE_AGENT} --diagnose || echo 'NOVA no instalado'`,
                { timeoutMs: 30000 }
            );
            const probe = await probeServerNova(server);
            await persistProbe(server.id, probe);
            await prisma.novaOperation.update({
                where: { id: op.id },
                data: {
                    status: code === 0 ? "SUCCESS" : "ERROR",
                    stdout: redactSecrets(stdout, secrets),
                    stderr: redactSecrets(stderr, secrets),
                    progress: "Diagnóstico finalizado",
                    finishedAt: new Date(),
                    durationMs: Date.now() - op.startedAt.getTime(),
                },
            });
            return { operationId: op.id, probe, stdout: redactSecrets(stdout, secrets) };
        }

        if (type === "test_telegram") {
            const { stdout, stderr, code } = await executeSSHCommand(
                server,
                `test -f ${REMOTE_AGENT} && python3 ${REMOTE_AGENT} --test-telegram || echo 'NOVA no instalado'`,
                { timeoutMs: 30000 }
            );
            await prisma.novaOperation.update({
                where: { id: op.id },
                data: {
                    status: code === 0 && !stdout.includes("no instalado") ? "SUCCESS" : "ERROR",
                    stdout: redactSecrets(stdout, secrets),
                    stderr: redactSecrets(stderr, secrets),
                    progress: "Prueba Telegram",
                    finishedAt: new Date(),
                    durationMs: Date.now() - op.startedAt.getTime(),
                },
            });
            return { operationId: op.id, ok: code === 0 };
        }

        if (type === "repair_private_tmp") {
            await prisma.novaOperation.update({
                where: { id: op.id },
                data: { progress: "Comprobando agente ≥ 1.4.1" },
            });
            const probeBefore = await probeServerNova(server);
            if (!probeBefore.connected) {
                throw new Error(probeBefore.lastError || "Sin conectividad SSH");
            }
            if (!probeBefore.installedVersion || !versionAtLeast(probeBefore.installedVersion, "1.4.1")) {
                throw new Error(
                    `Reparación PrivateTmp requiere NOVA ≥ 1.4.1 (instalado: ${probeBefore.installedVersion || "ninguno"}). Actualice el agente primero.`
                );
            }
            const cap = await executeSSHCommand(
                server,
                `test -f ${REMOTE_AGENT} && grep -q 'def repair_private_tmp' ${REMOTE_AGENT} && echo HAS_REPAIR || echo NO_REPAIR`,
                { timeoutMs: 20000 }
            );
            if (!cap.stdout.includes("HAS_REPAIR")) {
                throw new Error("El agente remoto no incluye --repair-private-tmp; actualice a 1.4.1+");
            }

            await prisma.novaOperation.update({
                where: { id: op.id },
                data: { progress: "Dry-run PrivateTmp" },
            });
            const dry = await executeSSHCommand(
                server,
                `python3 ${REMOTE_AGENT} --repair-private-tmp`,
                { timeoutMs: 120000 }
            );
            const dryOut = redactSecrets(dry.stdout || "", secrets);
            const dryErr = redactSecrets(dry.stderr || "", secrets);
            let applyOut = "";
            let applyErr = "";
            let applyCode = 0;
            const nothingToFix =
                /Nada que reparar/i.test(dryOut) ||
                /0 con tmp roto/i.test(dryOut);

            if (!nothingToFix) {
                await prisma.novaOperation.update({
                    where: { id: op.id },
                    data: { progress: "Aplicando reinicios PrivateTmp" },
                });
                const applied = await executeSSHCommand(
                    server,
                    `python3 ${REMOTE_AGENT} --repair-private-tmp --apply`,
                    { timeoutMs: 10 * 60 * 1000 }
                );
                applyOut = redactSecrets(applied.stdout || "", secrets);
                applyErr = redactSecrets(applied.stderr || "", secrets);
                applyCode = applied.code;
            }

            await prisma.novaOperation.update({
                where: { id: op.id },
                data: { progress: "Refrescando estado" },
            });
            const probe = await probeServerNova(server);
            await persistProbe(server.id, probe);

            const combined = [
                "=== DRY-RUN ===",
                dryOut.trim(),
                dryErr.trim() ? `stderr: ${dryErr.trim()}` : "",
                nothingToFix ? "=== APPLY omitido (nada que reparar) ===" : "=== APPLY ===",
                nothingToFix ? "" : applyOut.trim(),
                applyErr.trim() ? `stderr: ${applyErr.trim()}` : "",
            ]
                .filter(Boolean)
                .join("\n");

            const ok = dry.code === 0 && (nothingToFix || applyCode === 0);
            await prisma.novaOperation.update({
                where: { id: op.id },
                data: {
                    status: ok ? "SUCCESS" : "ERROR",
                    stdout: combined.slice(0, 20000),
                    stderr: ok ? null : (applyErr || dryErr || "repair failed").slice(0, 4000),
                    progress: ok
                        ? nothingToFix
                            ? "Sin unidades que reparar"
                            : "Reparación PrivateTmp completada"
                        : "Error en reparación PrivateTmp",
                    finishedAt: new Date(),
                    durationMs: Date.now() - op.startedAt.getTime(),
                },
            });
            if (!ok) {
                await prisma.novaAgent.update({
                    where: { serverId: server.id },
                    data: {
                        lastError: (applyErr || dryErr || "repair_private_tmp failed").slice(0, 500),
                        lastOperationId: op.id,
                    },
                });
            } else {
                await prisma.novaAgent.update({
                    where: { serverId: server.id },
                    data: { lastError: null, lastOperationId: op.id },
                });
            }
            return {
                operationId: op.id,
                ok,
                nothingToFix,
                probe,
                stdout: combined,
            };
        }

        // install / update / reinstall / migrate / configure
        const busyStatus: NovaInstallStatus =
            type === "update" ? "UPDATING" : "INSTALLING";
        await prisma.novaAgent.update({
            where: { serverId: server.id },
            data: { installStatus: busyStatus, lastError: null, lastOperationId: op.id },
        });

        await prisma.novaOperation.update({ where: { id: op.id }, data: { progress: "Comprobando SSH y Python" } });
        const probeBefore = await probeServerNova(server);
        if (!probeBefore.connected) {
            throw new Error(probeBefore.lastError || "Sin conectividad SSH");
        }
        if (!probeBefore.capabilities.pythonOk) {
            throw new Error("Python 3 no disponible en el servidor");
        }
        if (!probeBefore.capabilities.isRootCapable && (server.sshUser || "root") !== "root") {
            // Still attempt — install requires root; surface clear error from agent if fails
        }

        const official = await loadOfficialAgent();
        const needsInstall =
            type === "reinstall" ||
            type === "migrate" ||
            options?.force ||
            !compareAgentHash(probeBefore.installedSha256, official.sha256) ||
            type === "install" ||
            type === "configure";

        if (!needsInstall && type === "update") {
            await persistProbe(server.id, probeBefore);
            await prisma.novaOperation.update({
                where: { id: op.id },
                data: {
                    status: "SUCCESS",
                    progress: "Ya actualizado (SHA-256 idéntico)",
                    stdout: "SKIPPED_SAME_HASH",
                    finishedAt: new Date(),
                    durationMs: Date.now() - op.startedAt.getTime(),
                },
            });
            return { operationId: op.id, skipped: true, probe: probeBefore };
        }

        await prisma.novaOperation.update({ where: { id: op.id }, data: { progress: "Subiendo agente oficial" } });
        const stagePath = `/tmp/obenus-nova-stage-${Date.now()}.py`;
        const envPath = `/tmp/.nova-env-${Date.now()}`;
        await uploadSSHFile(server, stagePath, official.content, 0o700, 60000);

        const hasCreds = await pushTelegramEnvFile(server, envPath);

        const installFlags: string[] = ["--install"];
        if (probeBefore.capabilities.plesk) installFlags.push("--plesk-ssl");
        // S3 only when plesk present; agent also auto-detects
        if (probeBefore.capabilities.plesk) {
            // leave auto-detect; optional force later via modules
        }

        await prisma.novaOperation.update({ where: { id: op.id }, data: { progress: "Instalando / actualizando" } });
        const installCmd = hasCreds
            ? `set -a; . ${envPath}; set +a; python3 ${stagePath} ${installFlags.join(" ")}; ec=$?; rm -f ${envPath} ${stagePath}; exit $ec`
            : `python3 ${stagePath} ${installFlags.join(" ")}; ec=$?; rm -f ${stagePath}; exit $ec`;

        const { stdout, stderr, code } = await executeSSHCommand(server, installCmd, { timeoutMs: 120000 });
        const safeOut = redactSecrets(stdout, secrets);
        const safeErr = redactSecrets(stderr, secrets);

        if (code !== 0) {
            await prisma.novaAgent.update({
                where: { serverId: server.id },
                data: { installStatus: "INSTALL_ERROR", lastError: (safeErr || safeOut).slice(0, 500) },
            });
            await prisma.novaOperation.update({
                where: { id: op.id },
                data: {
                    status: "ERROR",
                    stdout: safeOut,
                    stderr: safeErr,
                    progress: "Error de instalación",
                    finishedAt: new Date(),
                    durationMs: Date.now() - op.startedAt.getTime(),
                },
            });
            return { operationId: op.id, ok: false, stdout: safeOut, stderr: safeErr };
        }

        await prisma.novaOperation.update({ where: { id: op.id }, data: { progress: "Aplicando umbrales y módulos" } });
        try {
            await applyThresholdsRemote(server);
        } catch {
            /* non-fatal */
        }

        if ((type === "migrate" || options?.disableLegacy) && probeBefore.legacyDetected.length) {
            await prisma.novaOperation.update({ where: { id: op.id }, data: { progress: "Desactivando monitores legacy" } });
            await disableLegacyCrons(server, probeBefore.legacyDetected);
        }

        await prisma.novaOperation.update({ where: { id: op.id }, data: { progress: "Verificando estado" } });
        const probeAfter = await probeServerNova(server);
        await persistProbe(server.id, probeAfter);

        const success =
            probeAfter.installStatus === "INSTALLED" ||
            probeAfter.installStatus === "UPDATE_AVAILABLE";

        await prisma.novaOperation.update({
            where: { id: op.id },
            data: {
                status: success ? "SUCCESS" : "ERROR",
                stdout: safeOut,
                stderr: safeErr,
                progress: success ? "Completado" : "Instalación incompleta",
                finishedAt: new Date(),
                durationMs: Date.now() - op.startedAt.getTime(),
            },
        });

        return { operationId: op.id, ok: success, probe: probeAfter, stdout: safeOut };
    } catch (e: any) {
        const msg = redactSecrets(e?.message || "Error NOVA", secrets);
        await prisma.novaAgent.update({
            where: { serverId: server.id },
            data: {
                installStatus: msg.toLowerCase().includes("ssh") || msg.toLowerCase().includes("connect")
                    ? "CONNECTION_ERROR"
                    : "INSTALL_ERROR",
                lastError: msg.slice(0, 500),
            },
        });
        await prisma.novaOperation.update({
            where: { id: op.id },
            data: {
                status: "ERROR",
                stderr: msg,
                progress: "Fallido",
                finishedAt: new Date(),
                durationMs: Date.now() - op.startedAt.getTime(),
            },
        });
        throw e;
    } finally {
        await releaseNovaLock(server.id);
    }
}

export { statusLabel } from "./statusLabel";
