import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

/** Only OCC-owned temp files — never wipe /tmp or systemd-private-* (PrivateTmp). */
const SAFE_TMP_CLEAN = [
    "echo '🧹 Limpiando solo temporales OCC (.nova-*, obenus-nova-stage-*)…'",
    "find /tmp /var/tmp -maxdepth 1 \\( -name '.nova-*' -o -name 'obenus-nova-stage-*' \\) \\( -type f -o -type l \\) -delete 2>/dev/null || true",
    "echo 'ℹ️ No se vacía /tmp ni /var/tmp (protege PrivateTmp de systemd)'",
];

/**
 * Removes unused Docker images and unused build cache.
 * Keeps images referenced by any container, including stopped ones.
 * Does not remove containers or volumes.
 * Servers without Docker skip this step. A present but unreachable Docker daemon fails the task.
 */
const DOCKER_IMAGE_CLEAN = [
    "echo '🐳 Limpiando imágenes Docker sin uso y caché de construcción…'",
    "docker_prune_rc=0",
    "if command -v docker >/dev/null 2>&1; then if docker info >/dev/null 2>&1; then docker image prune -af || docker_prune_rc=$?; builder_prune_rc=0; docker builder prune -af || builder_prune_rc=$?; if [ \"$builder_prune_rc\" -ne 0 ]; then docker_prune_rc=$builder_prune_rc; fi; else echo 'Docker está instalado, pero el servicio no responde'; docker_prune_rc=1; fi; else echo 'Docker no está instalado; se omite la limpieza de Docker'; fi",
];

const DOCKER_IMAGE_CLEAN_RESULT =
    "if [ \"${docker_prune_rc:-0}\" -ne 0 ]; then echo 'La limpieza de Docker falló'; exit \"$docker_prune_rc\"; fi";

async function addTasks() {
    const cleanupAlma = {
        name: "Mantenimiento VPS (AlmaLinux)",
        description:
            "Realiza limpieza de dnf, caché, rotación de logs de sistema y temporales OCC (sin vaciar /tmp). También elimina imágenes Docker sin uso y la caché de construcción, y conserva volúmenes.",
        osTarget: "almalinux",
        notifyOnSuccess: true,
        commandTemplate: JSON.stringify([
            "echo '🔄 Iniciando...'",
            "df -h / | awk 'NR==2 {print \"Alm. Inicial: \" $5}'",
            "LC_ALL=es_ES.UTF-8 dnf autoremove -y 2>&1",
            "LC_ALL=es_ES.UTF-8 dnf clean all 2>&1",
            "rm -rf /var/cache/dnf/* 2>/dev/null || true",
            "find /var/log -type f -name '*.gz' -delete",
            "find /var/log -type f -name '*.1' -delete",
            "truncate -s 0 /var/log/messages || true",
            "truncate -s 0 /var/log/secure || true",
            "truncate -s 0 /var/log/maillog || true",
            ...SAFE_TMP_CLEAN,
            ...DOCKER_IMAGE_CLEAN,
            "df -h / | awk 'NR==2 {print \"Alm. Final: \" $5}'",
            DOCKER_IMAGE_CLEAN_RESULT,
            "echo '✅ Completado'",
        ]),
    };

    const cleanupUbuntu = {
        name: "Mantenimiento VPS (Ubuntu/Debian)",
        description:
            "Limpieza profunda apt, journalctl, logs zip y cache. También elimina imágenes Docker sin uso y la caché de construcción, y conserva volúmenes.",
        osTarget: "ubuntu",
        notifyOnSuccess: true,
        commandTemplate: JSON.stringify([
            "echo '🔄 Iniciando limpieza Debian/Ubuntu...'",
            "df -h / | awk 'NR==2 {print \"Alm. Inicial: \" $5}'",
            "DEBIAN_FRONTEND=noninteractive apt-get autoremove -y",
            "DEBIAN_FRONTEND=noninteractive apt-get clean",
            "rm -rf /var/lib/apt/lists/*",
            "LC_ALL=es_ES.UTF-8 journalctl --vacuum-time=3d",
            "find /var/log -type f -name '*.gz' -delete",
            ...SAFE_TMP_CLEAN,
            ...DOCKER_IMAGE_CLEAN,
            "df -h / | awk 'NR==2 {print \"Alm. Final: \" $5}'",
            DOCKER_IMAGE_CLEAN_RESULT,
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
