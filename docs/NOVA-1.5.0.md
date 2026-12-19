# NOVA 1.5.0 — Web Health Monitor

Artefacto: `obenus-nova-1.5.0.py`. Base: 1.4.1.  
**No desplegar a producción** hasta autorización; validar primero en un servidor piloto.

## Qué se añade (sin quitar nada)

Siguen activos: CPU/RAM/disco, Docker, PHP-FPM, SSL, backups Plesk/S3, HTTP checks manuales, `checks.d`, PrivateTmp, systemd, logs de temporales, mute/ack, informe diario, `--repair-private-tmp`.

Nuevo módulo **solo lectura**:

1. Descubre dominios Plesk (`plesk db` de solo lectura; si falla, `plesk bin domain --list`).
2. Omite suspendidos, sin hosting web o `web_health_exclude_domains`.
3. Sondas HTTP/HTTPS **desde el propio servidor** (no equivalen a disponibilidad desde Internet).
4. Lectura incremental de logs (ino + posición). La primera pasada fija línea base y **no alerta histórico**.
5. Motor determinista de reglas en español, correlación (p. ej. ModSecurity `Response body too large` + `AH01075`) e incidencias con ciclo de vida.
6. Telegram humanizado y sección **SALUD WEB** en el informe.
7. Auditoría WordPress **opcional y apagada por defecto** (`web_health_wordpress_enabled`). Nunca ejecuta WP-CLI como root.
8. IA **apagada** (`web_health_ai_enabled`). El motor no depende de servicios externos.

Desactivar solo este módulo: `"web_health_enabled": false`.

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

`--run` sigue siendo el ciclo de cron (incluye Web Health si está activo). El cron **nunca** repara ni modifica webs.

## Configuración (`nova.json`, setdefault en `--install`)

Ver `docs/nova.example.json`. Claves `web_health_*`.

Valores iniciales: HTTP cada 300 s, logs cada 60 s, descubrimiento cada 3600 s, confirmar caída/recuperación HTTP tras 2 ciclos, agrupar 300 s, presupuesto ~22 s por ciclo.

## Pruebas

```bash
python3 -m unittest tests.test_nova_150 tests.test_nova_141 -v
```

## Actualización / piloto / rollback

1. En OCC: el agente oficial pasa a 1.5.0 (fichero único, &lt; 512 KiB).
2. Piloto: un servidor Plesk, `nova --web-health-dry-run`, medir duración (`web_health_ms` en el informe).
3. Si molesta: `"web_health_enabled": false` o restaurar `obenus-nova.py.bak-*` / 1.4.1.

## Limitaciones honestas

- La sonda HTTP es local al servidor.
- Sin Plesk el descubrimiento queda vacío; el resto de Nova no cambia.
- Checksums de plugins comerciales ausentes no se interpretan como infección.
- 30 días de tendencia dependen de que el estado se conserve; no se inventan métricas.
