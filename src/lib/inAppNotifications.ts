import { prisma } from "./auth";

export type InAppNotificationType = "TASK_ERROR" | "NOVA_ALERT" | "SYSTEM";

/**
 * Crea notificaciones in-app para el dueño del servidor y admins activos (dedupe).
 */
export async function createInAppNotifications(opts: {
    type: InAppNotificationType;
    title: string;
    body?: string;
    href?: string;
    serverId?: string | null;
    /** Si se indica, solo este usuario (p.ej. auditoría personal). */
    onlyUserId?: string;
}) {
    try {
        const title = String(opts.title || "").slice(0, 200);
        if (!title) return;

        const userIds = new Set<string>();
        if (opts.onlyUserId) {
            userIds.add(opts.onlyUserId);
        } else {
            if (opts.serverId) {
                const server = await prisma.server.findUnique({
                    where: { id: opts.serverId },
                    select: { userId: true },
                });
                if (server?.userId) userIds.add(server.userId);
            }
            const admins = await prisma.user.findMany({
                where: { role: "ADMIN", isActive: true },
                select: { id: true },
            });
            for (const a of admins) userIds.add(a.id);
        }

        if (userIds.size === 0) return;

        await prisma.notification.createMany({
            data: [...userIds].map((userId) => ({
                userId,
                type: opts.type,
                title,
                body: opts.body ? String(opts.body).slice(0, 4000) : null,
                href: opts.href ? String(opts.href).slice(0, 500) : null,
                serverId: opts.serverId || null,
            })),
        });
    } catch (e) {
        console.error("createInAppNotifications failed:", e);
    }
}
