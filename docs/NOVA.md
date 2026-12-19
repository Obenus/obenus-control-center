# Módulo NOVA — Obenus Control Center

Gestión centralizada del agente de monitorización **Obenus NOVA** (`obenus-nova.py`).

## Qué hace

- Inventario de estado NOVA por servidor (versión, SHA-256, alertas, módulos).
- Instalación / actualización / reinstalación / migración vía SSH desde el worker.
- Configuración Telegram cifrada (AES-256-GCM) y distribución segura por SFTP.
- Actualización masiva con bloqueo anti-concurrencia por servidor.
- El agente sigue enviando alertas a Telegram de forma autónoma (no depende del Control Center).

## Uso

1. **Configuración → NOVA**: token Telegram, Chat ID, umbrales e informe diario. Usar «Probar Telegram».
2. **Menú NOVA**: tabla de servidores, filtros, instalación/actualización individual o masiva.
3. **Subir nueva versión**: botón «Subir nueva versión» con un `obenus-nova.py` (valida `VERSION` y modos `--install`/`--run`). Queda como oficial; luego «Comprobar todos» + «Actualización masiva».
4. **Ficha del servidor → panel NOVA**: diagnóstico, módulos, historial de operaciones.
5. Al crear un servidor, marcar «Instalar NOVA automáticamente» (solo ADMIN).

## Arquitectura

| Pieza | Ubicación |
|-------|-----------|
| Agente oficial | `/obenus-nova.py` (montado en app/worker) |
| Servicio SSH | `src/core/nova/novaService.ts` |
| Cola BullMQ | jobs `nova-*` en `server-tasks` |
| API | `/api/nova/*` |
| UI | `/nova`, settings `#nova`, panel en `/servers/[id]` |
| Persistencia | modelos `NovaAgent`, `NovaOperation` |

## Seguridad

- Acciones de escritura: solo rol **ADMIN**.
- Secretos cifrados; nunca en logs/API; subida SFTP mode `600`.
- Comandos remotos sin concatenar input de UI en shell.
- Locks Redis + `operationLockUntil` para evitar dobles operaciones.

## Corrección multi-servidor

Las rutinas programadas (BullMQ repeatable) usan `jobId` único `sched_{serverId}_{task}` para que el mismo cron en varios nodos no se sobrescriba.

## Web Health (1.5.10)

Módulo de solo lectura dentro del mismo agente: descubre dominios Plesk, sonda HTTP desde el servidor, lee logs de forma incremental y notifica incidencias humanizadas. Sigue **desactivado por defecto** (`web_health_enabled`: false). La 1.5.10 cierra los dos defectos de persistencia de la auditoría de 1.5.9 y está en piloto solo en ProBetaX. OCC muestra el estado de Web Health, los dominios observados, la disponibilidad y las opciones del módulo, y retiene la actualización del resto de servidores durante 24 horas. Detalle: `docs/NOVA-1.5.10.md`. El resto de servidores permanece en 1.4.1.

## Mejoras (backlog)

Estado: ✅ agente **1.1.2** (CPU busy≠iowait, PHP-FPM vía FastCGI real, sin inventar ocupación). Ver `docs/NOVA-1.1.2.md`.

### Ruido y operabilidad

1. ✅ **Mute / snooze por alerta** — ficha servidor / API `POST /api/nova/servers/[id]/mute` (1h / 1d / 7d).
2. ✅ **Vista de alertas activas en OCC** — detalle en tabla NOVA y panel del servidor.
3. ✅ **Umbrales y exclusiones por servidor en la UI** — panel NOVA (procesos, load/CPU, %).
4. ✅ **Digest de flapping** — umbral `flap_threshold` (default 6/h).
5. ✅ **Healthcheck «NOVA vivo»** — estado `stale` si `last_run` > 15 min; aviso en refresh global.

### Señales más inteligentes

6. ✅ **Carga relativa a CPUs** — `load_per_cpu_threshold` (default 1.5×).
7. ✅ **Ignorar contenedores one-shot / init** — patrones + `RestartPolicy: no`.
8. ✅ **Informe diario «solo problemas»** — `report_only_problems` / `report_skip_if_ok`.
9. ✅ **Zona horaria del informe** — `report_timezone` (default `Europe/Madrid`).
10. ✅ **Ventana de mantenimiento** — `maintenance.enabled` (+ ventanas en JSON).

### Cobertura de checks

11. ✅ **Disco por montaje + inodos**.
12. ✅ **Unidades systemd failed** (con ignore de cloud-init / snap.activate).
13. ✅ **Auto-actualización de agente** — cron diario `nova-auto-update` 04:20.

### Extra

14. ✅ **Canales además de Telegram** — email OCC + webhook HTTPS opcionales en refresh global.
15. ✅ **Historial / sparkline** en panel del servidor.
16. ✅ **Ack de alerta** — `POST /api/nova/servers/[id]/ack` (suprime Telegram).
17. ✅ **Comprobación de salida a Internet**.
18. ✅ **Diff de config remota vs esperada OCC**.
