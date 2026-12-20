# NOVA 1.5.13 — confirmación de multi_domain

Artefacto: `obenus-nova.py`.
SHA-256: `596e17a9a87ce7394aa9012ddef2d1795098cb7fc19b3084334155557cddfe51`.

Aplicado en los siete servidores. La flota pasó después a 1.5.14.

## Cambio

La regla `multi_domain` ya no abre `web_multi_domain_down` con una sola ronda HTTP en la que fallan dos o más dominios. Espera el mismo número de rondas seguidas que un fallo de un dominio suelto, `web_health_http_fail_confirm` (2 por defecto).

Una ronda buena pone el contador a cero. Una ronda HTTP incompleta no confirma el aviso ni borra el contador.

`global_stack` no cambia: si varios dominios fallan y hay evidencia de Apache, PHP, base de datos o el sistema, el aviso crítico sigue saliendo en la primera ronda.

La recuperación sigue exigiendo dos comprobaciones HTTP correctas de los dominios afectados.

## Pruebas

Suites originales de `auditoria/Nova_Pruebas_Auditoria_71_mas_3`, sin cambiar aserciones: 74/74.
Pruebas nuevas: `tests/Pruebas_multi_domain_Nova_1.5.13.py`, 5/5.
