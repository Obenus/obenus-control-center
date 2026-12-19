import { Server } from "@prisma/client";
import { executeSSHCommand } from "../ssh/sshService";

export type PrivateTmpSnapshot = {
    ok: boolean;
    broken: number;
    checked: number;
    units: string[];
    raw: string;
};

/**
 * Read-only PrivateTmp health snapshot on a remote host.
 * Prefer NOVA CLI dry-run when present; otherwise a lightweight systemctl+nlink probe.
 * Never restarts services.
 */
export async function snapshotPrivateTmp(server: Server): Promise<PrivateTmpSnapshot> {
    const script = `
set +e
if test -f /usr/local/sbin/obenus-nova.py && grep -q 'def repair_private_tmp' /usr/local/sbin/obenus-nova.py 2>/dev/null; then
  out=$(python3 /usr/local/sbin/obenus-nova.py --repair-private-tmp 2>&1)
  echo "$out"
  broken=$(echo "$out" | sed -n 's/.*| \\([0-9][0-9]*\\) con tmp roto.*/\\1/p' | head -1)
  checked=$(echo "$out" | sed -n 's/PrivateTmp: \\([0-9][0-9]*\\) servicios.*/\\1/p' | head -1)
  units=$(echo "$out" | sed -n 's/^ - \\([^ ]*\\).*/\\1/p' | tr '\\n' ',' | sed 's/,$//')
  echo "OCC_PT_META broken=\${broken:-0} checked=\${checked:-0} units=\${units:-}"
  exit 0
fi
python3 - <<'PY'
import json, os, subprocess
units=[]
try:
    out=subprocess.check_output(["systemctl","list-units","--type=service","--state=running","--no-legend","--no-pager"], text=True, timeout=20)
except Exception as e:
    print("OCC_PT_META broken=0 checked=0 units=")
    print("probe_error", e)
    raise SystemExit(0)
checked=0
broken=[]
for line in out.splitlines():
    name=(line.split() or [""])[0]
    if not name.endswith(".service"):
        continue
    try:
        show=subprocess.check_output(["systemctl","show",name,"-p","MainPID","-p","FragmentPath","--no-pager"], text=True, timeout=5)
    except Exception:
        continue
    props=dict(x.split("=",1) for x in show.splitlines() if "=" in x)
    try:
        pid=int(props.get("MainPID") or 0)
    except ValueError:
        pid=0
    if pid<=1:
        continue
    frag=props.get("FragmentPath") or ""
    pt=False
    if frag and os.path.isfile(frag):
        try:
            txt=open(frag,"r",errors="ignore").read()
            pt="PrivateTmp=yes" in txt or "PrivateTmp=true" in txt
        except OSError:
            pass
    if not pt:
        continue
    checked+=1
    bad=False
    for rel in ("tmp","var/tmp"):
        path=f"/proc/{pid}/root/{rel}"
        try:
            st=os.stat(path)
            if st.st_nlink==0:
                bad=True
        except FileNotFoundError:
            bad=True
        except OSError:
            pass
    if bad:
        broken.append(name)
print("OCC_PT_META broken=%d checked=%d units=%s" % (len(broken), checked, ",".join(broken)))
PY
`.trim();

    try {
        const { stdout, code } = await executeSSHCommand(server, script, { timeoutMs: 90000 });
        const text = stdout || "";
        const meta = text.split("\n").reverse().find((l) => l.startsWith("OCC_PT_META")) || "";
        const brokenM = /broken=(\d+)/.exec(meta);
        const checkedM = /checked=(\d+)/.exec(meta);
        const unitsM = /units=([^\n]*)/.exec(meta);
        const units = (unitsM?.[1] || "")
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean);
        return {
            ok: code === 0,
            broken: Number(brokenM?.[1] || 0),
            checked: Number(checkedM?.[1] || 0),
            units,
            raw: text.slice(-2000),
        };
    } catch (e: any) {
        return {
            ok: false,
            broken: -1,
            checked: 0,
            units: [],
            raw: String(e?.message || e).slice(0, 500),
        };
    }
}
