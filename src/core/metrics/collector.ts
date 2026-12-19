import { Server } from "@prisma/client";
import { executeSSHCommand } from "../ssh/sshService";

export type ServerMetrics = {
    cpu: number;
    ram: number;
    disk: number;
    cores: number | null;
    ramUsedMb: number | null;
    ramTotalMb: number | null;
    diskUsedGb: number | null;
    diskTotalGb: number | null;
    load1: number | null;
    load5: number | null;
    load15: number | null;
    uptimeSeconds: number | null;
};

function parseNum(v: string | undefined): number | null {
    if (v == null || v === "") return null;
    const n = Number(String(v).replace(",", "."));
    return Number.isFinite(n) ? n : null;
}

export async function fetchServerMetrics(server: Server): Promise<ServerMetrics> {
    // Campos etiquetados para parseo robusto (una línea = un valor).
    const command = `
set +e
CPU=$(top -bn1 2>/dev/null | grep -F "Cpu(s)" | sed "s/.*, *\\([0-9.]*\\)%* id.*/\\1/" | awk '{print 100 - $1}')
RAM_PCT=$(free -m 2>/dev/null | awk '/Mem:/ { if ($2>0) printf("%.1f", $3/$2*100); else print 0 }')
RAM_USED=$(free -m 2>/dev/null | awk '/Mem:/ {print $3}')
RAM_TOTAL=$(free -m 2>/dev/null | awk '/Mem:/ {print $2}')
DISK_PCT=$(df -P / 2>/dev/null | awk 'NR==2 { gsub(/%/,"",$5); print $5 }')
DISK_USED=$(df -PB1 / 2>/dev/null | awk 'NR==2 { printf("%.1f", $3/1024/1024/1024) }')
DISK_TOTAL=$(df -PB1 / 2>/dev/null | awk 'NR==2 { printf("%.1f", $2/1024/1024/1024) }')
CORES=$(nproc 2>/dev/null || getconf _NPROCESSORS_ONLN 2>/dev/null)
LOAD=$(awk '{print $1,$2,$3}' /proc/loadavg 2>/dev/null)
UPTIME=$(awk '{print int($1)}' /proc/uptime 2>/dev/null)
printf 'CPU:%s\\n' "$CPU"
printf 'RAM:%s\\n' "$RAM_PCT"
printf 'RAM_USED:%s\\n' "$RAM_USED"
printf 'RAM_TOTAL:%s\\n' "$RAM_TOTAL"
printf 'DISK:%s\\n' "$DISK_PCT"
printf 'DISK_USED:%s\\n' "$DISK_USED"
printf 'DISK_TOTAL:%s\\n' "$DISK_TOTAL"
printf 'CORES:%s\\n' "$CORES"
printf 'LOAD:%s\\n' "$LOAD"
printf 'UPTIME:%s\\n' "$UPTIME"
`;

    const { stdout, code } = await executeSSHCommand(server, command);
    if (code !== 0 && !stdout.trim()) throw new Error("SSH command failed for metrics");

    let cpu = 0,
        ram = 0,
        disk = 0;
    let cores: number | null = null;
    let ramUsedMb: number | null = null;
    let ramTotalMb: number | null = null;
    let diskUsedGb: number | null = null;
    let diskTotalGb: number | null = null;
    let load1: number | null = null;
    let load5: number | null = null;
    let load15: number | null = null;
    let uptimeSeconds: number | null = null;

    stdout.split("\n").forEach((line) => {
        const idx = line.indexOf(":");
        if (idx < 0) return;
        const key = line.slice(0, idx).trim();
        const val = line.slice(idx + 1).trim();
        if (key === "CPU") cpu = parseNum(val) ?? 0;
        if (key === "RAM") ram = parseNum(val) ?? 0;
        if (key === "DISK") disk = parseNum(val) ?? 0;
        if (key === "CORES") cores = parseNum(val);
        if (key === "RAM_USED") ramUsedMb = parseNum(val);
        if (key === "RAM_TOTAL") ramTotalMb = parseNum(val);
        if (key === "DISK_USED") diskUsedGb = parseNum(val);
        if (key === "DISK_TOTAL") diskTotalGb = parseNum(val);
        if (key === "UPTIME") uptimeSeconds = parseNum(val);
        if (key === "LOAD") {
            const parts = val.split(/\s+/);
            load1 = parseNum(parts[0]);
            load5 = parseNum(parts[1]);
            load15 = parseNum(parts[2]);
        }
    });

    return {
        cpu: Math.round(cpu * 10) / 10,
        ram: Math.round(ram * 10) / 10,
        disk: Math.round(disk * 10) / 10,
        cores,
        ramUsedMb,
        ramTotalMb,
        diskUsedGb,
        diskTotalGb,
        load1,
        load5,
        load15,
        uptimeSeconds,
    };
}
