# Changelog

Todos los cambios notables de este proyecto serán documentados en este archivo.

El formato está basado en [Keep a Changelog](https://keepachangelog.com/es-ES/1.0.0/) y este proyecto se adhiere vagamente al [Versionado Semántico](https://semver.org/lang/es/).

## [1.1.0] - 2026-12-19

### Added
- OCC muestra Web Health por servidor: cobertura, disponibilidad, dominios observados, incidencias, historial y opciones del módulo. Guardar opciones solo cambia ese servidor.
- OCC elige la última versión estable de las apps de contenedor aunque cambie el número mayor, y el aviso de actualización realizada pide revisión cuando el salto es de major. El retardo configurado se mantiene.
- El mantenimiento semanal elimina imágenes Docker sin uso y la caché de construcción. Conserva contenedores y volúmenes.
- Las jaulas Fail2Ban que bloqueaban 24 horas pasan a 7 días. La base de Fail2Ban conserva esos bloqueos 14 días. Ver `docs/FAIL2BAN-WEB.md`.
- NOVA **1.5.15**: una incidencia de registro se cierra cuando el error deja de repetirse en lecturas completas. En Hestia, el AH02454 del socket PHP desactivado del host por defecto no se alerta como handler roto. Ver `docs/NOVA-1.5.15.md`.
- NOVA **1.5.14**: si un dominio desaparece de Plesk, sus incidencias web se cierran sin presentarlas como recuperación. Una web ligada a un contenedor recién arrancado espera unos minutos antes de alertar por conexión rechazada o 502. `upstream_timeout` se cierra cuando la portada vuelve a responder. Aplicado en los siete servidores. Ver `docs/NOVA-1.5.14.md`.
- NOVA **1.5.13**: `multi_domain` espera las mismas rondas HTTP seguidas que el fallo de un solo dominio. `global_stack` sigue abriéndose en la primera ronda cuando hay evidencia del servicio. Aplicado en los siete servidores. Ver `docs/NOVA-1.5.13.md`.
- Informe diario de seguridad: las IP de los servidores activos no cuentan como acceso inesperado, y un día sin registro de Fail2Ban no se trata como defensa caída.
- NOVA **1.5.10**: estabilización previa al piloto. El ACK y el mute WAF sobreviven al persistido en el identificador correlacionado, y un fallo de cualquier dominio afectado cancela la recuperación pendiente de `multi_domain` y `global_stack`. Aplicado solo en ProBetaX. OCC retiene la flota 24 horas. Ver `docs/NOVA-1.5.10.md`.
- NOVA **1.5.9**: corrige los bloqueos de la auditoría de 1.5.8. S3 no toca el estado web, una muestra HTTP fallida cancela la recuperación pendiente, la correlación WAF conserva alerta y ACK, y el lector no pierde el registro siguiente ni la cola de rotación. No desplegado. Ver `docs/NOVA-1.5.9.md`.
- NOVA **1.5.8**: estabilización de Web Health tras la auditoría de 1.5.7. El CLI web no toca alertas de host, las recuperaciones exigen lectura completa, los tokens no quedan en claves de estado y la rotación conserva la cola pendiente. No desplegado. Ver `docs/NOVA-1.5.8.md`.
- NOVA **1.5.7**: piloto en ProBetaX. El 403 esperado de `non.probetax.es` deja de alertar, `Primary script unknown` no se trata como caída de PHP, los avisos PHP usan la hora local y la ventana real, y una incidencia de avisos se recupera cuando baja del umbral. Aplicado solo en ProBetaX. Ver `docs/NOVA-1.5.7.md`.
- NOVA **1.5.3**: el piloto en ProBetaX detectó que el ciclo no podía guardar el estado por regex compilados, y que `STARTTLS` de correo se alertaba como fallo TLS web. Corregido. Aplicado solo en ProBetaX.
- NOVA **1.5.2**: segunda corrección de Web Health. Una definición por función, outbox de recuperación, estado por URL, TLS independiente, lectura continua de logs y módulo desactivado por defecto. Ver `docs/NOVA-1.5.2.md` e informe `docs/NOVA-1.5.2-INFORME.md`. No desplegado.
- NOVA **1.5.1**: correcciones de la auditoría de Web Health. Recuperación solo con sondas nuevas, logs sin pérdida ni symlinks, sanitización, access_log estructurado, presupuesto real y módulo desactivado por defecto. Ver `docs/NOVA-1.5.1.md` e informe `docs/NOVA-1.5.1-INFORME.md`. No desplegado.
- NOVA **1.5.0**: módulo **Web Health Monitor** (descubrimiento Plesk, HTTP local, logs incrementales, diagnóstico en español, correlación, Telegram e informe). Solo lectura; no elimina checks anteriores. Ver `docs/NOVA-1.5.0.md`.
- Módulo **NOVA**: instalación, actualización, migración y supervisión centralizada del agente `obenus-nova.py`.
- UI `/nova`, panel NOVA en ficha de servidor, configuración Telegram cifrada y umbrales.
- Jobs BullMQ `nova-*`, modelos Prisma `NovaAgent` / `NovaOperation`, documentación `docs/NOVA.md`.

### Fixed
- Rutinas programadas multi-servidor: BullMQ ya no sobrescribe crons iguales entre nodos (`jobId` por servidor).

### Added (histórico)
- Documentación inicial del proyecto (README.md, architecture).
- Inicio de la Fase 1: Planificación y visión técnica completada.
- Fase 2: Instanciado proyecto Next.js 14, Tailwind, Prisma.
