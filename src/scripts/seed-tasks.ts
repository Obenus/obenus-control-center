import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

/** Only OCC-owned temp files — never wipe /tmp or systemd-private-* (PrivateTmp). */
const SAFE_TMP_CLEAN = [
    "echo '🧹 Limpiando solo temporales OCC (.nova-*, obenus-nova-stage-*)…'",
    "find /tmp /var/tmp -maxdepth 1 \\( -name '.nova-*' -o -name 'obenus-nova-stage-*' \\) \\( -type f -o -type l \\) -delete 2>/dev/null || true",
    "echo 'ℹ️ No se vacía /tmp ni /var/tmp (protege PrivateTmp de systemd)'",
];

async function addTasks() {
    const cleanupAlma = {
        name: "Mantenimiento VPS (AlmaLinux)",
        description:
            "Limpieza de dnf, caché, logs y temporales OCC. No borra /tmp ni systemd-private-*.",
        osTarget: "almalinux",
        notifyOnSuccess: true,
        commandTemplate: JSON.stringify([
            "echo '🔄 Iniciando...'",
            "df -h / | awk 'NR==2 {print \"Storage Start: \" $5}'",
            "dnf autoremove -y 2>&1",
            "dnf clean all 2>&1",
            "rm -rf /var/cache/dnf/* 2>/dev/null || true",
            "find /var/log -type f -name '*.gz' -delete",
            "find /var/log -type f -name '*.1' -delete",
            "truncate -s 0 /var/log/messages || true",
            "truncate -s 0 /var/log/secure || true",
            "truncate -s 0 /var/log/maillog || true",
            ...SAFE_TMP_CLEAN,
            "df -h / | awk 'NR==2 {print \"Storage End: \" $5}'",
            "echo '✅ Completado'",
        ]),
    };

    const cleanupUbuntu = {
        name: "Mantenimiento VPS (Ubuntu/Debian)",
        description:
            "Limpieza apt, journalctl, logs y temporales OCC. No borra /tmp ni systemd-private-*.",
        osTarget: "ubuntu",
        notifyOnSuccess: true,
        commandTemplate: JSON.stringify([
            "echo '🔄 Iniciando limpieza Debian/Ubuntu...'",
            "df -h / | awk 'NR==2 {print \"Storage Start: \" $5}'",
            "DEBIAN_FRONTEND=noninteractive apt-get autoremove -y",
            "DEBIAN_FRONTEND=noninteractive apt-get clean",
            "rm -rf /var/lib/apt/lists/*",
            "journalctl --vacuum-time=3d",
            "find /var/log -type f -name '*.gz' -delete",
            ...SAFE_TMP_CLEAN,
            "df -h / | awk 'NR==2 {print \"Storage End: \" $5}'",
            "echo '✅ Completado'",
        ]),
    };

    for (const t of [cleanupAlma, cleanupUbuntu]) {
        const exists = await prisma.remoteTask.findFirst({ where: { name: t.name } });
        if (!exists) {
            await prisma.remoteTask.create({ data: t });
            console.log(`Task ${t.name} added.`);
        } else {
            await prisma.remoteTask.update({
                where: { id: exists.id },
                data: {
                    description: t.description,
                    commandTemplate: t.commandTemplate,
                    notifyOnSuccess: t.notifyOnSuccess,
                },
            });
            console.log(`Task ${t.name} updated.`);
        }
    }

    // Notify on success for system update tasks if present
    for (const name of [
        "Actualización de Sistema (Ubuntu/Debian)",
        "Actualización de Sistema (AlmaLinux/RHEL)",
    ]) {
        const row = await prisma.remoteTask.findFirst({ where: { name } });
        if (row && !row.notifyOnSuccess) {
            await prisma.remoteTask.update({
                where: { id: row.id },
                data: { notifyOnSuccess: true },
            });
            console.log(`notifyOnSuccess enabled: ${name}`);
        }
    }

    console.log("Tasks seeded.");
}

addTasks().catch(console.error).finally(() => prisma.$disconnect());
