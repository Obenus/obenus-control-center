import crypto from "crypto";
import * as bcrypt from "bcryptjs";
import { prisma } from "./auth";

export const API_KEY_PREFIX = "occ_";

/** Scopes de solo lectura permitidos. */
export const READ_SCOPES = [
    "servers:read",
    "metrics:read",
    "audit:read",
    "export:read",
    "notifications:read",
    "inventory:read",
    "security:read",
] as const;

export type ReadScope = (typeof READ_SCOPES)[number];

export function isReadScope(s: string): s is ReadScope {
    return (READ_SCOPES as readonly string[]).includes(s);
}

export function parseScopes(raw: string | null | undefined): ReadScope[] {
    try {
        const arr = JSON.parse(raw || "[]");
        if (!Array.isArray(arr)) return [];
        return arr.filter((x): x is ReadScope => typeof x === "string" && isReadScope(x));
    } catch {
        return [];
    }
}

/** Genera secreto en claro (solo devolver una vez) + hash para DB. */
export async function mintApiKeySecret(): Promise<{ secret: string; prefix: string; hash: string }> {
    const random = crypto.randomBytes(24).toString("base64url");
    const secret = `${API_KEY_PREFIX}${random}`;
    const prefix = secret.slice(0, 12);
    const hash = await bcrypt.hash(secret, 12);
    return { secret, prefix, hash };
}

export async function findApiKeyBySecret(secret: string) {
    if (!secret.startsWith(API_KEY_PREFIX) || secret.length < 20 || secret.length > 120) {
        return null;
    }
    // Prefijo para acotar candidatos
    const prefix = secret.slice(0, 12);
    const candidates = await prisma.apiKey.findMany({
        where: {
            keyPrefix: prefix,
            revokedAt: null,
            OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
        },
        take: 20,
    });
    for (const row of candidates) {
        const ok = await bcrypt.compare(secret, row.keyHash);
        if (ok) return row;
    }
    return null;
}

export function hasAllScopes(granted: ReadScope[], required: ReadScope[]): boolean {
    return required.every((s) => granted.includes(s));
}
