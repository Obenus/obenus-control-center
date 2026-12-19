# NOVA 1.4.0 — monitorización preventiva P0

Artefacto: `obenus-nova-1.4.0.py`. Base: 1.3.0 (gestor updates conservado).  
**No instalar ni desplegar** hasta autorización explícita.

## Contexto

Derivado de la incidencia del 25/11/2026 en `server.directos360.com` (PrivateTmp eliminado con servicios aún activos).

## Incluido (P0)

1. **PrivateTmp** — descubrimiento de servicios activos con PrivateTmp; sonda solo lectura de `/proc/PID/root/{tmp,var/tmp}`; alerta crítica si falta o `nlink=0`; anti falso positivo si cambia el MainPID.
2. **`/tmp` y `/var/tmp`** — existencia, tipo, propietario, modo 1777/sticky, espacio/inodos, montaje RO; excepciones vía `tmp_dirs_expected` / `tmp_dirs_ignore`.
3. **Systemd failed enriquecido** — descripción, result, exit, restarts, timestamp; patrones críticos configurables.
4. **Errores de temporales en logs** — journald + ficheros habituales; patrones específicos; cursor incremental; correlación con PrivateTmp.
5. **Informe** — sección **SEGURIDAD Y SALUD DEL SISTEMA** (placeholders ⚪ para Auditd/Logrotate/Journald/Cloud-init).
   Longitud acotada para Telegram (`fit_telegram_message`, tope de incidencias, textos recortados).
6. **Instalador** — symlink idempotente `/usr/local/bin/nova` → agente; `diagnose` ampliado.

## Claves `nova.json` nuevas (setdefault)

`private_tmp_enabled`, `private_tmp_max_units`, `private_tmp_ignore_*`,  
`tmp_dirs_check_enabled`, `tmp_dirs_expected`, `tmp_dirs_ignore`,  
`temp_log_scan_enabled`, `temp_log_units`, `systemd_failed_critical_patterns`.

## Backlog 1.4.1+

Auditd + reglas `obenus_tmp_delete`, logrotate, journald/retención audit, backups Plesk enriquecidos, cloud-init, auditoría de scripts de mantenimiento.

## Pruebas

```bash
python3 -m unittest tests.test_nova_140 -v
```

## Rollback

Restaurar el `.bak-*` previo del agente o reponer la versión oficial anterior (1.3.0 / 1.1.4).
