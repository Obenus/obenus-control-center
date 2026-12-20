# NOVA 1.5.12 — avisos de ataque

Artefacto: `obenus-nova.py`.
SHA-256: `ca7b5809776acb8b367e45a709074431937669b84cb4b6d84c2d565327a4867b`.

Aplicado solo en ProBetaX. El resto de la flota sigue en 1.4.1.

## Cambio

Si un error HTTP 500 o un ciclo interno de Apache nace de sondas conocidas, Telegram lo titula **ATAQUE** y dice el tipo de sonda y la IP. Entre esas sondas están `?author=`, el listado de usuarios de WordPress, `.env`, `.git` y PHP inexistentes.

Un error HTTP 500 de una página real, como `/checkout`, sigue avisándose como incidencia web.

Un ciclo interno de Apache se cierra cuando el error no se repite en lecturas completas y la portada responde.

## Pruebas

Suites originales de `auditoria/Nova_Pruebas_Auditoria_71_mas_3`, sin cambiar aserciones: 74/74.
