# NOVA 1.5.9 — cierre de la batería original y revisión de persistencia
19/12/2026 · Obenus / Javier Mora

## Resultado
**71/71 pruebas originales superadas, por primera vez.** Se ha comprobado el hash del artefacto: f9916b09397f1ebf4da89ca910b34ed09bf479cff077180e67f4c7d360a0fe32. Coincide con Cursor y su fichero de resultados. Tamaño 349206 bytes, 7580 líneas (+157 vs 1.5.8), diff de 405 líneas en 17 bloques. No se modificó ningún archivo original. Gramática Python 3.6 válida; sin definiciones top-level duplicadas. Ejecución propia Python 3.12.16; no se dispone de 3.6 ni 3.11 en el entorno de auditoría. La ejecución 3.11 de Cursor es su declaración, no una prueba independiente. No se han ejecutado Plesk, OCC, cron ni Telegram reales; no hubo despliegue. Según Cursor, ProBetaX continúa en 1.5.7; no se ha verificado el despliegue directamente.

| Suite | 1.5.8 | 1.5.9 |
|---|---:|---:|
| Regresión original | 23/24 | 24/24 |
| Adicionales | 20/20 | 20/20 |
| Integración | 11/11 | 11/11 |
| Nuevas de 1.5.7 | 9/9 | 9/9 |
| Límites de 1.5.8 | 0/7 | 7/7 |
| TOTAL ORIGINAL | 63/71 | 71/71 |

Todas las suites auténticas se ejecutaron sin alterar aserciones; el test de conservación de funciones empleó la verdadera 1.4.1. Se reproducen las correcciones S3 incluso con web_health:null, fallo HTTP individual cancela recuperación, correlación WAF en memoria, lectura CRLF, dos rotaciones, baseline por fichero, token en claves, CGNAT, lectura completa para warning y caso Cuchillería Simón. Los resultados detallados se adjuntan. Las pruebas son sintéticas y aisladas.

## Revisión focalizada del diff 1.5.8→1.5.9
- persist_state (750 ss.): ahora scope web conserva datos y alertas host/S3 del disco; no se invoca migración web desde S3. Prueba adicional positiva con datos host más recientes.
- 3887–4094: primer delimitador real, cola identificada por dev/inodo, baseline no repetido; pasan los casos anteriores. _wh_attach_mark añade O_NONBLOCK e identidad inodo. No equivale a certificar todos los tipos de rotación o cobertura.
- 5138, 5218 y 5681: gaps de cobertura retienen la ventana de incertidumbre tras pérdida/saturación. 
- 5473: mensaje PHP diferencia disponibilidad y muestra antigua/fallida. Se mantienen los mensajes humanos.
- 5539–5579: migración de alerta WAF y invalidación recuperación HTTP local si nueva muestra fallida incluso antes de umbral. Dos casos límite requieren completar esta misma solución, no ampliar funcionalidades.

## Dos hallazgos adicionales reproducidos al verificar los cambios
Se ejecutó nueva suite de 3 casos: **1/3 pasa**. Total ampliado de 74 casos: 72/74, distinto del 71/71 original. No se pretendió ampliar indefinidamente el alcance; son casos de integración de las correcciones existentes.
1. **P1: ACK y mute WAF migran en memoria, pero no después de persistir.** test_modsec_ack_and_mute_survive_disk. En el fixture se escribe el estado real temporal con ACK/mute al ID antiguo, llegan los eventos ModSecurity + AH01075 en ciclos distintos, y _wh_rekey_web_id mueve los datos en memoria. Al llamar persist_state(scope='web'), _merge_acks_mutes (726) toma el disco como fuente de verdad y _wh_migrate_ids (4921 ss.) sólo reconoce antiguos web_http_*, no el alias WAF hash→hash guardado en id_aliases. El ACK vuelve a la clave anterior y no aparece en la nueva (confirmado); los mutes siguen la misma ruta. Riesgo: reconocimiento/silencio ya no aplican a la alerta correlacionada tras reinicio. No sacrificar la autoridad del disco ni resucitar un ACK que OCC haya retirado de forma concurrente.
2. **P0: recuperación multidominio pendiente no se cancela cuando uno de los afectados vuelve a fallar.** test_global_recovery_cancel_on_single_failing_domain. Se simulan dos dominios afectados con recuperación verificada pendiente, A HTTP 500, B HTTP 200. No se crea incidente global nuevo porque sólo hay un fallo; el código 5555 ss. sólo cancela el ID http_local. La alerta global se elimina en apply_alert_transitions por el marcador antiguo; no existe comprobación nueva de que todos los afectados se recuperaron. Es el equivalente multidominio del defecto HTTP individual ya corregido. Una recuperación histórica no debe prevalecer sobre evidencia posterior. No se envió Telegram real.

Resultado adicional satisfactorio: test_cli_web_persist_preserves_newer_host_data. El persistido web mantiene las alertas host/S3 y top-level last_run/advanced_details actuales, aunque su copia local sea anterior.

## Dictamen operativo
**71/71: aceptación del conjunto de pruebas original.** Candidato para piloto de observación aislado con notificaciones Web Health inhibidas (si la infraestructura permite el aislamiento probado) o entorno de staging. Para piloto con alertas reales o despliegue general, cerrar primero los dos defectos focalizados y validar entorno real. La falta de pruebas de Plesk/OCC/cron/Python 3.6 no es un fallo probado, sino una limitación. No se debe declarar listo para producción sólo por el porcentaje de tests. No ampliar alcance a WP/históricos/descubrimiento en este parche.

## Prompt breve para Cursor
Trabaja sobre el SHA exacto de NOVA 1.5.9. Los cinco scripts originales ya están disponibles en el ZIP; certificación independiente 71/71 con Python 3.12.16. NO reescribas las pruebas ni la arquitectura. La nueva suite de persistencia tiene 1/3: dos correcciones concretas antes del piloto real. Crea revisión de parche (por ejemplo 1.5.10), sin desplegar:
- Migración WAF: aplicar aliases hash→hash de manera idempotente bajo el lock de persist_state sobre los ACK/mute frescos del disco, manteniendo cambios y revocaciones OCC concurrentes. Preservar alerta, ACK, mute, timestamps, historial, generación, alias y evitar bucles/colisiones. No volver a migrar desde S3 ni sobrescribir host. Añadir prueba de persistencia, recarga, dos escritores y revocación de ACK. No modificar la aserción existente.
- Recuperación multidominio/global_stack: toda muestra nueva fallida de cualquier dominio de la lista afectada debe cancelar recuperación pendiente aunque no se cumplan umbrales de nueva alerta global. Recuperar la alerta/incidente previo de forma coherente, invalidar generación, restablecer confirmaciones y conservar los demás afectados. No enviar RECUPERADO hasta comprobar nuevamente los dominios afectados. Cubrir muestras incompletas, reintentos, desactivación y mantenimiento. Mantener el arreglo HTTP individual.
- Ejecutar los 71 tests originales y los 3 nuevos; objetivo 74/74 mediante los scripts exactos. Probar revisión de estado con OCC simulado, respetando los campos de los demás monitores. No introducir cambios de funcionalidad adicionales. Entregar diff, salidas completas, hash y pendientes declarados.
- Tras corrección, aprobar con Javier piloto de 48–72 h en ProBetaX o staging, copia segura de binario/config/estado, rollback probado, seguimiento de cron, Plesk, OCC, Telegram, CPU/RAM/disco y falsos avisos. Validar ejecutable con el Python real de cada servidor, y Python 3.6 si sigue siendo un requisito contractual. No extender a los demás servidores hasta evaluación del piloto.

## Entregables
ZIP incluye las cinco suites originales (64+7) y la nueva suite de 3 pruebas con guía de ejecución. No incluye ninguna credencial, estado de servidor ni agentes Python completos; se debe usar la 1.4.1 auténtica y el artefacto a evaluar. No se han modificado los scripts anteriores.
