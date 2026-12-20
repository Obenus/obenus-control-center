import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
    findingsFromSnapshot,
    isReportDay,
    parseSecuritySnapshot,
    previousReportDay,
    securityCollectCommand,
    syslogDayToken,
} from "./dailyReportFormat";

describe("security daily report", () => {
    it("acepta solo fechas reales", () => {
        assert.equal(isReportDay("2026-12-18"), true);
        assert.equal(isReportDay("2026-02-31"), false);
        assert.equal(isReportDay("18-12-2026"), false);
        assert.equal(isReportDay("2026-12-18; rm -rf /"), false);
    });

    it("calcula el día anterior en Madrid", () => {
        const day = previousReportDay(new Date("2026-12-19T08:00:00+01:00"));
        assert.equal(day, "2026-12-18");
    });

    it("no marca hallazgo si el día está tranquilo", () => {
        const snap = parseSecuritySnapshot(
            ["OCC_SEC_V1", "AUTH_LOG 1", "SSH_FAIL 3", "SSH_BAN 0", "MAIL_FAIL 2", "MAIL_BAN 0", "MODSEC 1"].join("\n")
        );
        assert.ok(snap);
        assert.deepEqual(findingsFromSnapshot(snap!, new Set(["203.0.113.10"])), []);
    });

    it("incluye solo fallos relevantes", () => {
        const snap = parseSecuritySnapshot(
            [
                "OCC_SEC_V1",
                "AUTH_LOG 1",
                "SSH_FAIL 40",
                "TOP_SSH 198.51.100.9 12",
                "SSH_BAN 4",
                "MAIL_FAIL 1",
                "MAIL_BAN 0",
                "MODSEC 0",
                "LOGIN 203.0.113.10 root",
                "LOGIN 198.51.100.20 root",
            ].join("\n")
        );
        assert.ok(snap);
        const findings = findingsFromSnapshot(snap!, new Set(["203.0.113.10"]));
        assert.ok(findings.some((f) => f.includes("bloqueos Fail2Ban de SSH")));
        assert.ok(findings.some((f) => f.includes("intentos SSH fallidos")));
        assert.ok(findings.some((f) => f.includes("IP no habitual")));
        assert.equal(findings.some((f) => /todo bien|sin incidencias/i.test(f)), false);
    });

    it("no toma como defensa caída un día sin registro de Fail2Ban", () => {
        const snap = parseSecuritySnapshot(
            ["OCC_SEC_V1", "AUTH_LOG 1", "SSH_FAIL 80", "SSH_BAN 0", "MAIL_FAIL 0", "MAIL_BAN 0", "MODSEC 0", "F2B_COVER 0"].join("\n")
        );
        assert.ok(snap);
        const findings = findingsFromSnapshot(snap!, new Set());
        assert.ok(findings.some((f) => f.includes("No está el registro de Fail2Ban")));
        assert.equal(findings.some((f) => f.includes("no registró bloqueos")), false);
    });

    it("el comando remoto solo lleva una fecha validada", () => {
        assert.equal(syslogDayToken("2026-12-08"), "Dec  8");
        const cmd = securityCollectCommand("2026-12-18");
        assert.match(cmd, /^echo [A-Za-z0-9+/=]+ \| base64 -d \| sh$/);
        assert.throws(() => securityCollectCommand("2026-12-18;id"));
    });
});
