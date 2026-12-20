/** Informe diario de solo fallos. Sin secretos ni líneas de log en bruto. */

export const REPORT_TZ = "Europe/Madrid";

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const IP_RE = /^(?:\d{1,3}\.){3}\d{1,3}$|^[0-9a-fA-F:]+$/;
const USER_RE = /^[a-zA-Z0-9._-]{1,32}$/;

export type IpCount = { ip: string; count: number };
export type LoginHit = { ip: string; user: string };

export type SecuritySnapshot = {
    sshFailed: number;
    sshBans: number;
    mailFailed: number;
    mailBans: number;
    modsec: number;
    topSshIps: IpCount[];
    unexpectedLogins: LoginHit[];
    authLogFound: boolean;
    f2bCover: boolean;
};

export type ServerSecurityFinding = {
    serverId: string;
    name: string;
    hostname: string;
    findings: string[];
    sshFailed: number;
    sshBans: number;
    mailFailed: number;
    mailBans: number;
    modsec: number;
    topIps: IpCount[];
    unexpectedLogins: LoginHit[];
    collectError: string | null;
};

export type SecurityDailyPayload = {
    day: string;
    timezone: string;
    generatedAt: string;
    servers: ServerSecurityFinding[];
};

export function isReportDay(value: string): boolean {
    if (!DAY_RE.test(value)) return false;
    const [y, m, d] = value.split("-").map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/** Día civil anterior en Europe/Madrid. */
export function previousReportDay(now = new Date()): string {
    const parts = new Intl.DateTimeFormat("en-CA", {
        timeZone: REPORT_TZ,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
    }).formatToParts(now);
    const y = Number(parts.find((p) => p.type === "year")?.value);
    const m = Number(parts.find((p) => p.type === "month")?.value);
    const d = Number(parts.find((p) => p.type === "day")?.value);
    const utc = new Date(Date.UTC(y, m - 1, d));
    utc.setUTCDate(utc.getUTCDate() - 1);
    return utc.toISOString().slice(0, 10);
}

export function syslogDayToken(day: string): string {
    if (!isReportDay(day)) throw new Error("Día de informe inválido");
    const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    const month = months[Number(day.slice(5, 7)) - 1];
    const dom = Number(day.slice(8, 10));
    return `${month} ${dom < 10 ? " " : ""}${dom}`;
}

function clipInt(value: unknown, max = 1_000_000): number {
    const n = typeof value === "number" ? value : parseInt(String(value ?? ""), 10);
    if (!Number.isFinite(n) || n < 0) return 0;
    return Math.min(max, Math.floor(n));
}

function safeIp(value: string): string | null {
    const ip = value.trim();
    if (!IP_RE.test(ip) || ip.length > 45) return null;
    if (ip.includes(".")) {
        const ok = ip.split(".").every((o) => {
            const n = Number(o);
            return Number.isInteger(n) && n >= 0 && n <= 255;
        });
        if (!ok) return null;
    }
    return ip;
}

export function parseSecuritySnapshot(stdout: string): SecuritySnapshot | null {
    const lines = stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (!lines.includes("OCC_SEC_V1")) return null;
    const snap: SecuritySnapshot = {
        sshFailed: 0,
        sshBans: 0,
        mailFailed: 0,
        mailBans: 0,
        modsec: 0,
        topSshIps: [],
        unexpectedLogins: [],
        authLogFound: false,
        f2bCover: true,
    };
    for (const line of lines) {
        const [key, ...rest] = line.split(" ");
        if (key === "SSH_FAIL") snap.sshFailed = clipInt(rest[0]);
        else if (key === "SSH_BAN") snap.sshBans = clipInt(rest[0]);
        else if (key === "MAIL_FAIL") snap.mailFailed = clipInt(rest[0]);
        else if (key === "MAIL_BAN") snap.mailBans = clipInt(rest[0]);
        else if (key === "MODSEC") snap.modsec = clipInt(rest[0]);
        else if (key === "AUTH_LOG") snap.authLogFound = rest[0] === "1";
        else if (key === "F2B_COVER") snap.f2bCover = rest[0] === "1";
        else if (key === "TOP_SSH" && rest.length >= 2 && snap.topSshIps.length < 8) {
            const ip = safeIp(rest[0]);
            if (ip) snap.topSshIps.push({ ip, count: clipInt(rest[1]) });
        } else if (key === "LOGIN" && rest.length >= 2 && snap.unexpectedLogins.length < 20) {
            const ip = safeIp(rest[0]);
            const user = rest[1];
            if (ip && USER_RE.test(user)) snap.unexpectedLogins.push({ ip, user });
        }
    }
    return snap;
}

export function isPrivateOrLocalIp(ip: string): boolean {
    if (ip === "127.0.0.1" || ip === "::1" || ip.startsWith("127.")) return true;
    if (ip.startsWith("10.") || ip.startsWith("192.168.") || ip.startsWith("169.254.")) return true;
    const m = ip.match(/^172\.(\d+)\./);
    if (m) {
        const n = Number(m[1]);
        if (n >= 16 && n <= 31) return true;
    }
    return false;
}

export function findingsFromSnapshot(
    snap: SecuritySnapshot,
    trustedIps: Set<string>,
    flagUnexpectedLogins = true
): string[] {
    const findings: string[] = [];
    if (!snap.authLogFound) findings.push("No se pudo leer el registro de accesos SSH");
    if (!snap.f2bCover) findings.push("No está el registro de Fail2Ban de ese día");
    if (snap.sshBans > 0) findings.push(`${snap.sshBans} bloqueos Fail2Ban de SSH`);
    if (snap.mailBans > 0) findings.push(`${snap.mailBans} bloqueos Fail2Ban de correo`);
    if (snap.sshFailed >= 25) findings.push(`${snap.sshFailed} intentos SSH fallidos`);
    if (snap.f2bCover && snap.sshFailed >= 25 && snap.sshBans === 0) {
        findings.push("Fail2Ban no registró bloqueos SSH ese día");
    }
    const top = snap.topSshIps[0];
    if (top && top.count >= 8) findings.push(`Ráfaga SSH desde ${top.ip}: ${top.count} fallos`);
    if (snap.mailFailed >= 30) findings.push(`${snap.mailFailed} fallos de autenticación de correo`);
    if (snap.modsec >= 10) findings.push(`${snap.modsec} bloqueos ModSecurity`);
    const unexpected = flagUnexpectedLogins
        ? snap.unexpectedLogins.filter((hit) => !trustedIps.has(hit.ip) && !isPrivateOrLocalIp(hit.ip))
        : [];
    if (unexpected.length === 1) findings.push("1 acceso SSH aceptado desde IP no habitual");
    else if (unexpected.length > 1) findings.push(`${unexpected.length} accesos SSH aceptados desde IP no habitual`);
    return findings;
}

function collectScript(day: string): string {
    const token = syslogDayToken(day);
    const next = nextDay(day);
    return `set +e
DAY=${day}
NEXT=${next}
TOK="${token}"
TMP="/tmp/occ-sec-ssh.$$"
echo OCC_SEC_V1
scan_logs() {
  for f in "$@"; do
    [ -f "$f" ] || continue
    case "$f" in
      *.gz) gzip -dc "$f" 2>/dev/null ;;
      *) cat "$f" 2>/dev/null ;;
    esac
  done
}
AUTH_FILES=""
for f in /var/log/secure /var/log/secure-* /var/log/auth.log /var/log/auth.log.*; do
  [ -f "$f" ] && AUTH_FILES=1
done
if [ -n "$AUTH_FILES" ]; then
  echo AUTH_LOG 1
  scan_logs /var/log/secure /var/log/secure-* /var/log/auth.log /var/log/auth.log.* | grep -E "$TOK|$DAY" | grep -E "Failed password|Invalid user" > "$TMP"
else
  journalctl --since "$DAY 00:00:00" --until "$NEXT 00:00:00" --no-pager 2>/dev/null | grep -E "Failed password|Invalid user" > "$TMP"
  if [ -s "$TMP" ]; then echo AUTH_LOG 1; else echo AUTH_LOG 0; fi
fi
echo SSH_FAIL $(wc -l < "$TMP" | tr -d " ")
awk "{ for (i=1;i<=NF;i++) if (\\$i==\\"from\\") { print \\$(i+1); break } }" "$TMP" | sort | uniq -c | sort -nr | head -n 8 | awk "{ print \\"TOP_SSH\\", \\$2, \\$1 }"
rm -f "$TMP"
if [ -n "$AUTH_FILES" ]; then
  scan_logs /var/log/secure /var/log/secure-* /var/log/auth.log /var/log/auth.log.* | grep -E "$TOK|$DAY" | grep "Accepted " | awk "{ ip=\\"\\"; user=\\"\\"; for (i=1;i<=NF;i++) { if (\\$i==\\"from\\") ip=\\$(i+1); if (\\$i==\\"for\\") user=\\$(i+1) } if (ip!=\\"\\") print \\"LOGIN\\", ip, user }" | sort -u | head -n 40
else
  journalctl --since "$DAY 00:00:00" --until "$NEXT 00:00:00" --no-pager 2>/dev/null | grep "Accepted " | awk "{ ip=\\"\\"; user=\\"\\"; for (i=1;i<=NF;i++) { if (\\$i==\\"from\\") ip=\\$(i+1); if (\\$i==\\"for\\") user=\\$(i+1) } if (ip!=\\"\\") print \\"LOGIN\\", ip, user }" | sort -u | head -n 40
fi
F2B_TMP="/tmp/occ-sec-f2b.$$"
: > "$F2B_TMP"
if [ -f /var/log/fail2ban.log ] || ls /var/log/fail2ban.log* >/dev/null 2>&1; then
  scan_logs /var/log/fail2ban.log /var/log/fail2ban.log.* /var/log/fail2ban.log-* | grep -F "$DAY" >> "$F2B_TMP" || true
fi
if [ ! -s "$F2B_TMP" ]; then
  journalctl -u fail2ban --since "$DAY 00:00:00" --until "$NEXT 00:00:00" -o short-iso --no-pager 2>/dev/null | grep -F "$DAY" >> "$F2B_TMP" || true
fi
if [ -s "$F2B_TMP" ]; then
  echo F2B_COVER 1
else
  echo F2B_COVER 0
fi
echo SSH_BAN $(grep " Ban " "$F2B_TMP" | grep -E "\\[(ssh|sshd|ssh-iptables)\\]" | wc -l | tr -d " ")
echo MAIL_BAN $(grep " Ban " "$F2B_TMP" | grep -Ei "\\[[^]]*(dovecot|postfix|exim)[^]]*\\]" | wc -l | tr -d " ")
rm -f "$F2B_TMP"
MAIL=$(scan_logs /var/log/maillog /var/log/maillog-* /var/log/maillog.* /var/log/mail.log /var/log/mail.log.* | grep -E "$TOK|$DAY" | grep -ciE "authentication failed|auth failed")
echo MAIL_FAIL \${MAIL:-0}
MOD=0
for f in /var/log/modsec_audit.log; do
  if [ -r "$f" ]; then MOD=$(grep -c "$DAY" "$f" 2>/dev/null); fi
done
echo MODSEC \${MOD:-0}
`;
}

/** Comando de solo lectura. `day` ya validado por el llamador. */
export function securityCollectCommand(day: string): string {
    if (!isReportDay(day)) throw new Error("Día de informe inválido");
    const b64 = Buffer.from(collectScript(day), "utf8").toString("base64");
    return `echo ${b64} | base64 -d | sh`;
}

function nextDay(day: string): string {
    const [y, m, d] = day.split("-").map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    dt.setUTCDate(dt.getUTCDate() + 1);
    return dt.toISOString().slice(0, 10);
}
