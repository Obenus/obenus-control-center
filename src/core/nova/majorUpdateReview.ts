/**
 * Aviso de revisión cuando una actualización de contenedor cambia de versión mayor.
 * El mensaje de éxito debe decir qué puede dejar de funcionar respecto a la versión anterior.
 */

function majorOf(version?: string | null): number | null {
    const match = String(version || "")
        .trim()
        .replace(/^v/, "")
        .match(/^(\d+)\./);
    if (!match) return null;
    const major = Number(match[1]);
    return Number.isFinite(major) ? major : null;
}

export function majorUpdateReview(app: string, fromVer?: string | null, toVer?: string | null): string | null {
    const from = majorOf(fromVer);
    const to = majorOf(toVer);
    if (from == null || to == null || to <= from) return null;

    if (app === "n8n" && from < 3 && to >= 3) {
        return "Salto de n8n 2 a 3. Revisa los flujos publicados: algunos nodos antiguos ya no existen y el flujo puede no activarse. Si usas Slack Trigger, la credencial necesita el secreto de firma. No se puede volver a 2.x sin restaurar el backup. Comprueba las últimas ejecuciones.";
    }
    if (app === "glpi" && from < 12 && to >= 12) {
        return "Salto de GLPI 11 a 12. Los plugins de la versión 11 quedan suspendidos hasta instalar versiones compatibles. Revisa la base de conocimiento, los webhooks y las llamadas a redes internas.";
    }
    if (app === "nextcloud") {
        return `Salto de Nextcloud ${from} a ${to}. Nextcloud solo admite subir de una major cada vez. Revisa aplicaciones, y que el actualizador haya terminado la migración.`;
    }
    return `Salto de versión mayor (${from} → ${to}). Revisa que la aplicación y sus integraciones sigan funcionando: un cambio de major puede dejar de ser compatible con la versión anterior.`;
}
