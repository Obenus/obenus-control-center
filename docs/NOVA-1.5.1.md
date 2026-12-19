# NOVA 1.5.1 — Web Health corregido

Artefacto: `obenus-nova-1.5.1.py`. Base: 1.5.0, con las correcciones de la auditoría del 19/12/2026.

**No desplegar** hasta un piloto autorizado. Producción sigue en 1.4.1 salvo el piloto previo de 1.5.0 en ProBetaX, que esta entrega no modifica.

## Qué se conserva

Siguen activos CPU/RAM/disco, Docker, PHP-FPM, SSL, backups Plesk/S3, HTTP checks manuales, `checks.d`, PrivateTmp, systemd, logs de temporales, mute/ack, informe diario y `--repair-private-tmp`. El cron `--run` no repara webs ni toca Apache, nginx, PHP o WordPress.

## Cambios relevantes

- `web_health_enabled` queda en `false` por defecto. Un valor ya guardado en `nova.json` no se pisa (`setdefault`).
- Una incidencia web no se da por recuperada porque falte en un ciclo, porque el módulo esté apagado o porque falle. HTTP solo se cierra tras sondas nuevas correctas. Un error de log no se cierra porque la portada responda 200.
- Los access logs se interpretan por código HTTP. La URL, el referrer y el user-agent no disparan reglas de error.
- La lectura de logs rechaza symlinks, FIFO y rutas fuera de directorios de log controlados. No hay fallback a `open()`. Las líneas partidas y el backlog se conservan.
- El presupuesto del ciclo es monotónico. Las sondas que no caben se dejan para el siguiente lote round-robin.
- El descubrimiento no tiene tope silencioso. Si Plesk falla, se conserva el inventario anterior. El fallback `domain --list` no asume que el hosting esté activo.
- Los identificadores web usan hash del dominio completo. `safe_check_name` no cambia, para no romper alertas antiguas.
- Telegram recorta por unidades UTF-16 y cierra etiquetas HTML. Los recordatorios usan `web_health_remind_seconds`.
- `--web-health` toma el lock de ciclo. `--web-health-dry-run` consulta y no persiste. `--web-health-test` ejecuta el autotest offline.

## CLI

```bash
nova --web-health
nova --web-health-status
nova --web-health-domain ejemplo.com
nova --web-health-incidents
nova --web-health-history
nova --web-health-discover
nova --web-health-wordpress
nova --web-health-test
nova --web-health-report
nova --web-health-rules
nova --web-health-dry-run
```

## Configuración

Ver `docs/nova.example.json`. Claves nuevas o relevantes: `web_health_enabled`, `web_health_max_domains` (0 = sin tope), `web_health_max_seconds`, `web_health_http_batch`, `web_health_auth_ok_domains`, `web_health_ssrf_allow`, `web_health_http_fallback`, `web_health_php_warn_threshold`, `web_health_http_500_threshold`, `web_health_remind_seconds`.

Las sondas HTTP salen de este servidor. No demuestran disponibilidad desde Internet. 401/403 se tratan como protegido, no como OK, salvo dominio listado en `web_health_auth_ok_domains`.

## Pruebas

```bash
python3 tests/Pruebas_auditoria_Nova.py
python3 -m unittest tests.test_nova_151 tests.test_nova_150 tests.test_nova_141 -v
```

`tests/test_nova_150.py` sigue apuntando al artefacto histórico `obenus-nova-1.5.0.py`.

## Piloto y rollback

1. No publicar en OCC hasta autorización.
2. Piloto: un servidor Plesk, módulo apagado, luego `web_health_enabled: true`, `nova --web-health-dry-run` y medición de `web_health_ms`.
3. Rollback: restaurar `obenus-nova-1.4.1.py` o `obenus-nova.py.bak-*`. No usar 1.5.0.

## Limitaciones

- Sin intérprete Python 3.6 en este entorno: solo se comprobó la sintaxis 3.6 y la ejecución en 3.11 y 3.12.
- No se ha ejecutado contra Plesk real, cron real, Telegram real ni el consumidor OCC en vivo.
- connect/TLS no se miden en un socket separado; `ttfb_ms` incluye el handshake y queda marcado así.
- Journald, Docker y la atribución de pool PHP-FPM no están cubiertos de punta a punta.
- La auditoría WordPress no lista actualizaciones pendientes ni checksums de cada plugin.
