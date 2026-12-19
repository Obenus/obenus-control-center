# Informe NOVA 1.5.2

Fecha: 19/12/2026. No desplegado.

Artefacto `obenus-nova-1.5.2.py`, SHA-256 `da82548e8a58424540431cc88b3346cd6443ff62790cc95cd5dded6eb167a0b4`, 322384 bytes.

## Resultado de pruebas

Salida completa: `docs/NOVA-1.5.2-RESULTADOS.txt`.

| Suite | Resultado |
|---|---|
| Regresión reconstruida, 24 pruebas | 24/24 OK |
| Adicionales reconstruidas, 20 pruebas | 20/20 OK |
| Extra pedidas por la auditoría, 10 pruebas | 10/10 OK |
| Repo `test_nova_151`, `test_nova_150`, `test_nova_141` | 42/42 OK |

Medidas locales de esta ejecución:

- Presupuesto HTTP de la regresión: 0,031 s con límite 0,05 s.
- Descubrimiento lento de 0,4 s con presupuesto 0,25 s: 0,251 s.
- Recuperación: 1 aviso RECUPERADO, 0 alertas abiertas, 1 entrada en histórico. El ciclo también entregó la alerta inicial, 2 notificaciones en total.
- Carga de 120 dominios con sondas de 0,03 s y presupuesto 0,2 s: 0,184 s y 12 endpoints cubiertos en ese ciclo.
- Latencia del ciclo con sondas simuladas: p50 0,0038 s, p95 0,0040 s, p99 0,0041 s.

Los ficheros originales `Pruebas_regresion_Nova_1.5.1.py` y `Pruebas_adicionales_Nova_1.5.1.py` no estaban en el servidor. Las suites usadas reproducen las aserciones de `Resultados_pruebas_Nova_1.5.1.txt`.

## Hallazgo, cambio y prueba

| ID | Problema | Cambio en 1.5.2 | Prueba |
|---|---|---|---|
| A01 | La recuperación se confirmaba y no se notificaba | `verified_recoveries` permanece hasta el ACK de Telegram; si el envío falla se reintenta | `test_recovery_delivered_once`, `test_recovery_retries_after_send_failure` |
| A02 | Estado por dominio, rondas parciales y 403 que tapaba un 500 | Estado por URL, ronda completa y recuperación global solo con los dominios afectados | `test_endpoint_partial_round_recovery`, `test_auth_ok_masks_other_failed_endpoint`, `test_global_recovery_unrelated_sample` |
| A03 | El fallback HTTP ocultaba un fallo TLS | El fallback no sustituye el resultado HTTPS; por defecto está apagado | `test_http_fallback_masks_tls` |
| A04 | ModSecurity aislado no generaba incidencia | Regla directa `modsec_body` y buffer de eventos entre ciclos | `test_modsec_standalone`, `test_modsec_pair` |
| A05 | Secretos JSON y fragmentos de log en el estado | Redacción JSON y cursor persistido sin texto incompleto | `test_json_secret`, `test_partial_raw_secret_not_persisted` |
| A06 | Loopback permitido y conexión sin fijar la IP | Bloqueo por defecto, allowlist explícita y conexión a la IP validada | `test_loopback_rejected_by_default`, `test_loopback_allowed_explicitly`, `test_dns_rebinding_pin` |
| A07 | El descubrimiento ignoraba el presupuesto | El descubrimiento se espera solo hasta el deadline y conserva el inventario si no termina | `test_discovery_budget`, `test_budget`, `test_hundred_domains_respect_budget` |
| A08 | Al rotar se perdía la cola del inode anterior | Se drena el fichero rotado y se detecta copytruncate | `test_old_log_rotation_tail`, `test_rotation_new_file`, `test_copytruncate_reads_new_content`, `test_split_line` |
| A09 | Fecha Apache ignorada y correlación con un reset | Parser de fecha Apache y correlación solo con AH01075 de despacho o filtro | `test_apache_timestamp`, `test_unrelated_reset_not_correlated` |
| A10 | Umbral PHP solo dentro del ciclo | Cubos persistentes por dominio y ventana | `test_log_threshold_across_runs`, `test_warning_threshold` |
| A11 | Contador inflado sin muestra nueva | Las incidencias HTTP solo nacen de sondas frescas; sin muestra el contador no sube | `test_count_not_inflated_without_sample`, `test_persistent_http_not_cleared_between_probes` |
| A12 | Las claves `web_http_*` no se migraban | Migración de incidencia, alerta, ACK y mute | `test_old_key_migration` |
| A13 | El módulo apagado seguía alertando | Apagado silencioso, sin recuperación falsa; cierre administrativo auditado | `test_disabled_no_new_alert`, `test_disable_keeps_incident_and_does_not_recover`, `test_admin_close_is_audited` |
| A14 | Lock de respaldo y CLI sin transiciones | Lock `.cycle` distinto de `STATE_LOCK`; `--web-health` aplica transiciones | Revisión de código; las suites de recuperación usan `apply_alert_transitions` |
| A15 | Inventario y alias incompletos | Exclusiones aplicadas en cada ciclo; alias HTTPS añadidos al lote | `test_excluded_domain_does_not_open_from_stale_cache`, `test_discovery_coverage` |
| A16 | Auditoría WordPress incompleta | Sigue limitada al presupuesto y a UID no root; no se declara completa | Sin prueba de Plesk/WordPress real |
| A17 | Mensaje HTTP genérico y 204 tratado como fallo | Texto según TLS, timeout, DNS y código; 204 se acepta | `test_redirect_observability`, autotest |
| A18 | Informe solo 24 h | El informe añade 7 y 30 días cuando hay muestras | Revisión de `web_health_report_lines` |
| A19 | 15 funciones duplicadas | Una definición por nombre | `test_duplicate_definitions` |
| A20 | NaN, listas y regex peligrosas | Clamp rechaza NaN/infinito; listas y flags se normalizan; regex anidadas se descartan | `test_nan_and_bad_regex_are_rejected` |

## Seguridad revisada

- No se han escrito secretos en el código.
- Las sondas no siguen redirecciones a destinos no validados y no usan el proxy del entorno.
- El estado persistido no guarda el fragmento incompleto del log.
- El cierre administrativo no envía un texto de recuperación técnica.
- Esta versión no se ha instalado en ningún servidor.

## Qué no se ha podido cerrar con evidencia

Python 3.6 en ejecución, Plesk real, OCC en vivo, cron de un minuto con Telegram lento, journald, y la auditoría WordPress completa. Web Health no debe activarse en producción hasta un piloto autorizado.
