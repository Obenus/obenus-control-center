# Informe Nova 1.5.1

Fecha: 19/12/2026. No se ha desplegado ningún servidor. No se ha publicado el agente en OCC.

## Artefacto

- Fichero: `obenus-nova-1.5.1.py` (copia de trabajo también en `agents/obenus-nova.py` y `obenus-nova.py`)
- VERSION: 1.5.1
- Tamaño: 344771 bytes (límite OCC 512 KiB)
- SHA-256: `fade386c359912f3413f985a85a4901b663f674f38ec9f173d90924927536711`
- Se conservan `obenus-nova-1.4.1.py` (`d89902d1…`) y `obenus-nova-1.5.0.py` (`b54bb5e7…`)

## Origen de las pruebas de auditoría

El fichero original `Pruebas_auditoria_Nova.py` no estaba en este servidor. Se reconstruyó `tests/Pruebas_auditoria_Nova.py` a partir de `Resultados_pruebas_Nova_1.txt` y del documento de auditoría. Las 24 aserciones documentadas se reproducen, con una diferencia deliberada: la prueba de colisión comprueba `web_health_incident_id`, no `safe_check_name`. Cambiar `safe_check_name` rompería alertas antiguas; el identificador web nuevo ya no trunca el dominio.

Sobre 1.5.0 la reconstrucción reprodujo los fallos de la auditoría. Sobre 1.5.1, Python 3.12.3 y Python 3.11.18: **24/24 OK**.

## Hallazgos

| ID | Estado | Qué se hizo | Verificación |
|---|---|---|---|
| 01 | Corregido | Recuperación web solo si el id está en `verified_recoveries`. Incidencia abierta sin muestra nueva. HTTP exige sondas frescas consecutivas. | Auditoría recover/persistent; tests 1.5.1 de homepage y recuperación HTTP |
| 02 | Corregido | Sanitiza Bearer, cookies completas, query, userinfo y componente. | Auditoría secrets; autotest |
| 03 | Corregido | `lstat` + `O_NOFOLLOW` + `fstat`, sin fallback. Allowlist de logs, no `/var/www/vhosts` entero. | Auditoría symlink |
| 04 | Corregido | Sin recorte a 400 líneas. Línea parcial y backlog conservados. Cursor no avanza sobre bytes no leídos del bloque. | Auditoría 400 líneas y split; test backlog/truncate |
| 05 | Corregido | Deadline monotónico; no se espera a sondas que superan el presupuesto. | Auditoría budget: 0,031 s con presupuesto 0,05 s y sondas de 0,12 s |
| 06 | Corregido | Access log solo por código. | Auditoría inyección y `/tls-guide` |
| 07 | Corregido | Ventana temporal real y fecha del log cuando el formato es conocido. | Auditoría eventos a 4000 s |
| 08 | Corregido | Umbral de warnings; AH01071 de un Warning no es caída; AH01075 suelto no es alta. | Caso Mobile CSS / ModSecurity |
| 09 | Corregido | `web_health_max_domains` 0 = sin tope; HTTP por lotes round-robin. | 90 dominios |
| 10 | Parcial | `php_handler_id`, error de descubrimiento distinto de inventario vacío, fallback sin asumir activo, inventario previo conservado. Alias si la consulta responde. | Mocks de descubrimiento. Plesk real no probado |
| 11 | Parcial | Redirect manual, estado inicial 301, cadena visible, bucle detectado, 401/403 protegidos, fallback HTTP. | Loopback. Tiempos connect/TLS separados no medidos |
| 12 | Parcial | Cada salto se resuelve y se bloquean privadas ajenas, link-local y metadata. Loopback y IP del propio host permitidas para vhosts locales. | Test SSRF a metadata y 10.255.255.254 |
| 13 | Corregido | Un incremento de fallo por dominio y ronda, aunque fallen varias URL. | Auditoría multiple URLs |
| 14 | Parcial | Incidente global solo con muestras frescas del ciclo y evidencia de servicio, no por un nombre suelto en texto. | Tests históricos 1.5.0 del incidente global; no hay piloto |
| 15 | Corregido | ID con hash. | Test de dominios largos |
| 16 | Parcial | Usuario con punto permitido solo si el UID no es 0. WP-CLI con `--skip-plugins --skip-themes` y PHP de Plesk si existe. Listado de plugins por directorio. | Test de rechazo de root y lectura de version.php. Sin WP-CLI real |
| 17 | Parcial | `--web-health` usa lock de ciclo y `persist_state`. Dry-run no persiste. | No se ejecutó carrera cron/S3/OCC real |
| 18 | Parcial | Recorte UTF-16 y cierre de etiquetas. Recordatorio configurable. | Test de truncado y recordatorio simulado. Telegram real no enviado |
| 19 | Parcial | Se añaden logs globales habituales, PHP versionado de Plesk, messages/syslog y `debug.log` si la ruta es segura. | No verificado en un Plesk real. Sin journald ni Docker |
| 20 | Parcial | Informe con cobertura, descubrimiento y porcentaje de muestras locales 24h si hay datos. 7d/30d no calculados. | Revisión de código y campos; sin serie real de 30 días |
| 21 | Corregido | `--web-health-test` ejecuta autotest offline. IA sigue apagada. | Autotest OK |
| 22 | Corregido | Validación de rangos y regex personalizadas acotadas. Sin Plesk no redescubre cada minuto. Módulo apagado por defecto. | Tests de config y sin Plesk |
| 23 | Corregido | Desactivar o fallar el módulo reemite incidencias abiertas y no notifica recuperación. | Test disable |
| 24 | Corregido | Log sin repetición no es recuperación. Portada 200 no cierra un fatal. first_seen se conserva mientras la incidencia sigue abierta. | Test homepage |
| 25 | Parcial | AH01075 se subclasifica en el texto. Reglas amplias antiguas siguen en el catálogo, pero access_log ya no las dispara por la URL. | Caso AH01075 + ModSecurity |
| 26 | Parcial | Merge S3 conserva web_health y alertas. Tamaño bajo 512 KiB. | Test S3. Consumidor OCC en vivo no ejercido |

## Pruebas ejecutadas

| Suite | Resultado |
|---|---|
| `tests/Pruebas_auditoria_Nova.py` sobre 1.5.1, Python 3.12 | 24/24 OK |
| La misma suite, Python 3.11 | 24/24 OK |
| `tests/test_nova_151.py` | 18/18 OK |
| `tests/test_nova_150.py` sobre el artefacto 1.5.0 | 18/18 OK |
| `tests/test_nova_141.py` | 5/5 OK |
| `tests/test_nova_140.py` | No ejecutada: no está `obenus-nova-1.4.0.py` |
| `ast.parse(..., feature_version=(3,6))` y `py_compile` | OK |
| Autotest `web_health_selftest` | OK |

Medición local con 40 dominios y sondas simuladas instantáneas, 30 ciclos, Python 3.12: p50 3,0 ms, p95 3,6 ms, p99 7,7 ms, RSS máximo del proceso de prueba 23340 KiB. Esto no es una medida de piloto ni incluye DNS/HTTP reales.

## Qué no se ha verificado

- Runtime Python 3.6. El binario no está instalado.
- Plesk real, esquemas de varias versiones, cron de un minuto y flock en un servidor monitorizado.
- Telegram real, OCC publicando o actualizando, ACK/mutes contra la base de datos.
- Debian/Ubuntu/Rocky/Alma distintos de este host.
- Consumo en piloto con logs y sondas reales.
- Journald, logs Docker y correlación por pool.
- Actualizaciones WordPress y checksums por plugin.

## Limitaciones que permanecen

La sonda sigue siendo local. 1.5.1 no está lista para despliegue general: el módulo nace apagado y hace falta piloto. Los hilos de sonda que superan el presupuesto son daemon y pueden terminar después de devolver el ciclo; el ciclo no los espera. Si un log se reescribe conservando el prefijo de una línea incompleta, el lector puede recomponer esa línea; es el caso de la prueba de línea partida. La allowlist de pruebas solo se abre si el propio proceso define `_WH_TEST_ALLOW_PREFIXES`; en producción esa tupla está vacía.

No se ha modificado ProBetaX, el resto de la flota ni el agente oficial guardado en OCC.
