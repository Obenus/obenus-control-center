# NOVA 1.5.11 — falso positivo TLS

Artefacto: `obenus-nova.py`.
SHA-256: `8347f181f38b3da9bd1ad772b8740723ef271352913e6248993850e28ce06c43`.

Aplicado solo en ProBetaX. El resto de la flota sigue en 1.4.1.

## Cambio

La regla `http_tls` ya no trata como fallo de certificado una línea de cron ni un script cuyo nombre contiene `tls`. El caso visto en ProBetaX era `check-compatible-tls.php` de Plesk, leído desde `/var/log/syslog`.

Un fallo real, como `certificate verify failed`, sigue clasificándose como `http_tls`.

La incidencia TLS de `_global` se cierra cuando dos lecturas completas del registro ya no muestran ese fallo. Antes quedaba abierta porque `_global` no tiene sonda HTTP propia.

## Pruebas

Suites originales de `auditoria/Nova_Pruebas_Auditoria_71_mas_3`, sin cambiar aserciones: 74/74.
