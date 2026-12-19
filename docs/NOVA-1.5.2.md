# NOVA 1.5.2 — Web Health tras la segunda auditoría

Artefacto: `obenus-nova-1.5.2.py`.
SHA-256: `da82548e8a58424540431cc88b3346cd6443ff62790cc95cd5dded6eb167a0b4`.
Tamaño: 322384 bytes.

Base: 1.5.1. Esta entrega **no se ha desplegado**. Producción estable sigue siendo 1.4.1. Web Health permanece **desactivado por defecto**.

## Qué se conserva

CPU/RAM/disco, Docker, PHP-FPM, SSL, backups Plesk/S3, HTTP checks manuales, `checks.d`, PrivateTmp, systemd, logs de temporales, mute/ack, informe diario y `--repair-private-tmp`. El cron `--run` no repara webs.

## Cambios

- Una sola definición por función. Se eliminaron las 15 redefiniciones de 1.5.1.
- La recuperación HTTP queda en una outbox persistente hasta que Telegram confirma el aviso. Si el envío falla, el siguiente ciclo reintenta y la alerta no se cierra.
- El estado HTTP es por URL. Una ronda incompleta no cuenta como recuperación. Un 403 esperado no tapa un 500 de otra URL.
- Un fallback HTTP correcto no marca como OK un fallo TLS. `web_health_http_fallback` queda en `false` por defecto.
- ModSecurity `Response body too large` genera incidencia aunque no haya AH01075. La correlación con AH01075 exige un mensaje de despacho o de filtro, no un reset de conexión.
- Los cursores persistidos no guardan el fragmento incompleto en claro. JSON `password` se redacta.
- Loopback y redes privadas quedan bloqueados salvo allowlist explícita. La conexión se hace a la IP ya validada, con `Host` y SNI del nombre original, y sin proxy heredado.
- El descubrimiento respeta el presupuesto del ciclo. Si no termina, se conserva el inventario anterior.
- Al rotar un log se drena el inode anterior. `copytruncate` se detecta por tamaño y por una marca del tramo ya leído.
- Los avisos PHP se acumulan en una ventana persistente. Sin muestra nueva no se infla el contador.
- Las claves antiguas `web_http_<dominio>` se migran junto con alertas, ACK y mutes.
- Con el módulo apagado no se emiten alertas nuevas ni recuperaciones. El cierre administrativo queda auditado y no se presenta como recuperación técnica.
- `--web-health` aplica las transiciones de alerta antes de persistir. El lock de respaldo ya no reutiliza `STATE_LOCK`.

## CLI

```bash
nova --web-health
nova --web-health-status
nova --web-health-domain ejemplo.com
nova --web-health-incidents
nova --web-health-history
nova --web-health-discover
nova --web-health-wordpress
nova --web-health-test
nova --web-health-report
nova --web-health-rules
nova --web-health-dry-run
nova --web-health-close ID --web-health-close-reason "motivo"
```

## Activar un piloto, de forma reversible

1. No publicar esta versión en OCC hasta autorización.
2. En un solo servidor, instalar el fichero y dejar `web_health_enabled: false`.
3. Ejecutar `nova --web-health-test` y `nova --web-health-dry-run`.
4. Activar `web_health_enabled: true` solo en ese piloto y medir duración y alertas.
5. Para volver atrás, restaurar `obenus-nova-1.4.1.py` o la copia `obenus-nova.py.bak-*` y dejar el módulo apagado.

## Pruebas

```bash
NOVA_AGENT=obenus-nova-1.5.2.py python3 tests/Pruebas_auditoria_Nova.py
NOVA_1_5_1=obenus-nova-1.5.2.py python3 tests/Pruebas_adicionales_Nova_1.5.1.py
NOVA_AGENT=obenus-nova-1.5.2.py python3 tests/Pruebas_extra_Nova_1.5.2.py
python3 -m unittest tests.test_nova_151 tests.test_nova_150 tests.test_nova_141
```

Los scripts originales de la auditoría no estaban en el adjunto. Las suites de 24 y 20 pruebas son reconstrucciones. En la de recuperación, la aserción se ajustó para exigir una alerta y una sola recuperación: el ciclo correcto produce ambos avisos.

## Limitaciones no verificadas

- No hay intérprete Python 3.6 en este entorno. Se comprobó la sintaxis 3.6 y la ejecución en 3.12.
- No se ejecutó contra Plesk real, cron bajo carga, Telegram real, OCC en vivo ni los cinco servidores de destino.
- La auditoría WordPress sigue siendo parcial: no inventaría versiones, plugins activos ni actualizaciones.
- Journald, Docker y la atribución fina de pool PHP-FPM no están cubiertos de punta a punta.
- `connect_ms` y `tls_ms` siguen sin medirse en un socket separado.
- Con 120 dominios y sondas lentas, el presupuesto de 0,2 s cubrió solo 12 endpoints. El resto queda para ciclos posteriores.
- Los hilos de sonda que superan el presupuesto son daemon: el ciclo vuelve, pero el hilo puede terminar después.
