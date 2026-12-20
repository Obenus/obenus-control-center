# NOVA 1.5.14 — dominios eliminados y actualización de contenedor

Artefacto: `obenus-nova.py`.
SHA-256: `5138453db99268061323cfd39087ebbaf61dc9fff24b035c5baaf8b841d0d6ed`.

Aplicado en los siete servidores. La versión oficial es 1.5.14.

## Dominio eliminado

Si un descubrimiento de Plesk termina completo y un dominio ya no aparece, Nova cierra las incidencias web de ese dominio.

El aviso de Telegram dice `DOMINIO ELIMINADO`. No se presenta como recuperación de la web.

No se cierra nada si el descubrimiento falla, se corta por tiempo o la lista queda recortada por `web_health_max_domains`.

Si una incidencia abierta apunta a un dominio que ya no está en la lista guardada, o cuyo directorio de vhost ya no existe, Nova vuelve a descubrir Plesk como pronto a los 120 segundos.

En `multi_domain`, el dominio eliminado sale de la lista afectada. La incidencia se cierra si quedan menos de dos dominios. En `global_stack` se actualiza la lista y solo se cierra cuando no queda ningún dominio afectado.

## Actualización de un producto

Nova relaciona un dominio con un contenedor de dos maneras:

- mapa explícito `web_health_domain_containers`, por ejemplo `{"nexora.obenus.com": "nexora"}`;
- si no hay mapa, el contenedor cuyo nombre coincide con la primera etiqueta de un subdominio, cuando ese contenedor existe. `nexora.obenus.com` queda ligado a `nexora`.

Durante `web_health_update_grace_seconds` (900 por defecto) desde el arranque o la creación del contenedor, Nova no abre aviso por conexión rechazada, timeout o HTTP 502/503/504 de ese dominio. Un HTTP 500 sí alerta.

Si el contenedor asociado está en esa ventana y no está en marcha, tampoco se abre el aviso `docker_state` de ese contenedor. Pasada la espera, si sigue caído, el aviso sale.

## upstream_timeout

La incidencia `upstream_timeout` se cierra cuando no se repite el error del proxy y la portada responde bien en las comprobaciones de recuperación.

## Pruebas

Suites originales de `auditoria/Nova_Pruebas_Auditoria_71_mas_3`: 74/74.
`tests/Pruebas_multi_domain_Nova_1.5.13.py`: 5/5.
`tests/Pruebas_dominio_actualizacion_Nova_1.5.14.py`: 7/7.
