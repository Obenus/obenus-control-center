import nodemailer from "nodemailer";
import { prisma } from "./auth";
import { getNovaConfig, redactSecrets } from "./novaConfig";
import { decrypt, encrypt } from "./encryption";
import { isAlertMuted } from "./alertMute";
import { createInAppNotifications } from "./inAppNotifications";

type SmtpConfig = {
    host: string;
    port: string;
    user: string;
    pass: string;
    from: string;
    recipients: string;
    filters: string[];
};

export type NotifyType = "SUCCESS" | "ERROR" | "CRITICAL" | "AUDIT" | "WARNING" | "INFO";

export type NotifyCard = {
    /** Título corto del email / Telegram */
    subject: string;
    /** Servidor afectado */
    serverName?: string;
    /** App (fleet, glpi, nextcloud…) */
    app?: string;
    /** Resultado visual */
    status: "ok" | "error" | "pending" | "info";
    /** Frase humana principal */
    summary: string;
    /** Pares etiqueta/valor legibles */
    details?: Array<{ label: string; value: string }>;
    /** Traza técnica (solo si hay error / diagnóstico) */
    technical?: string;
    type?: NotifyType;
    serverId?: string | null;
};

function maybeDecryptPass(pass: string): string {
    if (!pass) return "";
    try {
        return decrypt(pass);
    } catch {
        return pass;
    }
}

export function encryptSmtpPass(pass: string): string {
    if (!pass) return "";
    return encrypt(pass);
}

export async function getNotificationConfig() {
    const configs = await prisma.appConfig.findMany({
        where: { key: { in: ["SMTP_CONFIG"] } },
    });

    let smtp: SmtpConfig = {
        host: process.env.SMTP_HOST || "",
        port: process.env.SMTP_PORT || "587",
        user: process.env.SMTP_USER || "",
        pass: process.env.SMTP_PASS || "",
        from: process.env.SMTP_FROM || "",
        recipients: "",
        filters: ["ERROR", "CRITICAL"],
    };

    for (const c of configs) {
        if (c.key === "SMTP_CONFIG") smtp = { ...smtp, ...JSON.parse(c.value) };
    }

    smtp.pass = maybeDecryptPass(smtp.pass);

    const nova = await getNovaConfig();
    const telegram = {
        token: nova.botToken || process.env.TELEGRAM_BOT_TOKEN || "",
        chatId: nova.chatId || process.env.TELEGRAM_CHAT_ID || "",
        alertsEnabled: nova.alertsEnabled,
    };

    return { smtp, telegram };
}

function escapeHtml(s: string): string {
    return s
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
}

function statusMeta(status: NotifyCard["status"]) {
    switch (status) {
        case "ok":
            return { label: "Completado", color: "#34d399", border: "#059669", badgeBg: "rgba(52,211,153,.15)" };
        case "error":
            return { label: "Error", color: "#f87171", border: "#dc2626", badgeBg: "rgba(248,113,113,.15)" };
        case "pending":
            return { label: "En espera", color: "#fbbf24", border: "#d97706", badgeBg: "rgba(251,191,36,.15)" };
        default:
            return { label: "Información", color: "#38bdf8", border: "#0284c7", badgeBg: "rgba(56,189,248,.15)" };
    }
}

function buildPlainText(card: NotifyCard): string {
    const lines = [
        card.summary,
        "",
        card.serverName ? `Servidor: ${card.serverName}` : "",
        card.app ? `Aplicación: ${card.app}` : "",
        ...(card.details || []).map((d) => `${d.label}: ${d.value}`),
    ].filter(Boolean);
    if (card.technical?.trim()) {
        lines.push("", "— Detalle técnico —", card.technical.trim().slice(-2500));
    }
    return lines.join("\n");
}

function buildEmailHtml(card: NotifyCard): string {
    const meta = statusMeta(card.status);
    const rows = (card.details || [])
        .map(
            (d) => `<tr>
        <td style="padding:8px 12px;color:#94a3b8;font-size:12px;width:38%;border-bottom:1px solid #1e293b;">${escapeHtml(d.label)}</td>
        <td style="padding:8px 12px;color:#e2e8f0;font-size:13px;border-bottom:1px solid #1e293b;">${escapeHtml(d.value)}</td>
      </tr>`
        )
        .join("");

    const tech = card.technical?.trim()
        ? `<div style="margin-top:18px;">
            <p style="margin:0 0 8px;font-size:11px;letter-spacing:.12em;text-transform:uppercase;color:#64748b;font-weight:700;">Detalle técnico</p>
            <pre style="margin:0;padding:14px;background:#020617;border:1px solid #1e293b;border-radius:10px;color:#94a3b8;font-size:11px;line-height:1.45;white-space:pre-wrap;word-break:break-word;">${escapeHtml(
                card.technical.trim().slice(-3500)
            )}</pre>
          </div>`
        : "";

    return `<!DOCTYPE html><html><body style="margin:0;padding:0;background:#0b1220;">
  <div style="font-family:Inter,Segoe UI,Helvetica,Arial,sans-serif;max-width:560px;margin:0 auto;padding:28px 16px;">
    <div style="background:#0f172a;border:1px solid #1e293b;border-radius:16px;overflow:hidden;box-shadow:0 20px 40px rgba(0,0,0,.35);">
      <div style="padding:18px 22px;border-bottom:1px solid #1e293b;display:flex;align-items:center;justify-content:space-between;">
        <div>
          <p style="margin:0;font-size:11px;letter-spacing:.14em;text-transform:uppercase;color:#64748b;font-weight:700;">Obenus Hub</p>
          <h1 style="margin:6px 0 0;font-size:18px;color:#f8fafc;font-weight:600;">${escapeHtml(card.subject)}</h1>
        </div>
        <span style="display:inline-block;padding:6px 10px;border-radius:999px;background:${meta.badgeBg};color:${meta.color};font-size:11px;font-weight:700;border:1px solid ${meta.border}55;">${meta.label}</span>
      </div>
      <div style="padding:22px;">
        <p style="margin:0 0 16px;font-size:15px;line-height:1.55;color:#e2e8f0;">${escapeHtml(card.summary)}</p>
        ${(card.serverName || card.app || rows)
            ? `<table style="width:100%;border-collapse:collapse;background:#020617;border:1px solid #1e293b;border-radius:12px;overflow:hidden;">
            ${
                card.serverName
                    ? `<tr><td style="padding:8px 12px;color:#94a3b8;font-size:12px;width:38%;border-bottom:1px solid #1e293b;">Servidor</td><td style="padding:8px 12px;color:#e2e8f0;font-size:13px;border-bottom:1px solid #1e293b;">${escapeHtml(card.serverName)}</td></tr>`
                    : ""
            }
            ${
                card.app
                    ? `<tr><td style="padding:8px 12px;color:#94a3b8;font-size:12px;width:38%;border-bottom:1px solid #1e293b;">Aplicación</td><td style="padding:8px 12px;color:#e2e8f0;font-size:13px;border-bottom:1px solid #1e293b;">${escapeHtml(card.app)}</td></tr>`
                    : ""
            }
            ${rows}
          </table>`
            : ""}
        ${tech}
      </div>
      <div style="padding:14px 22px;border-top:1px solid #1e293b;background:#020617;">
        <p style="margin:0;font-size:11px;color:#475569;">Obenus Control Center · aviso automático</p>
      </div>
    </div>
  </div>
</body></html>`;
}

function buildTelegramHtml(card: NotifyCard): string {
    const icon = card.status === "ok" ? "✅" : card.status === "error" ? "❌" : card.status === "pending" ? "⏳" : "ℹ️";
    const lines = [
        `<b>${icon} ${escapeHtml(card.subject)}</b>`,
        escapeHtml(card.summary),
        "",
        card.serverName ? `🖥 <b>${escapeHtml(card.serverName)}</b>` : "",
        card.app ? `📦 ${escapeHtml(card.app)}` : "",
        ...(card.details || []).map((d) => `• <b>${escapeHtml(d.label)}:</b> ${escapeHtml(d.value)}`),
    ].filter(Boolean);
    if (card.technical?.trim()) {
        lines.push("", `<pre>${escapeHtml(card.technical.trim().slice(-1200))}</pre>`);
    }
    return lines.join("\n");
}

export async function sendEmail(subject: string, text: string, html?: string) {
    const { smtp } = await getNotificationConfig();
    if (!smtp.host || !smtp.user || !smtp.pass) return false;

    try {
        const transporter = nodemailer.createTransport({
            host: smtp.host,
            port: parseInt(smtp.port, 10),
            secure: smtp.port === "465",
            auth: { user: smtp.user, pass: smtp.pass },
        });

        const safe = escapeHtml(text);
        await transporter.sendMail({
            from: smtp.from || '"Obenus Control Center" <noreply@obenus.local>',
            to: smtp.recipients || process.env.ADMIN_EMAIL || smtp.user,
            subject: `[Obenus Hub] ${subject}`,
            text,
            html:
                html ||
                `<div style="font-family:sans-serif;padding:24px;background:#0f172a;color:#e2e8f0;border-radius:12px;">
               <h2 style="color:#38bdf8;margin-top:0;">Obenus Hub</h2>
               <div style="background:#020617;padding:14px;border-radius:8px;border-left:4px solid #0ea5e9;font-size:14px;line-height:1.5;">
                  ${safe.replace(/\n/g, "<br/>")}
               </div>
             </div>`,
        });
        return true;
    } catch (error) {
        console.error("Failed to send SMTP email:", error);
        return false;
    }
}

export async function sendTelegram(message: string) {
    const { telegram } = await getNotificationConfig();
    if (!telegram.token || !telegram.chatId) return false;
    if (telegram.alertsEnabled === false) return false;

    try {
        const url = `https://api.telegram.org/bot${telegram.token}/sendMessage`;
        const response = await fetch(url, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                chat_id: telegram.chatId,
                text: message.startsWith("<b>") ? message : `<b>[Obenus Hub]</b>\n${message}`,
                parse_mode: "HTML",
            }),
        });
        return response.ok;
    } catch {
        console.error("Failed to send Telegram message");
        return false;
    }
}

function mapType(type: NotifyType, status?: NotifyCard["status"]): NotifyType {
    if (type) return type;
    if (status === "ok") return "SUCCESS";
    if (status === "error") return "ERROR";
    if (status === "pending") return "WARNING";
    return "INFO";
}

export async function notifyEvent(
    subject: string,
    message: string,
    type: NotifyType = "SUCCESS",
    opts?: { serverId?: string | null }
) {
    if (await isAlertMuted(opts?.serverId)) {
        return;
    }

    const { smtp } = await getNotificationConfig();
    const safeMessage = redactSecrets(message);

    let shouldSendEmail = true;
    if (smtp.filters) {
        if (type === "SUCCESS" && !smtp.filters.includes("SUCCESS")) shouldSendEmail = false;
        if ((type === "ERROR" || type === "CRITICAL") && !smtp.filters.includes("ERROR")) shouldSendEmail = false;
        if (type === "AUDIT" && !smtp.filters.includes("AUDIT")) shouldSendEmail = false;
        // WARNING/INFO: enviar salvo filtro explícito si existiera
    }

    const promises = [];
    if (shouldSendEmail) {
        // Intentar card mínima a partir del texto plano legado
        const card: NotifyCard = {
            subject,
            summary: safeMessage.split("\n").find((l) => l.trim() && !l.includes("File \"") && !l.startsWith("  ")) || subject,
            status: type === "SUCCESS" ? "ok" : type === "ERROR" || type === "CRITICAL" ? "error" : type === "WARNING" ? "pending" : "info",
            technical:
                /UnicodeDecodeError|Traceback|Error:|Exception|TARGET is not|Falló|failed/i.test(safeMessage)
                    ? safeMessage
                    : undefined,
            details: undefined,
            type,
            serverId: opts?.serverId,
        };
        // Extraer servidor de líneas "💻 Name"
        const hostLine = safeMessage.split("\n").find((l) => l.includes("💻"));
        if (hostLine) card.serverName = hostLine.replace(/💻/g, "").trim();
        const delayLine = safeMessage.split("\n").find((l) => /retardo/i.test(l));
        if (delayLine) {
            card.details = [{ label: "Retardo", value: delayLine.replace(/Retardo app:\s*/i, "").trim() }];
        }
        promises.push(sendEmail(subject, buildPlainText(card), buildEmailHtml(card)));
        promises.push(sendTelegram(buildTelegramHtml(card)));
    } else {
        promises.push(sendTelegram(`<b>${escapeHtml(subject)}</b>\n<pre>${escapeHtml(safeMessage)}</pre>`));
    }

    if (type === "ERROR" || type === "CRITICAL") {
        promises.push(
            createInAppNotifications({
                type: type === "CRITICAL" ? "NOVA_ALERT" : "TASK_ERROR",
                title: subject.slice(0, 200),
                body: safeMessage.slice(0, 4000),
                href: opts?.serverId ? `/servers/${opts.serverId}` : "/notifications",
                serverId: opts?.serverId,
            })
        );
    }

    await Promise.allSettled(promises);
}

/** Aviso tipado para updates/mantenimiento (emails más legibles). */
export async function notifyCard(card: NotifyCard) {
    const type = mapType(card.type || "INFO", card.status);
    if (await isAlertMuted(card.serverId)) return;

    const { smtp } = await getNotificationConfig();
    const technical = card.technical ? redactSecrets(card.technical) : undefined;
    const safeCard: NotifyCard = { ...card, technical, type };

    let shouldSendEmail = true;
    if (smtp.filters) {
        if (type === "SUCCESS" && !smtp.filters.includes("SUCCESS")) shouldSendEmail = false;
        if ((type === "ERROR" || type === "CRITICAL") && !smtp.filters.includes("ERROR")) shouldSendEmail = false;
        if (type === "AUDIT" && !smtp.filters.includes("AUDIT")) shouldSendEmail = false;
    }

    const plain = buildPlainText(safeCard);
    const promises = [];
    if (shouldSendEmail) promises.push(sendEmail(safeCard.subject, plain, buildEmailHtml(safeCard)));
    promises.push(sendTelegram(buildTelegramHtml(safeCard)));

    if (type === "ERROR" || type === "CRITICAL") {
        promises.push(
            createInAppNotifications({
                type: type === "CRITICAL" ? "NOVA_ALERT" : "TASK_ERROR",
                title: safeCard.subject.slice(0, 200),
                body: plain.slice(0, 4000),
                href: safeCard.serverId ? `/servers/${safeCard.serverId}` : "/notifications",
                serverId: safeCard.serverId,
            })
        );
    }

    await Promise.allSettled(promises);
}
