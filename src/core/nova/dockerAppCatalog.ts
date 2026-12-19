/** Shared catalog for OCC-managed docker apps. */

export const DOCKER_APP_NAMES = [
    "n8n",
    "fleet",
    "rustdesk",
    "nextcloud",
    "glpi",
    "kuma",
] as const;

export type DockerAppName = (typeof DOCKER_APP_NAMES)[number];

export function isDockerAppName(v: string): v is DockerAppName {
    return (DOCKER_APP_NAMES as readonly string[]).includes(v);
}

export const DOCKER_APP_LABELS: Record<DockerAppName, string> = {
    n8n: "n8n",
    fleet: "Fleet",
    rustdesk: "RustDesk",
    nextcloud: "Nextcloud",
    glpi: "GLPI",
    kuma: "Uptime Kuma",
};
