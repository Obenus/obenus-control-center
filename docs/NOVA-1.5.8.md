# NOVA 1.5.8 — estabilización de Web Health

Artefacto local: `obenus-nova-1.5.8.py`.
SHA-256: `8972ce3684aad1348bcbe1ca2e6d27112ce8d8b5b2f851df2398050062fd9f7b`.
Tamaño: 342452 bytes.

No desplegado. ProBetaX sigue en 1.5.7 y el resto de servidores en 1.4.1. Web Health permanece desactivado por defecto.

## Qué corrige

- El CLI `--web-health` solo aplica transiciones de alertas web y respeta el mantenimiento. No cierra `disk_root` ni otras alertas de host.
- Las claves de `http_endpoints` pasan a un hash. La URL guardada queda saneada y la migración limpia claves históricas.
- La rotación conserva la cola del inode anterior hasta leerla entera. Una línea mayor que el presupuesto emite un prefijo acotado y el cursor avanza.
- Un archivo ausente deja error explícito. La recuperación de avisos PHP exige dos lecturas completas de las fuentes del dominio.
- El buffer ya no se recorta a 500 eventos antes de filtrar la ventana, así que otro dominio no borra los avisos del primero.
- Un 403 esperado solo cierra la incidencia con una muestra HTTP nueva, completa y con estado 401/403. Un fallo DNS posterior no se cierra por el texto antiguo.
- `AH01071` no se cierra solo porque otro evento del mismo dominio diga `Primary script unknown`.
- La correlación usa el buffer ya filtrado. Un fatal de hace una hora no abre incidencia por el fallback a eventos sin filtrar.
- La migración de ACK se reaplica al persistir, porque el disco seguía siendo autoritativo y devolvía la clave antigua.
- Al reabrir una incidencia se retira la recuperación verificada anterior.
- Con el módulo desactivado o suspendido no se entrega una recuperación pendiente.
- Se bloquean destinos no globales, CGNAT e IPv4 mapeada. Sin allowlist solo se permiten los puertos 80 y 443.

## Pruebas

Los scripts originales `Pruebas_regresion_Nova_1.5.3.py`, `Pruebas_adicionales_Nova_1.5.3.py`, `Pruebas_integracion_Nova_1.5.3.py` y `Pruebas_nuevas_Nova_1.5.7.py` no estaban en este servidor. Se ejecutaron las reconstrucciones locales, con las aserciones del informe y sin relajarlas:

| Suite | Resultado |
|---|---:|
| `tests/Pruebas_auditoria_Nova.py` | 24/24 |
| `tests/Pruebas_adicionales_Nova_1.5.1.py` | 20/20 |
| `tests/Pruebas_integracion_Nova_1.5.3.py` | 11/11 |
| `tests/Pruebas_nuevas_Nova_1.5.7.py` | 9/9 |
| Total reconstruido | 64/64 |

Python 3.12.3 y 3.11. La gramática 3.6 parsea. En este equipo no hay intérprete 3.6, así que no hubo ejecución real con esa versión.

También pasaron `tests/test_nova_151.py`, `tests/Pruebas_extra_Nova_1.5.2.py` y `tests/Pruebas_extra_Nova_1.5.8.py` (DST/CEST, offset, CGNAT mapeado, puerto no estándar, estado corrupto, segunda persistencia de ACK y ciclo suspendido).

## Riesgos que siguen abiertos

- La aceptación se hizo con reconstrucciones, no con los scripts originales de la auditoría.
- No se ejecutó Python 3.6.
- No se probó OCC, Plesk, cron ni Telegram reales en esta pasada.
- Siguen pendientes, sin ampliar alcance, el descubrimiento parcial con cursor, la auditoría WordPress con privilegio mínimo, los informes 7/30 días y el piloto de 48–72 h.
- Una línea enorme se clasifica por un prefijo truncado. El resto se descarta hasta el salto de línea y queda marcado como pérdida.
