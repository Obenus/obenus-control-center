# NOVA 1.5.15 — cierre de incidencias de registro

Artefacto: `obenus-nova.py`.
SHA-256: `fd47778e6dc02b557db17bcf52470c7c085837b16f4c744b424594ea07ccfabc`.

## Incidencias de registro

Una incidencia abierta por el registro, como `php_fatal`, `php_memory`, `ah01071` o `ah02454`, se cierra cuando el error ya no aparece en la ventana y hay lecturas completas seguidas.

En un dominio, la portada también tiene que responder. En `_global` basta la lectura completa sin el error.

Si la lectura del registro no está completa, la incidencia sigue abierta.

## Hestia

En Hestia, una petición PHP que no cae en el handler de un sitio usa `/run/php/hestia-php-disabled.sock`. Ese socket no existe a propósito, para no servir el código fuente.

Si todas las líneas `AH02454` de `_global` apuntan a ese socket, Nova no abre incidencia. Un `AH02454` de un dominio concreto sigue alertando.

## Pruebas

`tests/Pruebas_recuperacion_Nova_1.5.15.py`
