import type { Server } from "@prisma/client";
import { executeSSHCommand } from "../ssh/sshService";
import { prisma } from "../../lib/auth";

export type OsInventoryResult = {
    pendingUpdates: number | null;
    rebootRequired: boolean;
    diskCritical: boolean;
    sampledAt: Date;
};

/**
 * Comandos fijos allowlisted (sin interpolar input de usuario).
 * - Debian/Ubuntu: apt list --upgradable
 * - RHEL-like: dnf/yum check-update
 * - reboot: /var/run/reboot-required o needs-restarting
 * - disco: uso de / >= 90
 */
const INVENTORY_SCRIPT = `set +e
PENDING=""
REBOOT=0
DISK_CRIT=0
if command -v apt-get >/dev/null 2>&1; then
  PENDING=$(apt list --upgradable 2>/dev/null | grep -v '^Listing' | grep -c . || true)
  [ -f /var/run/reboot-required ] && REBOOT=1
elif command -v dnf >/dev/null 2>&1; then
  dnf -q check-update >/tmp/occ-dnf-check 2>/dev/null
  RC=$?
  if [ "$RC" -eq 100 ]; then PENDING=$(grep -cE '^[a-zA-Z0-9]' /tmp/occ-dnf-check 2>/dev/null || echo 0); else PENDING=0; fi
  rm -f /tmp/occ-dnf-check
  needs-restarting -r >/dev/null 2>&1; [ $? -eq 1 ] && REBOOT=1
elif command -v yum >/dev/null 2>&1; then
  yum -q check-update >/tmp/occ-yum-check 2>/dev/null
  RC=$?
  if [ "$RC" -eq 100 ]; then PENDING=$(grep -cE '^[a-zA-Z0-9]' /tmp/occ-yum-check 2>/dev/null || echo 0); else PENDING=0; fi
  rm -f /tmp/occ-yum-check
  needs-restarting -r >/dev/null 2>&1; [ $? -eq 1 ] && REBOOT=1
fi
USED=$(df -P / 2>/dev/null | awk 'NR==2 {gsub(/%/,"",$5); print $5}')
case "$USED" in
  ''|*[!0-9]*) ;;
  *) [ "$USED" -ge 90 ] && DISK_CRIT=1 ;;
esac
PENDING=\${PENDING:-}
echo "PENDING=\${PENDING}"
echo "REBOOT=\${REBOOT}"
echo "DISK_CRIT=\${DISK_CRIT}"
`;

export async function probeOsInventory(server: Server): Promise<OsInventoryResult> {
    const { stdout, code } = await executeSSHCommand(server, INVENTORY_SCRIPT, { timeoutMs: 90_000 });
    if (code !== 0 && !stdout) {
        throw new Error(`Inventario SSH falló (code ${code})`);
    }
    let pendingUpdates: number | null = null;
    let rebootRequired = false;
    let diskCritical = false;
    for (const line of String(stdout || "").split("\n")) {
        const t = line.trim();
        if (t.startsWith("PENDING=")) {
            const v = t.slice("PENDING=".length).trim();
            if (v !== "" && /^\d+$/.test(v)) pendingUpdates = parseInt(v, 10);
        } else if (t.startsWith("REBOOT=")) {
            rebootRequired = t.slice("REBOOT=".length).trim() === "1";
        } else if (t.startsWith("DISK_CRIT=")) {
            diskCritical = t.slice("DISK_CRIT=".length).trim() === "1";
        }
    }
    const sampledAt = new Date();
    await prisma.server.update({
        where: { id: server.id },
        data: {
            osPendingUpdates: pendingUpdates,
            osRebootRequired: rebootRequired,
            osDiskCritical: diskCritical,
            osInventoryAt: sampledAt,
        },
    });
    return { pendingUpdates, rebootRequired, diskCritical, sampledAt };
}
