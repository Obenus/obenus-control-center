# Fail2Ban web — sondas y ataques

Reglas para bloquear 7 días a una IP que repite sondeos web. Se instalaron primero en ProBetaX y se pueden copiar a otro servidor Linux con Fail2Ban.

Hay dos jaulas:

| Jaula | Qué cuenta | Umbral | Bloqueo |
| --- | --- | --- | --- |
| `obenus-web-probe` | Muchos 404, o HTTP 500 en PHP y rutas de WordPress | 15 fallos en 10 minutos | 7 días |
| `obenus-web-attack` | Sondas concretas: `?author=`, `.env`, `.git`, PHPUnit y similares | 8 fallos en 10 minutos | 7 días |

El bloqueo actúa solo en los puertos 80 y 443.

## Antes de copiarlas

1. El registro de acceso tiene que mostrar la IP real del visitante. El formato esperado es el combinado de Apache o el `plesklog` de Plesk:

```text
203.0.113.10 - - [20/Dec/2026:03:00:01 +0100] "GET /.env HTTP/1.1" 404 100 "-" "Mozilla/5.0"
```

2. Si el sitio está detrás de Cloudflare, nginx u otro proxy y el registro guarda la IP del proxy, no actives estas jaulas hasta que el registro tenga la IP del cliente. Si no, el bloqueo cae sobre el proxy.
3. En Fail2Ban 1.1.1 el patrón de fecha que funciona es `\[.*?\]`. `\[^\]]+\]` no coincide con estas líneas.
4. En un filtro de Fail2Ban, un `%` literal se escribe `%%`. Si no, Fail2Ban no carga el filtro.
5. Sustituye las rutas de registro, la IP del propio servidor y la IP de monitorización. No copies las IP de ProBetaX a otro servidor.
6. El bloqueo dura 7 días (`bantime = 604800`). En `/etc/fail2ban/fail2ban.local`, `dbpurgeage` tiene que ser mayor que ese bloqueo, por ejemplo `14d`. Si no, un reinicio de Fail2Ban puede olvidar un bloqueo que aún no ha terminado.

## Qué no bloquean

- La página pública de WordPress `/author/nombre/`.
- `wp-login.php` con respuesta normal. Los fallos de login los cubre la jaula de WordPress del panel, si existe.
- `xmlrpc.php` con respuesta 200 o 405. Jetpack y otras aplicaciones lo usan.
- CSS, JS e imágenes de plugins que responden 200.
- `favicon.ico`, `robots.txt`, `apple-touch-icon` y `/.well-known/`.
- Googlebot, bingbot, DuckDuckBot, YandexBot y el agente `obenus-nova-webhealth`.

`/?author=1` sí cuenta, también cuando WordPress responde 301, 404 o 500. Un visitante aislado no llega al umbral. Un escáner que prueba `author=0`, `author=1`, `author=2` sí.

## Archivos

### `/etc/fail2ban/filter.d/obenus-web-probe.conf`

```ini
[Definition]
failregex = ^<HOST> \S+ \S+ \[.*?\] "(GET|POST|HEAD|PUT|PATCH) \S+ HTTP/[^"]+" 404
            ^<HOST> \S+ \S+ \[.*?\] "(GET|POST|HEAD) \S*\.php(?:\?\S*)? HTTP/[^"]+" 500
            ^<HOST> \S+ \S+ \[.*?\] "(GET|POST|HEAD) /(wp-admin|wp-content|wp-includes|xmlrpc\.php)\S* HTTP/[^"]+" 500

ignoreregex = "(GET|HEAD) /(favicon\.ico|robots\.txt|apple-touch-icon[^ ]*|\.well-known/\S*) HTTP/
              (Googlebot|bingbot|DuckDuckBot|YandexBot|obenus-nova-webhealth)
```

### `/etc/fail2ban/jail.d/99-obenus-web-probe.local`

En Plesk:

```ini
[obenus-web-probe]
enabled  = true
filter   = obenus-web-probe
action   = iptables-multiport[name=obenus-web-probe, port="80,443", protocol=tcp]
logpath  = /var/www/vhosts/system/*/logs/access_log
           /var/www/vhosts/system/*/logs/access_ssl_log
findtime = 600
maxretry = 15
bantime  = 604800
```

En Apache genérico, cambia `logpath` por `/var/log/apache2/access.log` y `/var/log/apache2/other_vhosts_access.log`. En nginx, por `/var/log/nginx/access.log`. Usa solo los archivos que existan y que tengan el formato de arriba.

En Plesk, `access_log` y `access_ssl_log` a veces están vacíos y el tráfico vivo queda en `proxy_access_log` y `proxy_access_ssl_log`. Mira cuál tiene líneas recientes. No pongas los dos si registran la misma petición: el umbral se alcanzaría a la mitad. Si el registro mezcla la IP del proxy con la IP del visitante, ignora los rangos privados y no actives la jaula cuando casi todas las líneas son del proxy.

### `/etc/fail2ban/filter.d/obenus-web-attack.conf`

```ini
[Definition]
failregex = ^<HOST> \S+ \S+ \[.*?\] "(GET|POST|HEAD) /\S*\?[^"]*author=[^"]* HTTP/[^"]+" \d{3}
            ^<HOST> \S+ \S+ \[.*?\] "(GET|HEAD) /\S*(?:wp-json/wp/v2/users|rest_route=/wp/v2/users)\S* HTTP/[^"]+" \d{3}
            ^<HOST> \S+ \S+ \[.*?\] "(GET|POST|HEAD) /\S*(?:\.env|\.git(?:/|$)|\.aws/|\.svn/|\.docker/|wp-config\.php(?:\.|~)|/\.git-credentials|/credentials\.json)[^"]* HTTP/[^"]+" \d{3}
            ^<HOST> \S+ \S+ \[.*?\] "(GET|POST|HEAD) /\S*(?:phpunit|eval-stdin\.php|phpinfo|/cgi-bin/|HNAP1|boaform)[^"]* HTTP/[^"]+" (?:400|401|403|404|405|500)
            ^<HOST> \S+ \S+ \[.*?\] "(GET|POST|HEAD) /\S*(?:\.\./|\.\.%%2[fF]|etc/passwd|/proc/self/)[^"]* HTTP/[^"]+" \d{3}
            ^<HOST> \S+ \S+ \[.*?\] "(GET|POST|HEAD) /\S*(?:wp_filemanager|hellopress|alfa\.php|wso\.php|shell\.php|filemanager\.php)[^"]* HTTP/[^"]+" (?:400|401|403|404|500)
            ^<HOST> \S+ \S+ \[.*?\] "(GET|HEAD) /\S*(?:\.sql(?:\.gz)?|debug\.log|wp-admin/install\.php|wlwmanifest\.xml)[^"]* HTTP/[^"]+" (?:400|401|403|404|500)
            ^<HOST> \S+ \S+ \[.*?\] "(GET|HEAD) /\S*(?:/actuator|/telescope/|/_profiler|/_ignition|/phpmyadmin|/adminer)[^"]* HTTP/[^"]+" (?:400|401|403|404|500)

ignoreregex = (Googlebot|bingbot|DuckDuckBot|YandexBot|obenus-nova-webhealth)
```

Esas líneas cubren:

- enumeración de usuarios con `?author=` y `/wp-json/wp/v2/users`
- `.env`, `.git`, `.aws`, `.svn`, `.docker`, copias de `wp-config.php` y ficheros de credenciales
- PHPUnit, `eval-stdin.php`, `phpinfo`, `cgi-bin`, `HNAP1` y `boaform`
- path traversal y lectura de `/etc/passwd`
- nombres habituales de puerta trasera PHP
- volcados `.sql`, `debug.log`, `wp-admin/install.php` y `wlwmanifest.xml`
- `actuator`, Telescope, profiler, phpMyAdmin y Adminer

### `/etc/fail2ban/jail.d/99-obenus-web-attack.local`

```ini
[obenus-web-attack]
enabled  = true
filter   = obenus-web-attack
action   = iptables-multiport[name=obenus-web-attack, port="80,443", protocol=tcp]
logpath  = /var/www/vhosts/system/*/logs/access_log
           /var/www/vhosts/system/*/logs/access_ssl_log
findtime = 600
maxretry = 8
bantime  = 604800
ignoreip = 127.0.0.0/8 ::1 IP_DEL_SERVIDOR IP_DE_MONITORIZACION
```

Añade en `ignoreip` cualquier IP propia que no deba bloquearse: oficina, copias, otro servidor de la flota.

Si el registro muestra IP de Cloudflare porque el proxy no se ha corregido, no uses esta jaula. La lista pública de Cloudflare está en `https://www.cloudflare.com/ips-v4`. Esa lista cubre el proxy naranja. No cubre todas las salidas de Cloudflare, por ejemplo `104.28.0.0/16`, que aparece en WARP y en algunos escaneos. Ignorar un rango de salida compartido evita bloquear a visitantes que salen por esa red, y también deja pasar al escáner que use la misma salida.

## Instalación

```bash
install -m 644 obenus-web-probe.conf /etc/fail2ban/filter.d/obenus-web-probe.conf
install -m 644 obenus-web-attack.conf /etc/fail2ban/filter.d/obenus-web-attack.conf
install -m 644 99-obenus-web-probe.local /etc/fail2ban/jail.d/99-obenus-web-probe.local
install -m 644 99-obenus-web-attack.local /etc/fail2ban/jail.d/99-obenus-web-attack.local
```

Antes de recargar, prueba los filtros con un archivo temporal. No escribas estas líneas en los `access_log` reales.

```bash
fail2ban-regex /ruta/muestra.log /etc/fail2ban/filter.d/obenus-web-probe.conf
fail2ban-regex /ruta/muestra.log /etc/fail2ban/filter.d/obenus-web-attack.conf
fail2ban-client reload
fail2ban-client status obenus-web-probe
fail2ban-client status obenus-web-attack
```

La muestra debe incluir un `/?author=1`, un `/.env` y un `/author/nombre/`. Las dos primeras tienen que coincidir en `obenus-web-attack`. `/author/nombre/`, `/wp-login.php` con 200 y un CSS de plugin con 200 no deben coincidir.

Para quitar un bloqueo:

```bash
fail2ban-client set obenus-web-probe unbanip 203.0.113.10
fail2ban-client set obenus-web-attack unbanip 203.0.113.10
```

## Comprobación después de activar

```bash
fail2ban-client status
fail2ban-client get obenus-web-probe logpath
fail2ban-client get obenus-web-attack ignoreip
```

Revisa que la jaula lee los registros de los dominios y que `ignoreip` contiene la IP del servidor y la de monitorización. Un pico de `Total failed` sin bloqueos nuevos es normal: hace falta llegar al umbral dentro de la ventana de 10 minutos.
