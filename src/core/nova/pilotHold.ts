import { prisma } from "../../lib/auth";

export const NOVA_PILOT_HOLD_KEY = "NOVA_PILOT_HOLD";

export type NovaPilotHold = {
    active: boolean;
    pilotServerName: string;
    version: string;
    startedAt: string;
    holdUntil: string;
    reason: string;
};

const WRITE_OPS = new Set(["install", "update", "reinstall", "migrate"]);

export async function getNovaPilotHold(): Promise<NovaPilotHold | null> {
    const row = await prisma.appConfig.findUnique({ where: { key: NOVA_PILOT_HOLD_KEY } });
    if (!row?.value) return null;
    try {
        const parsed = JSON.parse(row.value) as NovaPilotHold;
        if (!parsed?.active || !parsed.pilotServerName) return null;
        return parsed;
    } catch {
        return null;
    }
}

export function pilotBlocksServer(hold: NovaPilotHold | null, serverName: string, opType: string): string | null {
    if (!hold?.active) return null;
    if (!WRITE_OPS.has(opType)) return null;
    if (serverName === hold.pilotServerName) return null;
    return `Piloto ${hold.version} en ${hold.pilotServerName}: el resto de servidores espera la observación de 24 horas.`;
}

export async function pilotBlockReason(serverName: string, opType: string): Promise<string | null> {
    const hold = await getNovaPilotHold();
    return pilotBlocksServer(hold, serverName, opType);
}
