# NOVA 1.5.7 — piloto Web Health en ProBetaX

Artefacto: `obenus-nova-1.5.7.py`.
SHA-256: `5f48e1bc5aeb897d8232208d11b520f9145e52c569e838bf00027eace35d79e4`.
Tamaño: 329814 bytes.

Aplicado solo en ProBetaX. Los otros seis servidores siguen en 1.4.1. Web Health permanece desactivado por defecto.

La revisión de Telegram no puede listar el chat del bot. Se contrastó `/var/log/obenus-monitor/nova.log`, el estado de alertas y el texto que genera `web_health_format_alert`.

## Avisos que no eran correctos

- `non.probetax.es` devolvía HTTP 403 a propósito. Nova lo trataba como caída y envió recordatorio. En ProBetaX el dominio quedó en `web_health_auth_ok_domains`. El cierre fue administrativo, sin mensaje de recuperación.
- `AH01071` con `Primary script unknown` en `probetax.es` y `jbcreative.es` se alertó como fallo de PHP. Esas webs respondían bien. El aviso se cerró sin recuperación.
- Las líneas `PHP Warning` de `noticiasderosa.com` también se clasificaban como Notice. Esa incidencia no llegó a Telegram porque es informativa, y se cerró.
- El contador de avisos se inflaba en cada ciclo. El mensaje de Telegram llegó a mostrar miles de ocurrencias.
- Apache escribe la hora local. Nova la interpretaba como UTC, así que la ventana de 300 s abarcaba cerca de una hora. Con 2 o 3 avisos reales en 5 minutos se superaba el umbral de 20.

## Comportamiento actual

- Un 401/403 solo se acepta en los dominios marcados como acceso esperado. El resto sigue alertando.
- Un Warning PHP no abre incidencia de Notice ni de AH01071.
- Si la ventana real baja del umbral durante dos ciclos, la incidencia de avisos se recupera. Un fatal no se cierra solo porque la portada responda.
- Tras 15 minutos en 1.5.7 no hubo alertas nuevas ni recordatorios. Quedaron 0 incidencias, las 15 webs monitorizadas respondieron y `non.probetax.es` siguió en 403 esperado. El cron `--run` siguió cada minuto y el autotest terminó OK.

## Versiones intermedias del mismo piloto

- 1.5.4 cerró los falsos avisos y dejó el 403 esperado como acceso correcto.
- 1.5.5 corrigió el contador inflado.
- 1.5.6 corrigió la hora local y permitió recuperar la incidencia de avisos.
- 1.5.7 reconstruye la ventana de avisos para no conservar sellos de hora antiguos.
