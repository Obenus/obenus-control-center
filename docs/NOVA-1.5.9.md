# NOVA 1.5.9 — corrección de bloqueos de 1.5.8

Base: `obenus-nova-1.5.8.py` SHA-256 `8972ce3684aad1348bcbe1ca2e6d27112ce8d8b5b2f851df2398050062fd9f7b`.

Artefacto local: `obenus-nova-1.5.9.py`.
SHA-256: `f9916b09397f1ebf4da89ca910b34ed09bf479cff077180e67f4c7d360a0fe32`.
Tamaño: 349206 bytes.
No desplegado. ProBetaX sigue en 1.5.7 y el resto en 1.4.1. Web Health sigue desactivado por defecto.

## Bloqueos corregidos

- S3 ya no llama a la migración web. No crea `web_health`, no añade `schema` ni `http_endpoints`, y un `web_health: null` no aborta el persistido S3.
- El CLI web persiste solo el ámbito web y no reescribe el estado de host desde su copia.
- Una muestra HTTP fallida cancela `verified_recoveries` aunque todavía no se alcance el umbral de reapertura. La alerta previa se conserva y no se entrega `RECUPERADO`.
- Al pasar de `modsec_body` a `corr_modsec_body` se migran alerta, ACK, mute e historial. La alerta standalone no queda huérfana.
- El lector usa el primer LF o CR, y trata CRLF como una unidad. Tras una línea truncada se conserva el registro siguiente.
- La rotación guarda una cola de inodos, reencuentra cada fichero por dev/inodo y no sigue otro inodo solo por el nombre.
- El baseline es por fichero: un cursor ya iniciado no vuelve a saltar hasta EOF aunque se pida baseline otra vez.
- Si la muestra HTTP es antigua o fallida, el aviso PHP ya no afirma que la web responde.

## Pruebas

El script original `auditoria/Pruebas_limites_Nova_1.5.8.py` ya está en el servidor y no se ha modificado. Contra 1.5.8 reproduce los 7 fallos del informe. Contra 1.5.9 pasa 7/7 en Python 3.12.3 y en 3.11.

Los otros cuatro scripts originales (`Pruebas_regresion_Nova_1.5.3.py`, `Pruebas_adicionales_Nova_1.5.3.py`, `Pruebas_integracion_Nova_1.5.3.py` y `Pruebas_nuevas_Nova_1.5.7.py`) siguen sin estar en el servidor. No se puede declarar 71/71.

| Suite | Resultado |
|---|---:|
| Límites originales 1.5.8 | 7/7 |
| Regresión reconstruida | 24/24 |
| Adicionales reconstruida | 20/20 |
| Integración reconstruida | 11/11 |
| Nuevas 1.5.7 reconstruida | 9/9 |

Python 3.12.3 y 3.11. Gramática 3.6 correcta. No hay intérprete 3.6 real. Salida completa: `docs/NOVA-1.5.9-RESULTADOS.txt`.

## Sigue pendiente

- Reejecutar los cuatro scripts originales de 1.5.3 y 1.5.7 cuando estén disponibles.
- Python 3.6 real, Plesk, OCC, cron y Telegram de producción.
- Piloto de 48–72 h, solo con aprobación.
- Backlog no abordado: privilegio mínimo de WordPress, progreso de descubrimiento e informes 7/30 días.
