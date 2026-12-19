# NOVA 1.5.10 — estabilización previa al piloto

Base: `obenus-nova-1.5.9.py` SHA-256 `f9916b09397f1ebf4da89ca910b34ed09bf479cff077180e67f4c7d360a0fe32`.

Artefacto: `obenus-nova.py`.
SHA-256: `6903e5be0396ef30a59c0276b78de2d788c6df84e5813d85e8718ad41fb48082`.
Tamaño: 355291 bytes. 7723 líneas.

Piloto aplicado solo en ProBetaX el 19/12/2026 a las 14:22. El resto de servidores sigue en 1.4.1. Web Health sigue desactivado por defecto; en ProBetaX se conserva la configuración previa, con el módulo activo. La observación es de 24 horas. La flota no se actualiza hasta revisar ese periodo.

## Changelog

- El persistido aplica los alias WAF hash→hash bajo el bloqueo de estado, sobre los ACK y mute recién leídos del disco.
- La migración conserva alerta, ACK, mute, historial, recuperaciones y alias. Un bucle de alias no se sigue. Si el identificador nuevo ya existe en disco, se conserva ese valor.
- Un ACK o mute que OCC haya retirado no se reconstruye desde la copia en memoria.
- El ciclo S3 sigue sin migrar, crear ni reescribir el estado web.
- El CLI web sigue conservando alertas y campos de host más recientes que su copia.
- Si un dominio afectado vuelve a fallar, se cancela la recuperación pendiente de `multi_domain` y de `global_stack`, aunque todavía no se alcance el umbral de apertura.
- La incidencia global permanece abierta hasta nuevas comprobaciones válidas de todos los dominios afectados. Una muestra incompleta no entrega `RECUPERADO`.
- Se mantiene la cancelación de recuperación HTTP individual de 1.5.9.
- No hay funciones nuevas. Los mensajes siguen en español.

## Pruebas

Se ejecutaron los seis scripts originales de `auditoria/Nova_Pruebas_Auditoria_71_mas_3`, sin cambiar aserciones. La referencia de funciones es la 1.4.1 auténtica.

| Suite | Resultado |
|---|---:|
| Regresión original | 24/24 |
| Adicionales | 20/20 |
| Integración | 11/11 |
| Auditoría 1.5.7 | 9/9 |
| Auditoría 1.5.8 | 7/7 |
| Persistencia 1.5.9 | 3/3 |
| TOTAL | 74/74 |

Python 3.12.3 y Python 3.11.18. Gramática 3.6 correcta. No hay intérprete 3.6 real en este equipo. Salida completa: `docs/NOVA-1.5.10-RESULTADOS.txt`.

Comprobaciones locales adicionales, fuera de las suites originales: revocación OCC de ACK y mute antes del persistido, recarga del estado ya migrado, persistido S3 sin mover claves web, cancelación de `global_stack`, ronda HTTP parcial, módulo desactivado y fallo durante mantenimiento. La recuperación HTTP individual sigue cancelándose al primer fallo.

## Riesgos y limitaciones

- Las pruebas son sintéticas. No se ha ejecutado Plesk, OCC, cron ni Telegram reales sobre 1.5.10.
- No se ha validado el binario con el Python real de ProBetaX ni con Python 3.6.
- Si una recuperación global ya estaba verificada y el ciclo siguiente solo sonda una parte de los dominios afectados, la recuperación se retira y la incidencia vuelve a abrirse hasta una ronda completa. Es deliberado: no se envía `RECUPERADO` sin comprobación válida de todos los afectados.
- Un alias circular se deja sin migrar. No se ha visto ese estado en las pruebas.
- El piloto actual de ProBetaX es 1.5.7. Pasar a 1.5.10 salta 1.5.8 y 1.5.9, que no llegaron a ese servidor.
- Siguen fuera de alcance el privilegio mínimo de WordPress, el progreso de descubrimiento y los informes de 7/30 días.

## Piloto en ProBetaX

Aplicado el 19/12/2026. Copia previa en ProBetaX: `/var/backups/obenus-nova-pilot-20261219-142010`. SHA-256 del agente anterior: `5f48e1bc5aeb897d8232208d11b520f9145e52c569e838bf00027eace35d79e4` (1.5.7). Tras la instalación: versión 1.5.10, SHA-256 `6903e5be0396ef30a59c0276b78de2d788c6df84e5813d85e8718ad41fb48082`, Python 3.10.12, autotest OK, 16 dominios, 0 incidencias, 0 alertas, cron intacto. Web Health sigue activo en ese servidor y `non.probetax.es` sigue en acceso esperado.

OCC publica 1.5.10 como agente oficial y mantiene un bloqueo de piloto hasta el 20/12/2026 a las 14:21. La actualización masiva y el auto-update no tocan los otros seis servidores mientras el bloqueo esté activo.

1. Confirmar en ProBetaX la versión instalada, el Python del cron y que `web_health_enabled` sigue en el valor ya autorizado. No cambiar Plesk, Apache, PHP ni la configuración de Nova salvo lo imprescindible para instalar el binario.
2. Copiar de forma segura el binario actual, `/etc/obenus-monitor/nova.json` si existe, el estado del agente y el crontab. Guardar SHA-256 de cada copia.
3. Instalar `obenus-nova.py` y comprobar `SHA-256 6903e5be0396ef30a59c0276b78de2d788c6df84e5813d85e8718ad41fb48082`.
4. Ejecutar el autotest del agente con el Python real del servidor. Si falla, no dejar el binario nuevo en el cron.
5. Observar 48–72 horas: cron `--run`, duración, CPU, RAM, disco, descubrimiento Plesk, alertas de host, S3, OCC y Telegram. Anotar falsos avisos, recuperaciones y ACK o mute que no sobrevivan a un reinicio del ciclo.
6. No extender a los demás servidores hasta evaluar el piloto.

## Rollback

1. Detener solo la observación del binario nuevo. No tocar el resto de servidores.
2. Restaurar `/var/backups/obenus-nova-pilot-20261219-142010/obenus-nova.py` sobre `/usr/local/sbin/obenus-nova.py` y comprobar el SHA-256 `5f48e1bc5aeb897d8232208d11b520f9145e52c569e838bf00027eace35d79e4`.
3. Restaurar `nova.json` y `nova-state.json` de esa misma copia solo si el estado de 1.5.10 no es compatible. La copia de configuración contiene secretos y no debe salir del servidor.
4. Confirmar que el cron vuelve a ejecutar la versión restaurada y que las alertas de host siguen el comportamiento previo.
5. Dejar constancia de la hora del rollback y del motivo.
