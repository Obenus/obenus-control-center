import { Server } from "@prisma/client";
import { executeSSHCommand, uploadSSHFile } from "../ssh/sshService";
import { redactSecrets } from "../../lib/novaConfig";

export type DockerAppInfo = {
    app: "n8n" | "rustdesk" | "fleet" | "nextcloud" | "glpi" | "kuma";
    profile: "compose" | "docker-run" | "host-script";
    composePath?: string;
    container?: string;
    image?: string;
    version?: string;
    hostScript?: string;
    autoUpdateEligible: boolean;
    notes?: string;
};

export type DockerUpdateResult = {
    ok: boolean;
    app: string;
    profile: string;
    action: "dry-run" | "apply";
    message: string;
    stdout?: string;
    rolledBack?: boolean;
};

const DETECT_SCRIPT = `
import json, os, re, shutil, subprocess
from pathlib import Path

apps=[]

COMPOSE=[
  ("fleet", Path("/opt/fleetdm/compose.yaml")),
  ("rustdesk", Path("/opt/rustdesk/compose.yaml")),
  ("n8n", Path("/opt/n8n/compose.yaml")),
  ("glpi", Path("/opt/glpi/docker-compose.yml")),
  ("glpi", Path("/opt/glpi/compose.yaml")),
  ("nextcloud", Path("/opt/nextcloud-docker/docker-compose.yml")),
]
seen_compose=set()
for name, p in COMPOSE:
  if name in seen_compose: continue
  if p.is_file():
    apps.append({
      "app": name,
      "profile": "compose",
      "composePath": str(p),
      "autoUpdateEligible": True,
      "notes": "compose en " + str(p),
    })
    seen_compose.add(name)

# Nextcloud host updater (ProBetaX)
nc_script=Path("/opt/nextcloud-docker/update-nextcloud.sh")
if nc_script.is_file() and "nextcloud" not in seen_compose:
  apps.append({
    "app": "nextcloud",
    "profile": "host-script",
    "hostScript": str(nc_script),
    "composePath": "/opt/nextcloud-docker/docker-compose.yml",
    "autoUpdateEligible": True,
    "notes": "Updater local OCC-managed (desactiva cron del host)",
  })
  seen_compose.add("nextcloud")
elif nc_script.is_file():
  # compose already listed — mark host-script preference
  for a in apps:
    if a["app"]=="nextcloud":
      a["profile"]="host-script"
      a["hostScript"]=str(nc_script)
      a["notes"]="Updater local OCC-managed (desactiva cron del host)"

if shutil.which("docker"):
  try:
    out=subprocess.check_output(
      ["docker","ps","--format","{{.Names}}|{{.Image}}"],
      universal_newlines=True, timeout=20)
  except Exception:
    out=""
  have_compose_n8n=any(a["app"]=="n8n" for a in apps)
  have_compose_fleet=any(a["app"]=="fleet" for a in apps)
  have_compose_rd=any(a["app"]=="rustdesk" for a in apps)
  have_nc=any(a["app"]=="nextcloud" for a in apps)
  have_glpi=any(a["app"]=="glpi" for a in apps)
  have_kuma=any(a["app"]=="kuma" for a in apps)
  for line in out.splitlines():
    if "|" not in line:
      continue
    name, image = line.split("|", 1)
    img=image.lower()
    def inspect_image_blob(cname):
      try:
        return subprocess.check_output(
          ["docker","inspect","--format",
           '{{.Config.Image}}|{{index .Config.Labels "org.opencontainers.image.version"}}|{{range .RepoTags}}{{.}} {{end}}',
           cname],
          universal_newlines=True, timeout=15).strip()
      except Exception:
        return ""

    def is_n8n(image, cname):
      low=(image or "").lower()
      if "n8nio/n8n" in low or "n8n.io/n8nio/n8n" in low: return True
      blob=inspect_image_blob(cname).lower()
      return ("n8nio/n8n" in blob) or ("n8n.io/n8nio/n8n" in blob)

    def is_fleet(image, cname):
      low=(image or "").lower()
      if "fleetdm/fleet" in low: return True
      blob=inspect_image_blob(cname).lower()
      return "fleetdm/fleet" in blob

    def is_rustdesk(image, cname):
      low=(image or "").lower()
      return "rustdesk/rustdesk-server" in low

    if (not have_compose_n8n) and is_n8n(image, name):
      apps.append({
        "app": "n8n",
        "profile": "docker-run",
        "container": name,
        "image": image,
        "autoUpdateEligible": True,
        "notes": "contenedor docker-run (backup+health+rollback OCC)",
      })
      have_compose_n8n=True
    if (not have_compose_fleet) and is_fleet(image, name):
      ver=""
      try:
        blob=inspect_image_blob(name)
        parts=blob.split("|")
        ver=(parts[1] if len(parts)>1 else "") or ""
      except Exception:
        ver=""
      apps.append({
        "app": "fleet",
        "profile": "docker-run",
        "container": name,
        "image": image,
        "version": ver or None,
        "autoUpdateEligible": True,
        "notes": "Fleet docker-run/Portainer (auto-update OCC con retardo por app)",
      })
      have_compose_fleet=True
    if (not have_compose_rd) and is_rustdesk(image, name):
      apps.append({
        "app": "rustdesk",
        "profile": "docker-run",
        "container": name,
        "image": image,
        "autoUpdateEligible": False,
        "notes": "docker-run rustdesk: detección solo",
      })
      have_compose_rd=True

    def is_glpi(image, cname):
      low=(image or "").lower()
      if "glpi/glpi" in low or "/glpi:" in low: return True
      blob=inspect_image_blob(cname).lower()
      return "glpi/glpi" in blob

    def is_nextcloud(image, cname):
      low=(image or "").lower()
      if "nextcloud" in low: return True
      blob=inspect_image_blob(cname).lower()
      return "nextcloud" in blob

    def is_kuma(image, cname):
      low=(image or "").lower()
      if "uptime-kuma" in low or "louislam/uptime-kuma" in low: return True
      blob=inspect_image_blob(cname).lower()
      return "uptime-kuma" in blob

    if (not have_glpi) and is_glpi(image, name):
      apps.append({
        "app": "glpi",
        "profile": "compose" if Path("/opt/glpi/docker-compose.yml").is_file() else "docker-run",
        "composePath": "/opt/glpi/docker-compose.yml" if Path("/opt/glpi/docker-compose.yml").is_file() else None,
        "container": name,
        "image": image,
        "autoUpdateEligible": True,
        "notes": "GLPI (compose/docker) auto-update OCC",
      })
      have_glpi=True
    if (not have_nc) and is_nextcloud(image, name) and name in ("nextcloud", "nextcloud-app", "nextcloud-nextcloud-1"):
      apps.append({
        "app": "nextcloud",
        "profile": "host-script" if Path("/opt/nextcloud-docker/update-nextcloud.sh").is_file() else "docker-run",
        "hostScript": "/opt/nextcloud-docker/update-nextcloud.sh" if Path("/opt/nextcloud-docker/update-nextcloud.sh").is_file() else None,
        "container": name,
        "image": image,
        "autoUpdateEligible": True,
        "notes": "Nextcloud auto-update OCC",
      })
      have_nc=True
    if (not have_kuma) and is_kuma(image, name):
      ver=""
      try:
        # package version inside container if possible later; use image tag
        if ":" in image and not image.endswith(":latest"):
          ver=image.split(":")[-1]
      except Exception:
        ver=""
      apps.append({
        "app": "kuma",
        "profile": "docker-run",
        "container": name,
        "image": image,
        "version": ver or None,
        "autoUpdateEligible": True,
        "notes": "Uptime Kuma docker-run/Portainer (auto-update OCC)",
      })
      have_kuma=True

# updates manager presence
mgr=Path("/usr/local/sbin/obenus-updates").exists() or Path("/opt/obenus-infra/updates/update-manager.sh").exists()
print(json.dumps({"apps": apps, "updatesManagerPresent": mgr}))
`.trim();

/** Remote inventory of n8n / rustdesk / fleet layouts (no secrets). */
export async function detectDockerApps(server: Server): Promise<{
    apps: DockerAppInfo[];
    updatesManagerPresent: boolean;
}> {
    const remote = `/tmp/.nova-docker-apps-${Date.now()}.py`;
    await uploadSSHFile(server, remote, DETECT_SCRIPT, 0o700, 20000);
    const { stdout, code } = await executeSSHCommand(
        server,
        `python3 ${remote}; ec=$?; rm -f ${remote}; exit $ec`,
        { timeoutMs: 30000 }
    );
    if (code !== 0) {
        return { apps: [], updatesManagerPresent: false };
    }
    try {
        const data = JSON.parse(stdout.trim().split("\n").pop() || "{}");
        return {
            apps: Array.isArray(data.apps) ? data.apps : [],
            updatesManagerPresent: Boolean(data.updatesManagerPresent),
        };
    } catch {
        return { apps: [], updatesManagerPresent: false };
    }
}

/**
 * Safe docker-run n8n update inspired by Directos360 scripts:
 * backup DB+volume → recreate container from inspect → health → rollback.
 * Credentials come only from the running container env (never hardcoded).
 */
export async function updateDockerRunN8n(
    server: Server,
    opts: { apply: boolean; container?: string }
): Promise<DockerUpdateResult> {
    const apply = Boolean(opts.apply);
    const preferred = String(opts.container || "").replace(/[^a-zA-Z0-9_.-]/g, "");
    const remote = `/tmp/.nova-n8n-update-${Date.now()}.py`;
    const script = `
import json, os, shutil, subprocess, time, tarfile, tempfile
from datetime import datetime
from pathlib import Path

APPLY = ${apply ? "True" : "False"}
PREFERRED = ${JSON.stringify(preferred)}
BACKUP_DIR = Path("/var/backups/n8n-occ")
IMAGE = "n8nio/n8n:latest"

def run(cmd, timeout=120, check=True):
    # bytes + utf-8 replace (evita UnicodeDecodeError con salida docker no-UTF8)
    p = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    try:
        out_b, err_b = p.communicate(timeout=timeout)
    except Exception:
        p.kill()
        out_b, err_b = p.communicate()
        raise
    out = (out_b or b"").decode("utf-8", errors="replace")
    err = (err_b or b"").decode("utf-8", errors="replace")
    class R(object):
        pass
    r = R()
    r.returncode = p.returncode
    r.stdout = out
    r.stderr = err
    if check and r.returncode != 0:
        raise RuntimeError("cmd failed %s: %s" % (cmd, (r.stderr or r.stdout)[-500:]))
    return r

def docker_inspect(name):
    p = run(["docker", "inspect", name], check=True)
    return json.loads(p.stdout)[0]

def looks_n8n(image, name):
    low = (image or "").lower()
    if "n8nio/n8n" in low or "n8n.io/n8nio/n8n" in low or low.endswith("/n8n") or ":n8n" in low:
        return True
    # docker ps may show short image id instead of repo:tag
    try:
        ins = run(["docker", "inspect", "--format",
                   "{{.Config.Image}}|{{range .RepoTags}}{{.}} {{end}}", name], check=False, timeout=20)
        blob = (ins.stdout or "").lower()
        return ("n8nio/n8n" in blob) or ("n8n.io/n8nio/n8n" in blob) or ("/n8n:" in blob)
    except Exception:
        return False

# find n8n container (prefer explicit name; image column may be a hash)
ps = run(["docker", "ps", "--format", "{{.Names}}|{{.Image}}"], check=True).stdout
candidates = []
for line in ps.splitlines():
    if "|" not in line:
        continue
    name, image = line.split("|", 1)
    if PREFERRED and name == PREFERRED:
        candidates.insert(0, (name, image))
    elif looks_n8n(image, name):
        candidates.append((name, image))
if PREFERRED:
    preferred_hit = [c for c in candidates if c[0] == PREFERRED]
    if preferred_hit:
        candidates = preferred_hit
    elif not candidates:
        # last resort: use preferred if running
        for line in ps.splitlines():
            if "|" not in line:
                continue
            name, image = line.split("|", 1)
            if name == PREFERRED:
                candidates = [(name, image)]
                break
if not candidates:
    print(json.dumps({"ok": False, "message": "No se encontró contenedor n8n", "rolledBack": False}))
    raise SystemExit(0)
cname, cimage = candidates[0]
ins = docker_inspect(cname)
cfg = ins.get("Config") or {}
host = ins.get("HostConfig") or {}
env_list = cfg.get("Env") or []
env = {}
for e in env_list:
    if "=" in e:
        k, v = e.split("=", 1)
        env[k] = v

# mounts: find .n8n data
data_src = None
for m in (ins.get("Mounts") or []):
    dest = m.get("Destination") or ""
    if dest.rstrip("/").endswith(".n8n") or dest == "/home/node/.n8n":
        data_src = m.get("Source")
        break
if not data_src or not Path(data_src).is_dir():
    print(json.dumps({"ok": False, "message": "No se localizó volumen de datos .n8n", "rolledBack": False}))
    raise SystemExit(0)

db_type = (env.get("DB_TYPE") or "").lower()
pg_host = env.get("DB_POSTGRESDB_HOST") or ""
pg_port = env.get("DB_POSTGRESDB_PORT") or "5432"
pg_db = env.get("DB_POSTGRESDB_DATABASE") or ""
pg_user = env.get("DB_POSTGRESDB_USER") or ""
pg_pass = env.get("DB_POSTGRESDB_PASSWORD") or ""

# find postgres container that has this DB (optional)
pg_container = None
if db_type.startswith("postgres") and pg_db and pg_user:
    ps2 = run(["docker", "ps", "--format", "{{.Names}}|{{.Image}}"], check=True).stdout
    for line in ps2.splitlines():
        name, image = line.split("|", 1) if "|" in line else ("", "")
        if "postgres" in image.lower() or name.lower().startswith("postgres"):
            p = run(
                ["docker", "exec", "-e", "PGPASSWORD="+pg_pass, name,
                 "psql", "-U", pg_user, "-d", pg_db, "-c", "SELECT 1"],
                check=False, timeout=20)
            if p.returncode == 0:
                pg_container = name
                break

ports = host.get("PortBindings") or {}
# keep same published ports
publish = []
for container_port, binds in ports.items():
    if not binds:
        continue
    for b in binds:
        hp = b.get("HostPort")
        if hp:
            publish.append("%s:%s" % (hp, container_port.split("/")[0]))

restart = (host.get("RestartPolicy") or {}).get("Name") or "always"
plan = {
  "container": cname,
  "image_current": cimage,
  "image_target": IMAGE,
  "data_src": data_src,
  "pg_container": pg_container,
  "has_db_backup": bool(pg_container),
  "publish": publish,
  "apply": APPLY,
}
print("PLAN " + json.dumps(plan))

if not APPLY:
    print(json.dumps({"ok": True, "message": "Dry-run OK: backup+update preparados", "rolledBack": False, "plan": plan}))
    raise SystemExit(0)

stamp = datetime.utcnow().strftime("%Y-%m-%d_%H-%M-%S")
BACKUP_DIR.mkdir(parents=True, exist_ok=True)
db_dump = BACKUP_DIR / ("n8n_db_backup_%s.dump" % stamp)
data_tar = BACKUP_DIR / ("n8n_data_backup_%s.tar.gz" % stamp)

# 1) DB backup
if pg_container:
    remote_dump = "/tmp/n8n_occ_%s.dump" % stamp
    run(["docker", "exec", "-e", "PGPASSWORD="+pg_pass, pg_container,
         "pg_dump", "-U", pg_user, "-d", pg_db, "-F", "c", "-f", remote_dump], timeout=600)
    run(["docker", "cp", "%s:%s" % (pg_container, remote_dump), str(db_dump)], timeout=120)
    run(["docker", "exec", pg_container, "rm", "-f", remote_dump], check=False)

# 2) stop + data backup
run(["docker", "stop", cname], check=False)
with tarfile.open(data_tar, "w:gz") as tar:
    tar.add(data_src, arcname=".")

# Save recreate recipe
recipe = {
  "name": cname,
  "image": cimage,
  "env": env_list,
  "binds": host.get("Binds") or [],
  "port_bindings": ports,
  "restart": restart,
  "network_mode": host.get("NetworkMode") or "default",
}
recipe_path = BACKUP_DIR / ("n8n_recipe_%s.json" % stamp)
recipe_path.write_text(json.dumps(recipe))

def recreate_from(image, env_list_use, binds, port_bindings, restart_pol):
    # remove old
    run(["docker", "rm", "-f", cname], check=False)
    cmd = ["docker", "run", "-d", "--name", cname, "--restart", restart_pol or "always"]
    for e in env_list_use:
        cmd += ["-e", e]
    for b in (binds or []):
        cmd += ["-v", b]
    for cp, binds_p in (port_bindings or {}).items():
        if not binds_p:
            continue
        for bp in binds_p:
            hp = bp.get("HostPort")
            if hp:
                cmd += ["-p", "%s:%s" % (hp, cp.split("/")[0])]
    cmd.append(image)
    run(cmd, timeout=180)

def health():
    for _ in range(18):
        p = run(["docker", "inspect", "-f", "{{.State.Running}}", cname], check=False, timeout=10)
        if (p.stdout or "").strip() == "true":
            for cp, binds_p in (ports or {}).items():
                if not binds_p:
                    continue
                hp = binds_p[0].get("HostPort")
                if not hp:
                    continue
                h = run(["curl", "-fsS", "-m", "5", "http://127.0.0.1:%s/" % hp], check=False, timeout=15)
                if h.returncode in (0, 22):
                    return True
            return True
        time.sleep(5)
    return False

def rollback():
    # restore data
    for child in Path(data_src).iterdir():
        if child.is_dir():
            shutil.rmtree(child, ignore_errors=True)
        else:
            try:
                child.unlink()
            except OSError:
                pass
    with tarfile.open(data_tar, "r:gz") as tar:
        tar.extractall(data_src)
    if pg_container and db_dump.is_file():
        remote = "/tmp/n8n_occ_restore.dump"
        run(["docker", "cp", str(db_dump), "%s:%s" % (pg_container, remote)], timeout=120)
        run(["docker", "exec", "-e", "PGPASSWORD="+pg_pass, pg_container,
             "psql", "-U", pg_user, "-d", "postgres", "-c",
             "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname='%s';" % pg_db],
            check=False, timeout=30)
        run(["docker", "exec", "-e", "PGPASSWORD="+pg_pass, pg_container,
             "pg_restore", "-U", pg_user, "-d", pg_db, "-c", remote],
            check=False, timeout=600)
        run(["docker", "exec", pg_container, "rm", "-f", remote], check=False)
    recreate_from(cimage, env_list, host.get("Binds") or [], ports, restart)
    return health()

# pull + recreate with new image
run(["docker", "pull", IMAGE], timeout=600)
recreate_from(IMAGE, env_list, host.get("Binds") or [], ports, restart)
ok = health()
rolled = False
if not ok:
    rolled = True
    ok = rollback()
    print(json.dumps({
      "ok": ok,
      "message": "Update falló health-check; rollback %s" % ("OK" if ok else "FALLIDO"),
      "rolledBack": True,
      "backup_db": str(db_dump) if db_dump.exists() else None,
      "backup_data": str(data_tar),
    }))
else:
    # prune only previous image id if different
    print(json.dumps({
      "ok": True,
      "message": "n8n actualizado OK (%s → %s)" % (cimage, IMAGE),
      "rolledBack": False,
      "backup_db": str(db_dump) if db_dump.exists() else None,
      "backup_data": str(data_tar),
    }))
`.trim();

    await uploadSSHFile(server, remote, script, 0o700, 30000);
    const { stdout, stderr, code } = await executeSSHCommand(
        server,
        `python3 ${remote}; ec=$?; rm -f ${remote}; exit $ec`,
        { timeoutMs: apply ? 900_000 : 120_000 }
    );
    const text = redactSecrets((stdout || "") + "\n" + (stderr || ""));
    const lastJson = [...text.split("\n")].reverse().find((l) => l.trim().startsWith("{"));
    let parsed: any = {};
    try {
        parsed = JSON.parse(lastJson || "{}");
    } catch {
        parsed = {};
    }
    return {
        ok: Boolean(parsed.ok) && code === 0,
        app: "n8n",
        profile: "docker-run",
        action: apply ? "apply" : "dry-run",
        message: String(parsed.message || (code === 0 ? "OK" : "Falló actualización")),
        stdout: text.slice(-6000),
        rolledBack: Boolean(parsed.rolledBack),
    };
}

/** Read the n8n version reported by the running container. */
export async function getRemoteN8nVersion(
    server: Server,
    container?: string
): Promise<{ version?: string; message: string }> {
    const preferred = String(container || "").replace(/[^a-zA-Z0-9_.-]/g, "");
    const cmd = `
python3 - <<'PY'
import json, re, subprocess
preferred = ${JSON.stringify(preferred)}
ps = subprocess.check_output(["docker", "ps", "--format", "{{.Names}}|{{.Image}}"], universal_newlines=True, timeout=20)
name = ""
for line in ps.splitlines():
    if "|" not in line:
        continue
    cname, image = line.split("|", 1)
    if preferred and cname == preferred:
        name = cname
        break
    if not preferred and ("n8nio/n8n" in image or "n8n" in cname):
        name = cname
        break
ver = ""
if name:
    try:
        out = subprocess.check_output(["docker", "exec", name, "n8n", "--version"], universal_newlines=True, timeout=30, stderr=subprocess.DEVNULL)
        m = re.search(r"(\\d+\\.\\d+\\.\\d+)", out or "")
        ver = m.group(1) if m else ""
    except Exception:
        ver = ""
print(json.dumps({"version": ver, "message": "ok" if ver else "sin versión"}))
PY
`;
    const { stdout } = await executeSSHCommand(server, cmd, { timeoutMs: 40_000 });
    try {
        const line = [...(stdout || "").split("\n")].reverse().find((l) => l.trim().startsWith("{"));
        const data = JSON.parse(line || "{}");
        return { version: data.version || undefined, message: String(data.message || "") };
    } catch {
        return { message: "parse failed" };
    }
}

/** Read the installed Nextcloud version. */
export async function getRemoteNextcloudVersion(
    server: Server
): Promise<{ version?: string; message: string }> {
    const cmd = `docker exec -u www-data nextcloud php -r 'require "/var/www/html/version.php"; echo implode(".", $OC_Version);'`;
    const { stdout, code } = await executeSSHCommand(server, cmd, { timeoutMs: 30_000 });
    const version = String(stdout || "").trim();
    if (code === 0 && /^\d+\.\d+\.\d+/.test(version)) return { version, message: "ok" };
    return { message: "sin versión" };
}

/** Read running Fleet version (OCI label or `fleet version`). */
export async function getRemoteFleetVersion(
    server: Server,
    container?: string
): Promise<{ version?: string; container?: string; message: string }> {
    const preferred = String(container || "").replace(/[^a-zA-Z0-9_.-]/g, "");
    const remote = `/tmp/.nova-fleet-ver-${Date.now()}.py`;
    const script = `
import json, subprocess, re

PREFERRED = ${JSON.stringify(preferred)}

def run(cmd, timeout=60):
    p = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    try:
        out_b, err_b = p.communicate(timeout=timeout)
    except Exception:
        p.kill(); out_b, err_b = p.communicate()
    out = (out_b or b"").decode("utf-8", errors="replace")
    err = (err_b or b"").decode("utf-8", errors="replace")
    class R(object): pass
    r = R(); r.returncode = p.returncode; r.stdout = out; r.stderr = err
    return r

def looks_fleet(image, name):
    low = (image or "").lower()
    if "fleetdm/fleet" in low: return True
    ins = run(["docker", "inspect", "--format", "{{.Config.Image}}", name], 15)
    return "fleetdm/fleet" in (ins.stdout or "").lower()

ps = run(["docker", "ps", "--format", "{{.Names}}|{{.Image}}"], 30).stdout
cname = None
for line in ps.splitlines():
    if "|" not in line: continue
    name, image = line.split("|", 1)
    if PREFERRED and name == PREFERRED:
        cname = name; break
    if looks_fleet(image, name):
        cname = name
        if not PREFERRED: break
if not cname:
    print(json.dumps({"message": "sin contenedor fleet"})); raise SystemExit(0)

ins = run(["docker", "inspect", "--format",
           '{{index .Config.Labels "org.opencontainers.image.version"}}|{{.Config.Image}}', cname], 20)
label = (ins.stdout or "").strip().split("|")[0].strip()
ver = label
if not re.match(r"^\\d+\\.\\d+\\.\\d+$", ver or ""):
    fv = run(["docker", "exec", cname, "fleet", "version"], 30)
    m = re.search(r"(\\d+\\.\\d+\\.\\d+)", fv.stdout or "")
    ver = m.group(1) if m else ""
print(json.dumps({"container": cname, "version": ver, "message": "ok" if ver else "sin versión"}))
`.trim();
    await uploadSSHFile(server, remote, script, 0o700, 20000);
    const { stdout, code } = await executeSSHCommand(
        server,
        `python3 ${remote}; ec=$?; rm -f ${remote}; exit $ec`,
        { timeoutMs: 60_000 }
    );
    try {
        const line = [...(stdout || "").split("\n")].reverse().find((l) => l.trim().startsWith("{"));
        const data = JSON.parse(line || "{}");
        return {
            version: data.version || undefined,
            container: data.container || undefined,
            message: String(data.message || (code === 0 ? "ok" : "fail")),
        };
    } catch {
        return { message: "parse failed" };
    }
}

/**
 * Update Fleet docker-run / Portainer stack container to a pinned fleetdm/fleet:vX.Y.Z.
 * Preserves env/mounts/ports/labels; MySQL dump backup when possible; health + rollback.
 */
export async function updateDockerRunFleet(
    server: Server,
    opts: { apply: boolean; container?: string; targetVersion: string }
): Promise<DockerUpdateResult> {
    const apply = Boolean(opts.apply);
    const preferred = String(opts.container || "").replace(/[^a-zA-Z0-9_.-]/g, "");
    const targetVer = String(opts.targetVersion || "").replace(/^fleet-/, "").replace(/^v/, "");
    if (!/^\d+\.\d+\.\d+$/.test(targetVer)) {
        return {
            ok: false,
            app: "fleet",
            profile: "docker-run",
            action: apply ? "apply" : "dry-run",
            message: `versión objetivo inválida: ${opts.targetVersion}`,
        };
    }
    const image = `fleetdm/fleet:v${targetVer}`;
    const remote = `/tmp/.nova-fleet-update-${Date.now()}.py`;
    const script = `
import json, os, re, subprocess, time
from datetime import datetime, timezone
from pathlib import Path

APPLY = ${apply ? "True" : "False"}
PREFERRED = ${JSON.stringify(preferred)}
IMAGE = ${JSON.stringify(image)}
BACKUP_DIR = Path("/var/backups/fleet-occ")

def run(cmd, timeout=180, check=True):
    # bytes + decode replace: docker pull/mysqldump pueden emitir Latin-1 (p.ej. 0xa9 ©)
    p = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    try:
        out_b, err_b = p.communicate(timeout=timeout)
    except Exception:
        p.kill(); out_b, err_b = p.communicate(); raise
    out = (out_b or b"").decode("utf-8", errors="replace")
    err = (err_b or b"").decode("utf-8", errors="replace")
    class R(object): pass
    r = R(); r.returncode = p.returncode; r.stdout = out; r.stderr = err
    if check and r.returncode != 0:
        raise RuntimeError("cmd failed %s: %s" % (cmd, (r.stderr or r.stdout)[-500:]))
    return r

def looks_fleet(image, name):
    low = (image or "").lower()
    if "fleetdm/fleet" in low: return True
    ins = run(["docker", "inspect", "--format", "{{.Config.Image}}", name], check=False, timeout=15)
    return "fleetdm/fleet" in (ins.stdout or "").lower()

def resolve_compose_file(labels):
    cfg = (labels or {}).get("com.docker.compose.project.config_files") or ""
    work = (labels or {}).get("com.docker.compose.project.working_dir") or ""
    candidates = []
    if cfg:
        for part in str(cfg).split(","):
            candidates.append(part.strip())
    if work:
        candidates.append(str(Path(work) / "docker-compose.yml"))
    blob = " ".join(candidates + [cfg, work])
    m = re.search(r"/compose/(\\d+)", blob)
    if m:
        candidates.append("/var/lib/docker/volumes/portainer_data/_data/compose/%s/docker-compose.yml" % m.group(1))
        candidates.append("/data/compose/%s/docker-compose.yml" % m.group(1))
    for c in candidates:
        if c and Path(c).is_file():
            return str(Path(c))
    return None

def listen_ports(env_list, port_bindings=None, exposed=None):
    """Detecta el puerto HTTP de Fleet en CUALQUIER servidor (no asume 1337/8080)."""
    found = []
    def add(p):
        try:
            n = int(p)
        except Exception:
            return
        if 1 <= n <= 65535 and n not in found:
            found.append(n)
    for e in env_list or []:
        if e.startswith("FLEET_SERVER_ADDRESS="):
            addr = e.split("=", 1)[1].strip()
            if ":" in addr:
                add(addr.rsplit(":", 1)[-1])
        elif e.startswith("FLEET_SERVER_PORT="):
            add(e.split("=", 1)[1].strip())
    # PortBindings keys like "1337/tcp" → container port
    for cp in (port_bindings or {}):
        add(str(cp).split("/")[0])
    for cp in (exposed or {}):
        add(str(cp).split("/")[0])
    # candidatos habituales al final (por si el env no declara puerto)
    for p in (8080, 1337, 443, 8443, 80):
        add(p)
    return found

def is_running(name):
    p = run(["docker", "inspect", "-f", "{{.State.Running}}", name], check=False, timeout=10)
    return (p.stdout or "").strip().lower() == "true"

def health_status(name):
    # Avoid bare {{.State.Health.Status}} — falla si el contenedor no tiene healthcheck
    p = run(
        ["docker", "inspect", "-f", "{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}", name],
        check=False, timeout=10,
    )
    return (p.stdout or "").strip().lower() or "none"

def probe_healthz(name, port, tls=False):
    if tls:
        url = "https://127.0.0.1:%s/healthz" % port
        cmd = ["docker", "exec", name, "wget", "--no-check-certificate", "-q", "-O", "-", url]
    else:
        url = "http://127.0.0.1:%s/healthz" % port
        cmd = ["docker", "exec", name, "wget", "-q", "-O", "-", url]
    h = run(cmd, check=False, timeout=15)
    if h.returncode == 0:
        return True
    # fallback curl si wget no está / falla
    if tls:
        cmd2 = ["docker", "exec", name, "curl", "-sk", "-m", "5", "-o", "/dev/null", "-w", "%{http_code}", url]
    else:
        cmd2 = ["docker", "exec", name, "curl", "-sS", "-m", "5", "-o", "/dev/null", "-w", "%{http_code}", url]
    h2 = run(cmd2, check=False, timeout=15)
    code = (h2.stdout or "").strip()
    return code.startswith("2") or code == "401" or code == "403"

def health(name, env_list, port_bindings=None, exposed=None, grace_loops=36):
    ports_try = listen_ports(env_list, port_bindings, exposed)
    tls_forced = any(e == "FLEET_SERVER_TLS=true" for e in (env_list or []))
    tls_modes = [True] if tls_forced else [False, True]
    for i in range(grace_loops):
        if not is_running(name):
            time.sleep(5)
            continue
        st = health_status(name)
        if st == "unhealthy":
            time.sleep(5)
            continue
        if st == "healthy":
            return True
        for port in ports_try:
            for tls in tls_modes:
                if probe_healthz(name, port, tls=tls):
                    return True
        # Tras gracia: contenedor en marcha sin healthcheck docker cuenta como OK
        if i >= 8 and st in ("none", "") and is_running(name):
            return True
        time.sleep(5)
    return False

ps = run(["docker", "ps", "--format", "{{.Names}}|{{.Image}}"], check=True).stdout
cname = None
cimage = None
for line in ps.splitlines():
    if "|" not in line: continue
    name, image = line.split("|", 1)
    if PREFERRED and name == PREFERRED:
        cname, cimage = name, image; break
    if looks_fleet(image, name):
        cname, cimage = name, image
        if not PREFERRED: break
if not cname:
    print(json.dumps({"ok": False, "message": "No se encontró contenedor fleet", "rolledBack": False}))
    raise SystemExit(0)

ins = json.loads(run(["docker", "inspect", cname], check=True).stdout)[0]
cfg = ins.get("Config") or {}
host = ins.get("HostConfig") or {}
env_list = cfg.get("Env") or []
labels = cfg.get("Labels") or {}
ports = host.get("PortBindings") or {}
exposed = cfg.get("ExposedPorts") or {}
restart = (host.get("RestartPolicy") or {}).get("Name") or "unless-stopped"
binds = host.get("Binds") or []
network_mode = host.get("NetworkMode") or "default"
compose_file = resolve_compose_file(labels)
compose_service = (labels or {}).get("com.docker.compose.service") or "fleet"
compose_project = (labels or {}).get("com.docker.compose.project") or "fleet"

# MySQL companion for backup (prefer same project / name with fleet)
pg = None
ps2 = run(["docker", "ps", "--format", "{{.Names}}|{{.Image}}"], check=True).stdout
proj = (labels or {}).get("com.docker.compose.project") or ""
for line in ps2.splitlines():
    if "|" not in line: continue
    name, image = line.split("|", 1)
    if "mysql" not in image.lower() and "mysql" not in name.lower() and "mariadb" not in image.lower():
        continue
    if proj and name.startswith(proj + "-"):
        pg = name; break
    if "fleet" in name.lower():
        pg = name; break
    if pg is None: pg = name

plan = {
  "container": cname, "image_current": cimage, "image_target": IMAGE,
  "mysql": pg, "apply": APPLY, "compose_file": compose_file,
  "listen_ports": listen_ports(env_list, ports, exposed),
}
print("PLAN " + json.dumps(plan))
if not APPLY:
    print(json.dumps({"ok": True, "message": "Dry-run Fleet OK", "rolledBack": False, "plan": plan}))
    raise SystemExit(0)

stamp = datetime.now(timezone.utc).strftime("%Y-%m-%d_%H-%M-%S")
BACKUP_DIR.mkdir(parents=True, exist_ok=True)
db_dump = BACKUP_DIR / ("fleet_db_%s.sql.gz" % stamp)
recipe_path = BACKUP_DIR / ("fleet_recipe_%s.json" % stamp)

# DB backup (best-effort)
if pg:
    menv = json.loads(run(["docker", "inspect", pg], check=True).stdout)[0].get("Config", {}).get("Env") or []
    ed = {}
    for e in menv:
        if "=" in e:
            k,v = e.split("=",1); ed[k]=v
    db = ed.get("MYSQL_DATABASE") or "fleet"
    user = ed.get("MYSQL_USER") or "fleet"
    root = ed.get("MYSQL_ROOT_PASSWORD") or ed.get("MYSQL_PASSWORD") or ""
    dump_user = "root" if ed.get("MYSQL_ROOT_PASSWORD") else user
    dump_pass = root
    remote_dump = "/tmp/fleet_occ_%s.sql" % stamp
    p = run(["docker", "exec", "-e", "MYSQL_PWD="+dump_pass, pg,
             "sh", "-c", "mysqldump -u %s --single-transaction --routines %s > %s" % (dump_user, db, remote_dump)],
            check=False, timeout=600)
    if p.returncode == 0:
        run(["docker", "cp", "%s:%s" % (pg, remote_dump), str(BACKUP_DIR / ("fleet_db_%s.sql" % stamp))], check=False, timeout=120)
        run(["docker", "exec", pg, "rm", "-f", remote_dump], check=False)
        raw = BACKUP_DIR / ("fleet_db_%s.sql" % stamp)
        if raw.is_file():
            run(["gzip", "-f", str(raw)], check=False)

recipe = {
  "name": cname, "image": cimage, "env": env_list, "binds": binds,
  "port_bindings": ports, "restart": restart, "network_mode": network_mode,
  "labels": labels, "compose_file": compose_file,
}
recipe_path.write_text(json.dumps(recipe))

def recreate_from(image, env_list_use, binds_use, port_bindings, restart_pol, labels_use):
    run(["docker", "rm", "-f", cname], check=False)
    cmd = ["docker", "run", "-d", "--name", cname, "--restart", restart_pol or "unless-stopped"]
    if network_mode and network_mode not in ("default", "bridge"):
        cmd += ["--network", network_mode]
    for e in env_list_use:
        cmd += ["-e", e]
    for b in (binds_use or []):
        cmd += ["-v", b]
    for cp, binds_p in (port_bindings or {}).items():
        if not binds_p: continue
        for bp in binds_p:
            hp = bp.get("HostPort")
            if hp:
                cmd += ["-p", "%s:%s" % (hp, cp.split("/")[0])]
    for lk, lv in (labels_use or {}).items():
        if lk and lv is not None:
            cmd += ["--label", "%s=%s" % (lk, lv)]
    # Preserve command from original container when present
    cmd_cfg = cfg.get("Cmd") or ["fleet", "serve"]
    ep = cfg.get("Entrypoint")
    if ep:
        if isinstance(ep, list):
            cmd += ["--entrypoint", ep[0]]
            # remaining entrypoint args are unusual; skip
        else:
            cmd += ["--entrypoint", str(ep)]
    cmd.append(image)
    if isinstance(cmd_cfg, list):
        cmd += [str(x) for x in cmd_cfg]
    run(cmd, timeout=180)

def compose_update(target_image, previous_image):
    cpath = Path(compose_file)
    text = cpath.read_text(encoding="utf-8", errors="replace")
    new = re.sub(
        r'(image:\\s*["\\']?)fleetdm/fleet(?::[^"\\'\\s]+)?(["\\']?)',
        r'\\1' + target_image + r'\\2',
        text,
        count=1,
    )
    if new == text:
        raise RuntimeError("no se pudo sustituir image fleetdm/fleet en compose")
    bak = str(cpath) + ".occ-bak-" + stamp
    Path(bak).write_text(text, encoding="utf-8")
    cpath.write_text(new, encoding="utf-8")
    env_file = cpath.parent / "stack.env"
    base = ["docker", "compose", "-p", compose_project, "-f", str(cpath)]
    if env_file.is_file():
        base += ["--env-file", str(env_file)]
    run(base + ["pull", compose_service], timeout=600, check=False)
    up = run(base + ["up", "-d", "--no-deps", compose_service], timeout=300, check=False)
    if up.returncode != 0:
        # restore compose file and retry previous image
        cpath.write_text(text, encoding="utf-8")
        run(base + ["up", "-d", "--no-deps", compose_service], timeout=300, check=False)
        return False, True
    # nombre real tras compose up (puede cambiar si recrea)
    real = cname
    ps3 = run(["docker", "ps", "--format", "{{.Names}}|{{.Image}}"], check=False).stdout
    for line in (ps3 or "").splitlines():
        if "|" not in line: continue
        n, img = line.split("|", 1)
        if looks_fleet(img, n) and (not compose_project or n.startswith(compose_project + "-") or n == cname):
            real = n; break
    ok = health(real, env_list, ports, exposed)
    if ok:
        return True, False
    # rollback compose image
    cpath.write_text(text, encoding="utf-8")
    run(base + ["pull", compose_service], timeout=600, check=False)
    run(base + ["up", "-d", "--no-deps", compose_service], timeout=300, check=False)
    ok2 = health(real, env_list, ports, exposed)
    return ok2, True

run(["docker", "pull", IMAGE], timeout=600)
ok = False
rolled = False
mode = "docker-run"
if compose_file:
    mode = "compose"
    try:
        ok, rolled = compose_update(IMAGE, cimage)
    except Exception as e:
        print("compose_update_error: " + str(e)[:300])
        mode = "docker-run-fallback"

if mode != "compose":
    run(["docker", "stop", cname], check=False)
    recreate_from(IMAGE, env_list, binds, ports, restart, labels)
    ok = health(cname, env_list, ports, exposed)
    if not ok:
        rolled = True
        recreate_from(cimage, env_list, binds, ports, restart, labels)
        ok = health(cname, env_list, ports, exposed)

if not ok:
    print(json.dumps({
      "ok": False,
      "message": "Fleet update falló health; rollback %s" % ("OK" if rolled and is_running(cname) else "FALLIDO"),
      "rolledBack": rolled,
      "mode": mode,
    }))
else:
    print(json.dumps({
      "ok": True,
      "message": "Fleet actualizado OK (%s → %s) [%s]" % (cimage, IMAGE, mode),
      "rolledBack": rolled,
      "mode": mode,
      "backup_db": str(db_dump) if db_dump.exists() else None,
    }))
`.trim();

    await uploadSSHFile(server, remote, script, 0o700, 30000);
    const { stdout, stderr, code } = await executeSSHCommand(
        server,
        `python3 ${remote}; ec=$?; rm -f ${remote}; exit $ec`,
        { timeoutMs: apply ? 900_000 : 120_000 }
    );
    const text = redactSecrets((stdout || "") + "\n" + (stderr || ""));
    const lastJson = [...text.split("\n")].reverse().find((l) => l.trim().startsWith("{"));
    let parsed: any = {};
    try {
        parsed = JSON.parse(lastJson || "{}");
    } catch {
        parsed = {};
    }
    return {
        ok: Boolean(parsed.ok) && code === 0,
        app: "fleet",
        profile: "docker-run",
        action: apply ? "apply" : "dry-run",
        message: String(
            parsed.message ||
                (code === 0
                    ? "OK"
                    : /UnicodeDecodeError/i.test(text)
                      ? "Falló actualización Fleet: salida remota con caracteres no UTF-8 (corregido en OCC; reintentar)"
                      : /TARGET is not defined/i.test(text)
                        ? "Falló actualización: error interno TARGET (corregido en OCC; reintentar)"
                        : "Falló actualización Fleet")
        ),
        stdout: text.slice(-6000),
        rolledBack: Boolean(parsed.rolledBack),
    };
}

/** Update GLPI compose image tag with DB backup + compose up. */
export async function updateComposeGlpi(
    server: Server,
    opts: { apply: boolean; targetVersion: string }
): Promise<DockerUpdateResult> {
    const ver = String(opts.targetVersion || "").replace(/^v/, "").replace(/[^0-9.]/g, "");
    if (!/^\d+\.\d+\.\d+$/.test(ver)) {
        return {
            ok: false,
            app: "glpi",
            profile: "compose",
            action: opts.apply ? "apply" : "dry-run",
            message: `versión inválida: ${opts.targetVersion}`,
        };
    }
    const apply = opts.apply ? "1" : "0";
    const cmd = `
set -euo pipefail
APPLY=${apply}
TARGET_VER=${JSON.stringify(ver)}
IMAGE="glpi/glpi:$TARGET_VER"
# Resolver compose + contenedor en CUALQUIER servidor (rutas Obenus, Portainer, labels)
python3 - <<'PY'
import json, os, re, subprocess, time
from pathlib import Path

APPLY = ${apply === "1" ? "True" : "False"}
TARGET_VER = ${JSON.stringify(ver)}
IMAGE = "glpi/glpi:%s" % TARGET_VER

def run(cmd, timeout=180, check=False):
    p = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    try:
        out_b, err_b = p.communicate(timeout=timeout)
    except Exception:
        p.kill(); out_b, err_b = p.communicate()
    out = (out_b or b"").decode("utf-8", errors="replace")
    err = (err_b or b"").decode("utf-8", errors="replace")
    class R: pass
    r = R(); r.returncode = p.returncode; r.stdout = out; r.stderr = err
    if check and r.returncode != 0:
        raise RuntimeError((err or out)[-400:])
    return r

def looks_glpi(image, name):
    low = (image or "").lower()
    return "glpi/glpi" in low or "/glpi:" in low or name.lower().endswith("-glpi-1") or "glpi" in name.lower() and "db" not in name.lower() and "mysql" not in name.lower()

ps = run(["docker", "ps", "--format", "{{.Names}}|{{.Image}}"], check=True).stdout
cname = None; cimage = None
for line in ps.splitlines():
    if "|" not in line: continue
    name, image = line.split("|", 1)
    if looks_glpi(image, name):
        # prefer image match
        if "glpi/glpi" in image.lower():
            cname, cimage = name, image; break
        if cname is None:
            cname, cimage = name, image
if not cname:
    print(json.dumps({"ok": False, "message": "No se encontró contenedor GLPI", "rolledBack": False}))
    raise SystemExit(1)

ins = json.loads(run(["docker", "inspect", cname], check=True).stdout)[0]
labels = (ins.get("Config") or {}).get("Labels") or {}
proj = labels.get("com.docker.compose.project") or "glpi"
svc = labels.get("com.docker.compose.service") or "glpi"
cfg_files = labels.get("com.docker.compose.project.config_files") or ""
work = labels.get("com.docker.compose.project.working_dir") or ""

candidates = [
    "/opt/glpi/docker-compose.yml",
    "/opt/glpi/compose.yaml",
    "/opt/glpi/compose.yml",
]
if cfg_files:
    candidates.extend([p.strip() for p in cfg_files.split(",") if p.strip()])
if work:
    candidates.append(str(Path(work) / "docker-compose.yml"))
m = re.search(r"/compose/(\\d+)", " ".join(candidates + [cfg_files, work]))
if m:
    candidates.append("/var/lib/docker/volumes/portainer_data/_data/compose/%s/docker-compose.yml" % m.group(1))
    candidates.append("/data/compose/%s/docker-compose.yml" % m.group(1))

compose = None
for c in candidates:
    if c and Path(c).is_file():
        compose = c; break
if not compose:
    print(json.dumps({"ok": False, "message": "No se encontró docker-compose de GLPI", "rolledBack": False}))
    raise SystemExit(1)

# DB companion
db = None
for line in ps.splitlines():
    if "|" not in line: continue
    name, image = line.split("|", 1)
    lowi = image.lower(); lown = name.lower()
    if "mysql" not in lowi and "mariadb" not in lowi and "mysql" not in lown and "mariadb" not in lown and "-db-" not in lown:
        continue
    if proj and name.startswith(proj + "-"):
        db = name; break
    if "glpi" in lown:
        db = name; break
    if db is None: db = name

print("PLAN current=%s target=%s compose=%s container=%s db=%s apply=%s" % (cimage, IMAGE, compose, cname, db, APPLY))
if not APPLY:
    print(json.dumps({"ok": True, "message": "Dry-run GLPI OK", "rolledBack": False}))
    raise SystemExit(0)

stamp = time.strftime("%Y%m%dT%H%M%SZ", time.gmtime())
bk = Path("/var/backups/glpi-occ"); bk.mkdir(parents=True, exist_ok=True)
cpath = Path(compose)
bak = bk / ("docker-compose.yml.%s" % stamp)
bak.write_text(cpath.read_text(encoding="utf-8", errors="replace"), encoding="utf-8")

if db:
    # dump best-effort without printing secrets
    menv = json.loads(run(["docker", "inspect", db], check=True).stdout)[0].get("Config", {}).get("Env") or []
    ed = {}
    for e in menv:
        if "=" in e:
            k,v = e.split("=",1); ed[k]=v
    root = ed.get("MYSQL_ROOT_PASSWORD") or ed.get("MYSQL_PASSWORD") or ""
    dump_user = "root" if ed.get("MYSQL_ROOT_PASSWORD") else (ed.get("MYSQL_USER") or "root")
    remote = "/tmp/glpi_occ_%s.sql" % stamp
    p = run(["docker", "exec", "-e", "MYSQL_PWD="+root, db, "sh", "-c",
             "mysqldump -u %s --single-transaction --all-databases > %s" % (dump_user, remote)],
            timeout=600)
    if p.returncode == 0:
        host_sql = bk / ("glpi-db.%s.sql" % stamp)
        run(["docker", "cp", "%s:%s" % (db, remote), str(host_sql)], timeout=120)
        run(["docker", "exec", db, "rm", "-f", remote])
        if host_sql.is_file():
            run(["gzip", "-f", str(host_sql)])

text = cpath.read_text(encoding="utf-8", errors="replace")
new = re.sub(
    r'(image:\\s*["\\']?)glpi/glpi:[^"\\'\\s]+(["\\']?)',
    r'\\1glpi/glpi:' + TARGET_VER + r'\\2',
    text,
    count=1,
)
if new == text:
    print(json.dumps({"ok": False, "message": "no se pudo sustituir image glpi/glpi en compose", "rolledBack": False}))
    raise SystemExit(1)
cpath.write_text(new, encoding="utf-8")

env_file = cpath.parent / "stack.env"
base = ["docker", "compose", "-p", proj, "-f", str(cpath)]
if env_file.is_file():
    base += ["--env-file", str(env_file)]
# Si el compose está en /opt/glpi sin project label raro, -p glpi es correcto
run(base + ["pull", svc], timeout=600)
up = run(base + ["up", "-d", svc], timeout=300)
if up.returncode != 0:
    cpath.write_text(text, encoding="utf-8")
    run(base + ["up", "-d", svc], timeout=300)
    print(json.dumps({"ok": False, "message": "GLPI compose up falló; compose restaurado", "rolledBack": True}))
    raise SystemExit(1)

# health: cualquier contenedor glpi del proyecto en running
ok = False
for _ in range(30):
    ps2 = run(["docker", "ps", "--format", "{{.Names}}|{{.Image}}|{{.Status}}"]).stdout
    for line in ps2.splitlines():
        parts = line.split("|")
        if len(parts) < 3: continue
        name, image, status = parts[0], parts[1], parts[2]
        if looks_glpi(image, name) and status.lower().startswith("up"):
            if not proj or name.startswith(proj + "-") or name == cname:
                ok = True; cname = name; break
    if ok: break
    time.sleep(2)

if ok:
    print(json.dumps({"ok": True, "message": "GLPI actualizado a %s" % TARGET_VER, "rolledBack": False}))
    raise SystemExit(0)

cpath.write_text(text, encoding="utf-8")
run(base + ["up", "-d", svc], timeout=300)
print(json.dumps({"ok": False, "message": "GLPI health falló; compose restaurado", "rolledBack": True}))
raise SystemExit(1)
PY
`;
    const { stdout, stderr, code } = await executeSSHCommand(server, cmd, {
        timeoutMs: opts.apply ? 900_000 : 60_000,
    });
    const text = redactSecrets((stdout || "") + "\n" + (stderr || ""));
    const lastJson = [...text.split("\n")].reverse().find((l) => l.trim().startsWith("{"));
    let parsed: any = {};
    try {
        parsed = JSON.parse(lastJson || "{}");
    } catch {
        parsed = {};
    }
    return {
        ok: Boolean(parsed.ok) && code === 0,
        app: "glpi",
        profile: "compose",
        action: opts.apply ? "apply" : "dry-run",
        message: String(parsed.message || (code === 0 ? "OK" : "Falló GLPI")),
        stdout: text.slice(-6000),
        rolledBack: Boolean(parsed.rolledBack),
    };
}

/** Update Uptime Kuma docker-run container to pinned version. */
export async function updateDockerRunKuma(
    server: Server,
    opts: { apply: boolean; container?: string; targetVersion: string }
): Promise<DockerUpdateResult> {
    const apply = Boolean(opts.apply);
    const preferred = String(opts.container || "uptime-kuma").replace(/[^a-zA-Z0-9_.-]/g, "");
    const ver = String(opts.targetVersion || "").replace(/^v/, "").replace(/[^0-9.]/g, "");
    if (!/^\d+\.\d+\.\d+$/.test(ver)) {
        return {
            ok: false,
            app: "kuma",
            profile: "docker-run",
            action: apply ? "apply" : "dry-run",
            message: `versión inválida: ${opts.targetVersion}`,
        };
    }
    const image = `louislam/uptime-kuma:${ver}`;
    // Reuse fleet-style recreate via generic python
    const remote = `/tmp/.nova-kuma-update-${Date.now()}.py`;
    const script = `
import json, subprocess, time
APPLY = ${apply ? "True" : "False"}
PREFERRED = ${JSON.stringify(preferred)}
IMAGE = ${JSON.stringify(image)}

def run(cmd, timeout=180, check=True):
    p = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    try:
        out_b, err_b = p.communicate(timeout=timeout)
    except Exception:
        p.kill(); out_b, err_b = p.communicate(); raise
    out = (out_b or b"").decode("utf-8", errors="replace")
    err = (err_b or b"").decode("utf-8", errors="replace")
    class R(object): pass
    r = R(); r.returncode = p.returncode; r.stdout = out; r.stderr = err
    if check and r.returncode != 0:
        raise RuntimeError((r.stderr or r.stdout)[-400:])
    return r

ps = run(["docker","ps","--format","{{.Names}}|{{.Image}}"], check=True).stdout
cname=None; cimage=None
for line in ps.splitlines():
    if "|" not in line: continue
    name, image = line.split("|",1)
    low=image.lower()
    if name==PREFERRED or "uptime-kuma" in low or "louislam/uptime-kuma" in low:
        cname,cimage=name,image
        if name==PREFERRED: break
if not cname:
    print(json.dumps({"ok":False,"message":"sin contenedor kuma","rolledBack":False})); raise SystemExit(0)
ins=json.loads(run(["docker","inspect",cname],check=True).stdout)[0]
cfg=ins.get("Config") or {}; host=ins.get("HostConfig") or {}
env_list=cfg.get("Env") or []; labels=cfg.get("Labels") or {}
ports=host.get("PortBindings") or {}; binds=host.get("Binds") or []
restart=(host.get("RestartPolicy") or {}).get("Name") or "unless-stopped"
network_mode=host.get("NetworkMode") or "default"
print("PLAN "+json.dumps({"container":cname,"from":cimage,"to":IMAGE,"apply":APPLY}))
if not APPLY:
    print(json.dumps({"ok":True,"message":"Dry-run Kuma OK","rolledBack":False})); raise SystemExit(0)
run(["docker","pull",IMAGE], timeout=600)
run(["docker","stop",cname], check=False)

def recreate(image):
    run(["docker","rm","-f",cname], check=False)
    cmd=["docker","run","-d","--name",cname,"--restart",restart]
    if network_mode and network_mode not in ("default","bridge"):
        cmd += ["--network", network_mode]
    for e in env_list: cmd += ["-e", e]
    for b in binds: cmd += ["-v", b]
    for cp, binds_p in (ports or {}).items():
        if not binds_p: continue
        for bp in binds_p:
            hp=bp.get("HostPort")
            if hp: cmd += ["-p","%s:%s"%(hp, cp.split("/")[0])]
    for lk,lv in (labels or {}).items():
        if lk and lv is not None: cmd += ["--label","%s=%s"%(lk,lv)]
    cmd.append(image)
    run(cmd, timeout=180)

def health():
    for _ in range(24):
        # No usar {{.State.Health.Status}} a pelo: falla sin healthcheck
        p=run(["docker","inspect","-f","{{.State.Running}} {{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}",cname], check=False, timeout=10)
        line=(p.stdout or "").strip().lower()
        if line.startswith("true") and "unhealthy" not in line:
            return True
        time.sleep(5)
    return False

recreate(IMAGE)
ok=health(); rolled=False
if not ok:
    rolled=True; recreate(cimage); ok=health()
    print(json.dumps({"ok":ok,"message":"Kuma health falló; rollback %s"%("OK" if ok else "FALLIDO"),"rolledBack":True}))
else:
    print(json.dumps({"ok":True,"message":"Kuma actualizado OK (%s → %s)"%(cimage,IMAGE),"rolledBack":False}))
`.trim();
    await uploadSSHFile(server, remote, script, 0o700, 20000);
    const { stdout, stderr, code } = await executeSSHCommand(
        server,
        `python3 ${remote}; ec=$?; rm -f ${remote}; exit $ec`,
        { timeoutMs: apply ? 900_000 : 120_000 }
    );
    const text = redactSecrets((stdout || "") + "\n" + (stderr || ""));
    const lastJson = [...text.split("\n")].reverse().find((l) => l.trim().startsWith("{"));
    let parsed: any = {};
    try {
        parsed = JSON.parse(lastJson || "{}");
    } catch {
        parsed = {};
    }
    return {
        ok: Boolean(parsed.ok) && code === 0,
        app: "kuma",
        profile: "docker-run",
        action: apply ? "apply" : "dry-run",
        message: String(parsed.message || (code === 0 ? "OK" : "Falló Kuma")),
        stdout: text.slice(-6000),
        rolledBack: Boolean(parsed.rolledBack),
    };
}

/** Nextcloud: disable host update crons; optionally run local updater script. */
export async function disableNextcloudHostCron(
    server: Server
): Promise<{ ok: boolean; message: string; stdout?: string }> {
    const cmd = `
set -euo pipefail
# Comment out update-nextcloud.sh cron lines (keep nextcloud.php cron & backups)
tmp=$(mktemp)
crontab -l 2>/dev/null | sed -E 's|^([^#].*update-nextcloud\\.sh.*)$|# DISABLED-BY-OCC: \\1|' > "$tmp" || true
crontab "$tmp"
rm -f "$tmp"
echo 'crontab_updated'
crontab -l 2>/dev/null | grep -E 'nextcloud|DISABLED-BY-OCC' || true
# marker
mkdir -p /opt/nextcloud-docker
cat > /opt/nextcloud-docker/README-OCC-UPDATES.txt <<'EOF'
Actualizaciones de Nextcloud gestionadas por Obenus Control Center (NOVA).
El cron local de update-nextcloud.sh está desactivado.
EOF
`;
    const { stdout, stderr, code } = await executeSSHCommand(server, cmd, { timeoutMs: 20_000 });
    const text = redactSecrets((stdout || "") + "\n" + (stderr || ""));
    return {
        ok: code === 0,
        message: code === 0 ? "Cron update-nextcloud desactivado" : "No se pudo desactivar cron Nextcloud",
        stdout: text.slice(-2000),
    };
}

export async function checkNextcloudNeedsUpdate(
    server: Server
): Promise<{ needsUpdate: boolean; blocked: boolean; current?: string; message: string }> {
    const cmd = `
python3 - <<'PY'
import json, subprocess, pathlib
block=pathlib.Path('/opt/nextcloud-docker/update-v2-blocked.json')
blocked=block.is_file()
cur=''
try:
  cur=subprocess.check_output(
    ['docker','exec','-u','www-data','nextcloud','php','-r',
     'require "/var/www/html/version.php"; echo ".".join(str(x) for x in $OC_Version);'],
    universal_newlines=True, timeout=30).strip()
except Exception as e:
  cur=''
# Hub digest vs local for nextcloud:35-apache (major from version)
major=(cur.split('.')[0] if cur else '35')
image='nextcloud:%s-apache'%major
# If blocked, report without claiming update
print(json.dumps({"blocked": blocked, "current": cur, "image": image,
  "needsUpdate": False if blocked else None,
  "message": "bloqueado: revisar update-v2-blocked.json" if blocked else "ok"}))
PY
# If not blocked, use updater --check exit + compare digests lightly
if [ ! -f /opt/nextcloud-docker/update-v2-blocked.json ]; then
  /opt/nextcloud-docker/update-nextcloud.sh --check >/tmp/nc-check.out 2>/tmp/nc-check.err || true
  # Digest compare for library/nextcloud:MAJOR-apache vs running image id
  python3 - <<'PY'
import json,subprocess,re,urllib.request
prev=json.loads(open('/dev/stdin').read()) if False else {}
# read current from docker
try:
  cur=subprocess.check_output(['docker','exec','-u','www-data','nextcloud','php','-r',
    'require "/var/www/html/version.php"; print(".".join(str(x) for x in $OC_Version));'],
    universal_newlines=True, timeout=30).strip()
except Exception:
  cur=''
major=(cur.split('.')+[ '35'])[0]
tag='%s-apache'%major
# local id of running container image
try:
  local=subprocess.check_output(['docker','inspect','-f','{{.Image}}','nextcloud'], universal_newlines=True).strip()
except Exception:
  local=''
# pull tag to refresh and compare (may be heavy) — only inspect remote manifest digest via skopeo/curl if available
needs=False
msg='sin cambios detectados'
try:
  subprocess.check_call(['docker','pull','nextcloud:%s'%tag], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=600)
  lat=subprocess.check_output(['docker','image','inspect','-f','{{.Id}}','nextcloud:%s'%tag], universal_newlines=True).strip()
  needs=bool(local and lat and local!=lat)
  msg='hay actualización' if needs else 'ya en latest del canal'
except Exception as e:
  msg='check pull: %s'%type(e).__name__
print(json.dumps({"blocked":False,"current":cur,"needsUpdate":needs,"message":msg}))
PY
fi
`;
    const { stdout, code } = await executeSSHCommand(server, cmd, { timeoutMs: 700_000 });
    try {
        const line = [...(stdout || "").split("\n")].reverse().find((l) => l.trim().startsWith("{"));
        const data = JSON.parse(line || "{}");
        return {
            needsUpdate: Boolean(data.needsUpdate) && !data.blocked && code === 0,
            blocked: Boolean(data.blocked),
            current: data.current,
            message: String(data.message || ""),
        };
    } catch {
        return { needsUpdate: false, blocked: false, message: "parse failed" };
    }
}

export async function updateNextcloudHostScript(
    server: Server,
    opts: { apply: boolean }
): Promise<DockerUpdateResult> {
    if (!opts.apply) {
        const check = await checkNextcloudNeedsUpdate(server);
        return {
            ok: !check.blocked,
            app: "nextcloud",
            profile: "host-script",
            action: "dry-run",
            message: check.blocked
                ? `Bloqueado: ${check.message}`
                : check.needsUpdate
                  ? `Dry-run: hay actualización (actual ${check.current || "?"})`
                  : `Dry-run: ${check.message}`,
        };
    }
    await disableNextcloudHostCron(server);
    const { stdout, stderr, code } = await executeSSHCommand(
        server,
        `
if [ -f /opt/nextcloud-docker/update-v2-blocked.json ]; then
  echo '{"ok":false,"message":"Nextcloud bloqueado (update-v2-blocked.json); revisión manual","rolledBack":false}'
  exit 2
fi
/opt/nextcloud-docker/update-nextcloud.sh --update
ec=$?
if [ $ec -eq 0 ]; then echo '{"ok":true,"message":"Nextcloud update script OK","rolledBack":false}'; else echo '{"ok":false,"message":"Nextcloud update script falló","rolledBack":false}'; fi
exit $ec
`,
        { timeoutMs: 1_800_000 }
    );
    const text = redactSecrets((stdout || "") + "\n" + (stderr || ""));
    const lastJson = [...text.split("\n")].reverse().find((l) => l.trim().startsWith("{"));
    let parsed: any = {};
    try {
        parsed = JSON.parse(lastJson || "{}");
    } catch {
        parsed = {};
    }
    return {
        ok: Boolean(parsed.ok) && code === 0,
        app: "nextcloud",
        profile: "host-script",
        action: "apply",
        message: String(parsed.message || (code === 0 ? "OK" : "Falló Nextcloud")),
        stdout: text.slice(-6000),
        rolledBack: Boolean(parsed.rolledBack),
    };
}

export async function getRemoteKumaVersion(
    server: Server,
    container?: string
): Promise<{ version?: string; container?: string; message: string }> {
    const preferred = String(container || "uptime-kuma").replace(/[^a-zA-Z0-9_.-]/g, "");
    const cmd = `
python3 - <<'PY'
import json,subprocess,re
PREFERRED=${JSON.stringify(preferred)}
ps=subprocess.check_output(["docker","ps","--format","{{.Names}}|{{.Image}}"],universal_newlines=True,timeout=20)
cname=None
for line in ps.splitlines():
  if "|" not in line: continue
  name,image=line.split("|",1)
  if name==PREFERRED or "uptime-kuma" in image.lower():
    cname=name
    if name==PREFERRED: break
if not cname:
  print(json.dumps({"message":"sin kuma"})); raise SystemExit(0)
ver=""
try:
  out=subprocess.check_output(["docker","exec",cname,"node","-p","require('/app/package.json').version"],universal_newlines=True,timeout=20)
  ver=out.strip()
except Exception:
  pass
if not re.match(r"^\\d+\\.\\d+\\.\\d+$", ver or ""):
  try:
    img=subprocess.check_output(["docker","inspect","-f","{{.Config.Image}}",cname],universal_newlines=True).strip()
    m=re.search(r":(\\d+\\.\\d+\\.\\d+)$", img)
    ver=m.group(1) if m else ""
  except Exception:
    ver=""
print(json.dumps({"container":cname,"version":ver,"message":"ok" if ver else "sin versión"}))
PY
`;
    const { stdout } = await executeSSHCommand(server, cmd, { timeoutMs: 40_000 });
    try {
        const line = [...(stdout || "").split("\n")].reverse().find((l) => l.trim().startsWith("{"));
        const data = JSON.parse(line || "{}");
        return { version: data.version || undefined, container: data.container, message: String(data.message || "") };
    } catch {
        return { message: "parse failed" };
    }
}

export async function getRemoteGlpiVersion(
    server: Server
): Promise<{ version?: string; message: string }> {
    const cmd = `
python3 - <<'PY'
import json,re,pathlib,subprocess
ver=""
for cand in ("/opt/glpi/docker-compose.yml","/opt/glpi/compose.yaml","/opt/glpi/compose.yml"):
  p=pathlib.Path(cand)
  if p.is_file():
    m=re.search(r'glpi/glpi:([^\\s"\\']+)', p.read_text(encoding="utf-8", errors="replace"))
    if m: ver=m.group(1).lstrip('v'); break
try:
  ps=subprocess.check_output(["docker","ps","--format","{{.Names}}|{{.Image}}"],universal_newlines=True,timeout=20)
  for line in ps.splitlines():
    if "|" not in line: continue
    name,img=line.split("|",1)
    if "glpi/glpi" not in img.lower(): continue
    m=re.search(r':(\\d+\\.\\d+\\.\\d+)$', img)
    if m: ver=m.group(1)
    if not ver:
      try:
        out=subprocess.check_output(["docker","exec",name,"cat","/var/www/glpi/version"],universal_newlines=True,timeout=15).strip()
        m2=re.search(r'(\\d+\\.\\d+\\.\\d+)', out)
        if m2: ver=m2.group(1)
      except Exception:
        pass
    break
except Exception:
  pass
print(json.dumps({"version":ver,"message":"ok" if ver else "sin versión"}))
PY
`;
    const { stdout } = await executeSSHCommand(server, cmd, { timeoutMs: 30_000 });
    try {
        const line = [...(stdout || "").split("\n")].reverse().find((l) => l.trim().startsWith("{"));
        const data = JSON.parse(line || "{}");
        return { version: data.version || undefined, message: String(data.message || "") };
    } catch {
        return { message: "parse failed" };
    }
}

/** Apply a single compose app update via local obenus-updates transaction engine. */
export async function applyComposeAppUpdate(
    server: Server,
    app: "fleet" | "n8n" | "rustdesk",
    targetVersion: string
): Promise<DockerUpdateResult> {
    const ver = String(targetVersion).replace(/[^a-zA-Z0-9._+-]/g, "");
    const cmd =
        `export OBENUS_UPDATE_YES=1; ` +
        `if [ -f /opt/obenus-infra/updates/lib/transaction.py ]; then ` +
        `python3 /opt/obenus-infra/updates/lib/transaction.py --update ${app} ${ver}; ` +
        `elif [ -x /usr/local/sbin/obenus-updates ]; then ` +
        `/usr/local/sbin/obenus-updates --auto; ` +
        `else echo NO_MANAGER; exit 2; fi`;
    const { stdout, stderr, code } = await executeSSHCommand(server, cmd, { timeoutMs: 1_800_000 });
    const text = redactSecrets((stdout || "") + "\n" + (stderr || ""));
    return {
        ok: code === 0,
        app,
        profile: "compose",
        action: "apply",
        message: code === 0 ? `${app} → ${ver} OK` : `${app} update falló`,
        stdout: text.slice(-6000),
    };
}

/** Setup / enable NOVA compose-based updates manager on host. */
export async function runComposeUpdatesSetup(
    server: Server,
    opts: { apply: boolean; enableAuto?: boolean; delayDays?: number }
): Promise<DockerUpdateResult> {
    const agent = "/usr/local/sbin/obenus-nova.py";
    const delay = Math.max(3, Math.min(30, Math.floor(Number(opts.delayDays) || 3)));
    const steps: string[] = [];
    if (opts.apply) {
        steps.push(`python3 ${agent} --setup-updates --apply`);
        if (opts.enableAuto) {
            // Enable manager config, but DISABLE local cron — OCC schedules updates.
            steps.push(
                `test -x /usr/local/sbin/obenus-updates && /usr/local/sbin/obenus-updates --enable-auto || ` +
                    `test -x /opt/obenus-infra/updates/update-manager.sh && /opt/obenus-infra/updates/update-manager.sh --enable-auto || true`
            );
            steps.push(
                `CONF=/opt/obenus-infra/config/auto-updates.conf; ` +
                    `if [ -f "$CONF" ]; then ` +
                    `sed -i -E 's/^ENABLED=.*/ENABLED=1/; s/^DELAY_DAYS=.*/DELAY_DAYS=${delay}/; s/^DRY_RUN=.*/DRY_RUN=0/' "$CONF"; ` +
                    `grep -q '^DELAY_DAYS=' "$CONF" || echo 'DELAY_DAYS=${delay}' >> "$CONF"; fi`
            );
            steps.push(
                `if [ -f /etc/cron.d/obenus-auto-updates ]; then ` +
                    `mv -f /etc/cron.d/obenus-auto-updates /etc/cron.d/obenus-auto-updates.disabled-by-occ; fi`
            );
        }
    } else {
        steps.push(`python3 ${agent} --setup-updates`);
    }
    const { stdout, stderr, code } = await executeSSHCommand(server, steps.join(" && "), {
        timeoutMs: 300_000,
    });
    const text = redactSecrets((stdout || "") + "\n" + (stderr || ""));
    return {
        ok: code === 0,
        app: "compose-manager",
        profile: "compose",
        action: opts.apply ? "apply" : "dry-run",
        message:
            code === 0
                ? opts.enableAuto
                    ? `Gestor compose listo; cron local OFF; OCC gestiona auto (delay ${delay}d)`
                    : opts.apply
                      ? "Gestor compose aplicado (auto aún off salvo enable)"
                      : "Dry-run setup-updates OK"
                : "Fallo setup-updates",
        stdout: text.slice(-6000),
    };
}
