#!/usr/bin/env python3
"""Obenus NOVA universal agent. Python 3.6+, Linux with system cron.

External hooks (checks.d): place executables in /etc/obenus-monitor/checks.d/
  exit 0 = OK; nonzero = alert; first stdout line = message. Timeout: checks_d_timeout.
Optional nova.json keys: http_checks[], file_backups[], checks_d_timeout,
  cpu_warn_pct/cpu_crit_pct (+ *_seconds), service_cpu_*, php_fpm_monitor_enabled,
  private_tmp_*, tmp_dirs_*, temp_log_*, systemd_failed_*.
PHP-FPM occupancy requires pm.status_path + FastCGI (cgi-fcgi or built-in client).
file_backups: require_sha256 = presence of .sha256 manifest; verify_sha256 = hash check.
1.4.0 P0: PrivateTmp, /tmp+/var/tmp, systemd failed enriquecido, logs temp, sección
  SEGURIDAD Y SALUD, symlink /usr/local/bin/nova.
1.4.1: fix utcnow; --repair-private-tmp (dry-run / --apply). El cron --run NUNCA repara.
1.5.0: Web Health Monitor (Plesk, HTTP local, logs incrementales, diagnóstico ES).
  Solo lectura. Desactivable con web_health_enabled. No elimina checks previos.
1.5.1: correcciones de auditoría Web Health (recuperación verificada, logs seguros,
  sanitización, access_log, presupuesto, correlación). Por defecto desactivado.
1.5.2: una sola definición por función; outbox de recuperación, estado por URL,
  TLS independiente, correlación y lectura continua de logs. Por defecto desactivado.
1.5.3: el buffer de eventos Web Health ya no guarda regex compilados; el ciclo
  puede persistir el estado. Por defecto desactivado.
1.5.4: un 403 esperado no alerta; AH01071 por script inexistente y avisos PHP
  no se tratan como caída. Por defecto desactivado.
1.5.5: el contador de una incidencia activa refleja la ventana actual, no un
  acumulado inflado. Por defecto desactivado.
1.5.6: las horas de Apache se leen en la zona local y los avisos PHP se recuperan
  cuando la ventana real baja del umbral. Por defecto desactivado.
1.5.7: la ventana de avisos PHP se recalcula con las horas ya corregidas.
  Por defecto desactivado.
1.5.8: estabilización de Web Health. El CLI web no toca alertas de host, las
  recuperaciones exigen lectura completa, los tokens no quedan en claves de
  estado y la rotación no pierde la cola pendiente. Por defecto desactivado.
1.5.9: S3 no migra ni crea el estado web, una muestra HTTP fallida cancela la
  recuperación pendiente, la correlación WAF conserva alerta y ACK, y el lector
  respeta el primer delimitador y la cola de inodos rotados. Por defecto desactivado.
1.5.10: los alias WAF se aplican bajo el bloqueo de persistencia sin resucitar
  ACK o mute retirados, y un fallo de cualquier dominio afectado cancela la
  recuperación pendiente de multi_domain y global_stack. Por defecto desactivado.
1.5.11: una línea de cron o un nombre de script con «tls» ya no abre una
  incidencia de certificado. La incidencia TLS de _global se cierra cuando el
  registro deja de mostrar un fallo real. Por defecto desactivado.
1.5.12: un sondeo automatizado se anuncia en Telegram como ATAQUE, con el tipo
  de sonda y la IP. Un ciclo interno de Apache se cierra cuando el error no se
  repite y la portada responde. Por defecto desactivado.
1.5.13: multi_domain espera las mismas rondas HTTP seguidas que un fallo de un
  solo dominio. global_stack sigue abriéndose en la primera ronda si hay
  evidencia del servicio. Por defecto desactivado.
1.5.14: si un dominio desaparece de Plesk, sus incidencias web se cierran sin
  presentarlas como recuperación. Una web ligada a un contenedor recién
  arrancado espera unos minutos antes de alertar. upstream_timeout se cierra
  cuando la portada vuelve a responder. Por defecto desactivado.
1.5.15: una incidencia de registro se cierra cuando el error deja de repetirse
  en una lectura completa. En Hestia, AH02454 del socket PHP desactivado del
  host por defecto no se trata como un handler roto. Por defecto desactivado.
"""
import argparse
import calendar
import base64
import zlib
import concurrent.futures
import datetime
import fcntl
import glob
import http.client
import hashlib
import getpass
import html
import json
import os
import re
import shutil
import socket
import ssl
import stat
import subprocess
import sys
import tempfile
import threading
import time
import urllib.parse
import urllib.request
import urllib.error
from pathlib import Path

VERSION = '1.5.15'
TARGET = Path('/usr/local/sbin/obenus-nova.py')
CONFIG = Path('/etc/obenus-monitor/nova.json')
LEGACY_CONFIG = Path('/etc/obenus-monitor/telegram.json')
STATE = Path('/var/lib/obenus-monitor/nova-state.json')
STATE_LOCK = Path('/run/obenus-nova-state.lock')
LOG = Path('/var/log/obenus-monitor/nova.log')
CRON = Path('/etc/cron.d/obenus-nova')
CHECKS_DIR = Path('/etc/obenus-monitor/checks.d')
NOVA_LINK = Path('/usr/local/bin/nova')
# Legacy cron.d basenames (exact or basename.<suffix>). Never touch infra/backups/monitoring.
LEGACY_CRON_BASES = ('obenus-alertas', 'obenus-monitor', 'nova-s3-monitor')
LEGACY_CRON_PROTECT_PREFIXES = ('obenus-nova', 'obenus-infra-', 'obenus-backups', 'obenus-monitoring')

HOST = socket.gethostname()

# PrivateTmp truthy values across systemd versions (yes/true/disconnected).
_PRIVATE_TMP_TRUE = frozenset({'yes', 'true', '1', 'on', 'disconnected'})
_TEMP_LOG_PATTERNS = (
    re.compile(r'unable to create temporary file', re.I),
    re.compile(r'file upload error.*temporary file', re.I),
    re.compile(r"POST data can't be buffered", re.I),
    re.compile(r'temp file creation failed', re.I),
    re.compile(r'temporary file.*(no such file|permission denied)', re.I),
    re.compile(r'(no such file or directory|permission denied).*(/tmp|/var/tmp|temporary)', re.I),
)
_TEMP_LOG_FILE_CANDIDATES = (
    '/var/log/httpd/error_log',
    '/var/log/apache2/error.log',
    '/var/log/nginx/error.log',
    '/var/log/php-fpm/error.log',
    '/var/log/php*-fpm.log',
    '/var/log/maillog',
    '/var/log/mail.log',
    '/var/log/dovecot.log',
    '/var/log/roundcubemail/errors.log',
    '/var/log/roundcube/errors.log',
)


def local_now(cfg):
    """Now in configured timezone (report_timezone), else naive local."""
    name = str(cfg.get('report_timezone') or cfg.get('timezone') or '').strip()
    if name:
        try:
            from zoneinfo import ZoneInfo
            return datetime.datetime.now(ZoneInfo(name))
        except Exception:
            try:
                if not name.startswith('/') and '..' not in name.split('/') and Path('/usr/share/zoneinfo', name).is_file():
                    env = dict(os.environ, TZ=name)
                    value = subprocess.check_output(['date', '+%Y-%m-%dT%H:%M:%S'],
                        env=env, universal_newlines=True, timeout=3, stderr=subprocess.DEVNULL)
                    return datetime.datetime.strptime(value.strip(), '%Y-%m-%dT%H:%M:%S')
            except Exception:
                pass
    return datetime.datetime.now()


def in_maintenance(cfg, when=None):
    """True during configured maintenance windows (mute Telegram noise)."""
    maint = cfg.get('maintenance') or {}
    if not maint or not maint.get('enabled'):
        hours = cfg.get('mute_hours')
        if isinstance(hours, list) and hours:
            h = (when or local_now(cfg)).hour
            return h in [int(x) for x in hours]
        return False
    now = when or local_now({**cfg, 'report_timezone': maint.get('timezone') or cfg.get('report_timezone')})
    weekday = now.weekday()  # 0=Mon
    hm = now.hour * 60 + now.minute
    for win in maint.get('windows') or []:
        days = win.get('days')
        if days is not None and weekday not in [int(d) for d in days]:
            continue
        try:
            sh, sm = [int(x) for x in str(win.get('start', '00:00')).split(':')[:2]]
            eh, em = [int(x) for x in str(win.get('end', '00:00')).split(':')[:2]]
        except (TypeError, ValueError):
            continue
        start, end = sh * 60 + sm, eh * 60 + em
        if start == end:
            continue
        if start < end:
            if start <= hm < end:
                return True
        else:
            # overnight window
            if hm >= start or hm < end:
                return True
    return False


def mute_until(state, key):
    mutes = state.get('mutes') or {}
    raw = mutes.get(key)
    if raw is None:
        return 0
    try:
        if isinstance(raw, (int, float)):
            return float(raw)
        if isinstance(raw, dict):
            return float(raw.get('until') or 0)
        # ISO
        for pattern in ('%Y-%m-%dT%H:%M:%S.%f', '%Y-%m-%dT%H:%M:%S'):
            try:
                return datetime.datetime.strptime(str(raw)[:26], pattern).timestamp()
            except ValueError:
                pass
    except (TypeError, ValueError):
        return 0
    return 0


def is_muted(state, key, now=None):
    until = mute_until(state, key)
    return until > (now or time.time())


def prune_mutes(state, now=None):
    now = now or time.time()
    mutes = state.get('mutes') or {}
    state['mutes'] = {k: v for k, v in mutes.items() if mute_until({'mutes': {k: v}}, k) > now}


def should_ignore_docker_name(name, cfg):
    patterns = cfg.get('docker_ignore_name_patterns')
    if patterns is None:
        patterns = ['-init', '_init-', 'migrate', 'oneshot']
    low = name.lower()
    return any(str(p).lower() in low for p in patterns if str(p).strip())


def docker_restart_policy(name):
    rc, output = command([
        'docker', 'inspect', '-f',
        '{{.HostConfig.RestartPolicy.Name}}', name
    ], 8)
    if rc != 0:
        return ''
    return (output or '').strip().lower()


def is_legacy_cron_name(name):
    """True only for known legacy monitor crons; never infra/backups/monitoring/nova."""
    if not name or name.startswith('.') or name.endswith('~'):
        return False
    for prefix in LEGACY_CRON_PROTECT_PREFIXES:
        if name == prefix.rstrip('-') or name.startswith(prefix):
            return False
    for base in LEGACY_CRON_BASES:
        if name == base or name.startswith(base + '.'):
            # Avoid matching obenus-monitoring via obenus-monitor*
            if base == 'obenus-monitor' and name.startswith('obenus-monitoring'):
                return False
            return True
    return False


def safe_check_name(raw):
    name = re.sub(r'[^A-Za-z0-9_.-]+', '_', str(raw or '').strip())[:64]
    return name or 'unnamed'


def _lstat_secure(path, require_uid=0):
    """lstat path: reject symlinks, wrong owner, group/other writable. Returns (ok, reason, st)."""
    try:
        st = os.lstat(str(path))
    except OSError:
        return False, 'missing', None
    if stat.S_ISLNK(st.st_mode):
        return False, 'symlink', st
    if st.st_uid != require_uid:
        return False, 'not_root', st
    if st.st_mode & (stat.S_IWGRP | stat.S_IWOTH):
        return False, 'writable', st
    return True, None, st


def validate_path_to_root(path, require_uid=0):
    """Validate original path and every component up to '/' via lstat (no follow)."""
    abspath = os.path.abspath(str(path))
    components = []
    cur = abspath
    while True:
        components.append(cur)
        parent = os.path.dirname(cur)
        if parent == cur:
            break
        cur = parent
    # Walk from / downward so we fail on the first bad component.
    for comp in reversed(components):
        ok, reason, _st = _lstat_secure(comp, require_uid=require_uid)
        if not ok:
            return False, '{}:{}'.format(reason, comp)
    return True, None


def _path_is_secure_root_owned(path, require_uid=0):
    """True if path exists, is not a symlink, owned by require_uid, not group/world-writable."""
    ok, _reason, _st = _lstat_secure(path, require_uid=require_uid)
    return ok


def validate_checks_d_hook(hook, checks_dir=None, require_uid=0):
    """Reject unsafe hooks before executing as root. Returns (ok, reason).

    Validates the original checks.d path and all parents to '/' with lstat
    (symlinks, non-root owner, group/other write → reject).
    """
    base = Path(checks_dir or CHECKS_DIR)
    try:
        hook = Path(hook)
        # Original checks.d path (before resolve) must be a secure tree to /
        ok, reason = validate_path_to_root(base, require_uid=require_uid)
        if not ok:
            return False, 'checks_d_' + (reason or 'inseguro')
        if hook.is_symlink() or os.path.islink(str(hook)):
            return False, 'symlink'
        ok, reason, _st = _lstat_secure(hook, require_uid=require_uid)
        if not ok:
            return False, reason or 'hook_inseguro'
        # Ensure hook stays under checks.d without escaping via .. after abspath
        hook_abs = os.path.abspath(str(hook))
        base_abs = os.path.abspath(str(base))
        if not (hook_abs == base_abs or hook_abs.startswith(base_abs + os.sep)):
            return False, 'outside_checks_d'
        # Every component from hook up to checks.d (already covered to / above for base;
        # re-check hook→base for clarity on relative layouts)
        ok, reason = validate_path_to_root(hook_abs, require_uid=require_uid)
        if not ok:
            return False, reason or 'ruta_insegura'
        if not stat.S_ISREG(_st.st_mode):
            return False, 'no_file'
        if not os.access(hook_abs, os.X_OK):
            return False, 'no_ejecutable'
    except OSError as exc:
        return False, type(exc).__name__
    return True, None


def run_checks_d(cfg, problem, details):
    """
    External hooks: executable files in /etc/obenus-monitor/checks.d/ (sorted by name).
    Convention:
      - exit 0 = OK
      - exit != 0 = problem; first line of stdout (else stderr) is the alert message
      - timeout controlled by checks_d_timeout (default 20s)
    Alert keys: checkd_<filename>
    As root: reject symlinks and paths not exclusively controlled by root.
    """
    timeout = int(cfg.get('checks_d_timeout', 20))
    if timeout < 1:
        timeout = 1
    if timeout > 120:
        timeout = 120
    if not CHECKS_DIR.is_dir():
        details['checks_d'] = '0 hooks'
        return 0
    hooks = sorted(
        p for p in CHECKS_DIR.iterdir()
        if (p.is_file() or p.is_symlink()) and not p.name.startswith('.')
    )
    ran = 0
    skipped = 0
    for hook in hooks:
        key = 'checkd_' + safe_check_name(hook.name)
        ok, reason = validate_checks_d_hook(hook, CHECKS_DIR)
        if not ok:
            skipped += 1
            problem(key, 'Hook {} rechazado ({})'.format(hook.name, reason), 2)
            report_line('HOOK rechazado {}: {}'.format(hook.name, reason))
            continue
        if not os.access(str(hook), os.X_OK):
            continue
        ran += 1
        try:
            p = subprocess.run(
                [str(hook.resolve())],
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                universal_newlines=True,
                timeout=timeout,
            )
            out = (p.stdout or '').strip()
            err = (p.stderr or '').strip()
            first = (out.splitlines() or err.splitlines() or ['check failed']).pop(0)[:240]
            if p.returncode != 0:
                problem(key, 'Hook {}: {}'.format(hook.name, first), 2)
        except subprocess.TimeoutExpired:
            problem(key, 'Hook {} timeout ({}s)'.format(hook.name, timeout), 2)
        except OSError as exc:
            problem(key, 'Hook {} error: {}'.format(hook.name, type(exc).__name__), 2)
    details['checks_d'] = '{} hooks ({} ok-path{})'.format(
        ran, ran, '' if not skipped else ', {} rechazados'.format(skipped)
    )
    return ran


def run_http_checks(cfg, problem, details):
    """Configurable local/remote HTTP healthchecks from cfg['http_checks']."""
    checks = cfg.get('http_checks') or []
    if not isinstance(checks, list):
        details['http_checks'] = 'config inválida'
        return
    ok = 0
    bad = 0
    summaries = []
    for entry in checks[:50]:
        if not isinstance(entry, dict):
            continue
        name = safe_check_name(entry.get('name') or 'http')
        url = str(entry.get('url') or '').strip()
        if not url or not (url.startswith('http://') or url.startswith('https://')):
            continue
        expect = entry.get('expect') or [200]
        if not isinstance(expect, list):
            expect = [200]
        expect_codes = set()
        for code in expect:
            try:
                expect_codes.add(int(code))
            except (TypeError, ValueError):
                pass
        if not expect_codes:
            expect_codes = {200}
        try:
            timeout = float(entry.get('timeout', 8))
        except (TypeError, ValueError):
            timeout = 8.0
        timeout = max(1.0, min(timeout, 60.0))
        status = None
        err = None
        try:
            req = urllib.request.Request(url, headers={'User-Agent': 'obenus-nova/' + VERSION})
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                status = getattr(resp, 'status', None) or resp.getcode()
                resp.read(256)
        except urllib.error.HTTPError as exc:
            status = exc.code
            err = 'HTTP {}'.format(exc.code)
        except Exception as exc:
            err = type(exc).__name__
        key = 'http_' + name
        if status is not None and int(status) in expect_codes:
            ok += 1
            summaries.append('{}:{}'.format(name, status))
        else:
            bad += 1
            msg = 'HTTP {} falló: {}'.format(name, err or ('código {}'.format(status)))
            problem(key, msg, 2)
            summaries.append('{}:FAIL'.format(name))
    details['http_checks'] = '{} ok / {} fail ({})'.format(
        ok, bad, ', '.join(summaries[:8]) if summaries else 'ninguno')


def _newest_matching(glob_pat):
    import glob as _glob
    matches = []
    for item in _glob.glob(str(glob_pat)):
        try:
            p = Path(item)
            if p.is_file():
                matches.append(p)
        except OSError:
            continue
    if not matches:
        return None
    return max(matches, key=lambda p: p.stat().st_mtime)


def _find_sha256_manifest(latest):
    sha_side = Path(str(latest) + '.sha256')
    sha_alt = latest.with_suffix(latest.suffix + '.sha256')
    if sha_side.is_file():
        return sha_side
    if sha_alt.is_file():
        return sha_alt
    return None


def _parse_sha256_manifest(path):
    """Return expected hex digest or None if manifest unreadable/invalid."""
    try:
        text = Path(path).read_text(errors='replace').strip()
    except OSError:
        return None
    if not text:
        return None
    # Formats: "<hex>  <filename>" or "<hex>"
    first = text.splitlines()[0].strip().split()
    if not first:
        return None
    digest = first[0].lower()
    if not re.match(r'^[0-9a-f]{64}$', digest):
        return None
    return digest


def _file_identity(st):
    """Stable identity: device, inode, size, mtime/ctime in nanoseconds."""
    mtime_ns = getattr(st, 'st_mtime_ns', int(st.st_mtime * 1000000000))
    ctime_ns = getattr(st, 'st_ctime_ns', int(getattr(st, 'st_ctime', st.st_mtime) * 1000000000))
    return '{}:{}:{}:{}:{}'.format(st.st_dev, st.st_ino, st.st_size, mtime_ns, ctime_ns)


def _verify_file_sha256(latest, expected, state):
    """Verify hash; cache by dev/ino/size/mtime_ns/ctime_ns. Re-stat after read."""
    try:
        st_before = os.stat(str(latest))
    except OSError:
        return 'stat_error'
    cache_key = _file_identity(st_before)
    cache = state.setdefault('backup_sha_cache', {})
    hit = cache.get(cache_key)
    if isinstance(hit, dict) and hit.get('digest') == expected and hit.get('ok'):
        # Confirm file still matches identity
        try:
            st_check = os.stat(str(latest))
        except OSError:
            return 'stat_error'
        if _file_identity(st_check) != cache_key:
            cache.pop(cache_key, None)
        else:
            return 'ok'
    h = hashlib.sha256()
    try:
        with open(str(latest), 'rb') as fh:
            while True:
                chunk = fh.read(1024 * 1024)
                if not chunk:
                    break
                h.update(chunk)
    except OSError:
        return 'read_error'
    try:
        st_after = os.stat(str(latest))
    except OSError:
        return 'stat_error'
    if _file_identity(st_after) != cache_key:
        return 'changed'
    digest = h.hexdigest()
    ok = digest == expected
    cache[cache_key] = {'digest': expected, 'ok': ok, 'at': time.time()}
    if len(cache) > 40:
        for old in list(cache.keys())[:20]:
            cache.pop(old, None)
    return 'ok' if ok else 'mismatch'


def run_file_backups(cfg, problem, details, state=None):
    """Generic local (+ optional rclone) backup freshness checks.

    require_sha256: exige presencia del manifiesto .sha256 (compat 1.1.x).
    verify_sha256: calcula/verifica el hash (cached por size+mtime); distingue
      manifiesto ausente, inválido y hash incorrecto.
    rclone_remote: comprueba presencia del basename en el listado remoto (lsf),
      no descarga ni recalcula el remoto.
    """
    if state is None:
        state = {}
    entries = cfg.get('file_backups') or []
    if not isinstance(entries, list):
        details['file_backups'] = 'config inválida'
        return
    rows = []
    for entry in entries[:30]:
        if not isinstance(entry, dict):
            continue
        name = safe_check_name(entry.get('name') or 'backup')
        pattern = str(entry.get('glob') or '').strip()
        if not pattern:
            continue
        try:
            max_age = float(entry.get('max_age_hours', 30))
        except (TypeError, ValueError):
            max_age = 30.0
        require_sha = bool(entry.get('require_sha256'))
        verify_sha = bool(entry.get('verify_sha256'))
        rclone_remote = str(entry.get('rclone_remote') or '').strip()
        key = 'file_backup_' + name
        latest = _newest_matching(pattern)
        if latest is None:
            problem(key, 'Backup {}: sin ficheros ({})'.format(name, pattern), 2)
            rows.append('{}:missing'.format(name))
            continue
        age_h = (time.time() - latest.stat().st_mtime) / 3600.0
        if age_h > max_age:
            problem(
                key,
                'Backup {} antiguo: {:.1f} h (máx {:.0f} h, {})'.format(
                    name, age_h, max_age, latest.name),
                2,
            )
            rows.append('{}:{:.0f}h'.format(name, age_h))
        else:
            rows.append('{}:ok:{:.1f}h'.format(name, age_h))
        manifest = _find_sha256_manifest(latest)
        if require_sha or verify_sha:
            if manifest is None:
                problem(
                    key + '_sha',
                    'Backup {}: manifiesto .sha256 ausente junto a {}'.format(name, latest.name),
                    2,
                )
            elif verify_sha:
                expected = _parse_sha256_manifest(manifest)
                if expected is None:
                    problem(
                        key + '_sha',
                        'Backup {}: manifiesto .sha256 inválido ({})'.format(name, manifest.name),
                        2,
                    )
                else:
                    result = _verify_file_sha256(latest, expected, state)
                    if result == 'mismatch':
                        problem(
                            key + '_sha',
                            'Backup {}: hash SHA256 incorrecto ({})'.format(name, latest.name),
                            2,
                        )
                    elif result != 'ok':
                        problem(
                            key + '_sha',
                            'Backup {}: no se pudo verificar SHA256 ({})'.format(name, result),
                            2,
                        )
        if rclone_remote:
            if not shutil.which('rclone'):
                problem(key + '_rclone', 'Backup {}: rclone no instalado'.format(name), 2)
            else:
                # Presence in remote listing only (no download / no remote hash).
                rc, output = command(
                    ['rclone', 'lsf', rclone_remote, '--files-only'],
                    max(15, int(cfg.get('rclone_timeout', 45))),
                )
                if rc != 0:
                    problem(key + '_rclone', 'Backup {}: rclone lsf falló ({})'.format(name, rc), 2)
                else:
                    remote_files = [x.strip() for x in (output or '').splitlines() if x.strip()]
                    if not remote_files:
                        problem(
                            key + '_rclone',
                            'Backup {}: listado remoto vacío ({})'.format(name, rclone_remote),
                            2,
                        )
                    elif latest.name not in remote_files:
                        problem(
                            key + '_rclone',
                            'Backup {}: {} no aparece en el listado remoto'.format(name, latest.name),
                            2,
                        )
    details['file_backups'] = ', '.join(rows[:8]) if rows else 'ninguno'


def command(argv, timeout=12):
    try:
        p = subprocess.run(argv, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                           universal_newlines=True, timeout=timeout)
        return p.returncode, p.stdout
    except Exception as exc:
        return 99, type(exc).__name__


def read_json(path, default):
    try:
        return json.loads(path.read_text())
    except (OSError, ValueError):
        return default


def write_json(path, data, mode=0o600):
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix='.nova-', dir=str(path.parent))
    try:
        os.fchmod(fd, mode)
        with os.fdopen(fd, 'w') as f:
            json.dump(data, f, indent=2, ensure_ascii=False)
            f.write('\n')
        os.replace(tmp, str(path))
    finally:
        if os.path.exists(tmp):
            os.unlink(tmp)


def _state_lock_fd():
    """Open/create lock file for short critical sections (merge+write only)."""
    try:
        STATE_LOCK.parent.mkdir(parents=True, exist_ok=True)
    except OSError:
        pass
    # Fall back next to STATE if /run is unavailable
    lock_path = STATE_LOCK
    try:
        fd = os.open(str(lock_path), os.O_RDWR | os.O_CREAT, 0o600)
    except OSError:
        lock_path = STATE.parent / '.nova-state.lock'
        fd = os.open(str(lock_path), os.O_RDWR | os.O_CREAT, 0o600)
    return fd


def _rebuild_alerts_snapshot(alerts, acks=None):
    acks = acks or {}
    return [
        {
            'key': k,
            'message': v.get('message'),
            'count': v.get('count'),
            'notified': bool(v.get('notified')),
            'deferred': bool(v.get('deferred')),
            'since': v.get('since'),
            'acked': k in acks,
            'ack': acks.get(k),
        }
        for k, v in sorted((alerts or {}).items())
        if v.get('notified') or v.get('deferred')
    ]


def _alert_in_scope(key, include_s3):
    return key.startswith('s3_') == bool(include_s3)


def _merge_flap_histories(disk_flap, local_flap, include_s3):
    """Merge flap digests by key: keep other scope from disk; merge events in this scope."""
    disk_flap = disk_flap or {}
    local_flap = local_flap or {}
    out = {}
    keys = set(disk_flap) | set(local_flap)
    for key in keys:
        d_entry = disk_flap.get(key) or {}
        l_entry = local_flap.get(key) or {}
        if not _alert_in_scope(key, include_s3):
            # Other job owns this key — keep disk (may include concurrent updates).
            if key in disk_flap:
                out[key] = d_entry
            continue
        # This job's scope: merge events from both, prefer newer digest_at.
        events = []
        for src in (d_entry.get('events') or [], l_entry.get('events') or []):
            for e in src:
                if isinstance(e, list) and len(e) == 2:
                    events.append(e)
        # Dedup by (ts, direction)
        seen = set()
        merged_events = []
        for e in sorted(events, key=lambda x: x[0]):
            tup = (e[0], e[1])
            if tup in seen:
                continue
            seen.add(tup)
            merged_events.append(e)
        merged_events = merged_events[-30:]
        digest_at = max(
            float(d_entry.get('digest_at') or 0),
            float(l_entry.get('digest_at') or 0),
        )
        out[key] = {'events': merged_events, 'digest_at': digest_at}
    return out


def _merge_acks_mutes(disk, local_state=None):
    """Use freshly locked disk as the sole source of truth for acks/mutes.

    Including key absence: a stale in-memory cycle must not resurrect an ACK or
    mute that OCC removed while the job was running. Concurrent additions that
    exist on disk are kept. `local_state` is ignored (kept for call compatibility).
    """
    acks = dict(disk.get('acks') or {})
    mutes = dict(disk.get('mutes') or {})
    return acks, mutes


# Top-level keys owned exclusively by the general (--run) cycle.
_GENERAL_OWNED_KEYS = frozenset({
    'last_run', 'advanced_details', 'report_details', 'advanced_cpu', 'advanced_swap',
    'advanced_process_history', 'proc_cpu_sample', 'proc_cpu_sample_ts',
    'cpu_host_sustain', 'cpu_service_sustain', 'php_fpm_sustain', 'ssl_cache',
    'ssl_cache_version', 'report_day', 'boot_id', 'backup_sha_cache', 'source_errors',
    'swap_cooldown_until', 'private_tmp_pid', 'temp_log_cursor', 'web_health',
})
# Keys never copied wholesale from local (merged specially).
_MERGE_SPECIAL_KEYS = frozenset({
    'alerts', 'acks', 'mutes', 'flap', 'alerts_snapshot', 'php_fpm_recoverable',
    'last_run', 'last_run_s3',
})


def persist_state(local_state, include_s3=False, scope=None):
    """Merge only this cycle's scoped changes under a short flock.

    acks/mutes: disk re-read under flock is authoritative (including removals).
    Flap history is merged per key and alert scope (s3_* vs general).
    Compatible with 1.1.2 state; optional `deferred` on alerts.
    """
    fd = _state_lock_fd()
    try:
        fcntl.flock(fd, fcntl.LOCK_EX)
        disk = read_json(STATE, {})
        merged = dict(disk)
        disk_alerts = dict(disk.get('alerts') or {})
        local_alerts = dict(local_state.get('alerts') or {})

        acks, mutes = _merge_acks_mutes(disk, local_state)
        merged['acks'] = acks
        merged['mutes'] = mutes
        # Drop expired mutes after taking disk as truth
        prune_mutes(merged)

        merged['flap'] = _merge_flap_histories(
            disk.get('flap') or {}, local_state.get('flap') or {}, include_s3
        )

        if include_s3:
            # Apply only S3-owned top-level fields from local.
            if 'last_run_s3' in local_state:
                merged['last_run_s3'] = local_state.get('last_run_s3')
            for key, value in local_state.items():
                if key in _MERGE_SPECIAL_KEYS or key in _GENERAL_OWNED_KEYS:
                    continue
                if key in ('agent_version',):
                    merged[key] = value
            new_alerts = {k: v for k, v in disk_alerts.items() if not k.startswith('s3_')}
            for k, v in local_alerts.items():
                if k.startswith('s3_'):
                    new_alerts[k] = v
            # Drop s3 keys recovered by this cycle (absent from local_alerts)
            merged['alerts'] = new_alerts
        elif scope == 'web':
            # El CLI web no reescribe el estado de host a partir de su copia.
            if disk.get('last_run_s3'):
                merged['last_run_s3'] = disk['last_run_s3']
            if 'web_health' in local_state:
                merged['web_health'] = local_state.get('web_health')
            new_alerts = dict(disk_alerts)
            for key in list(new_alerts):
                if str(key).startswith('web_') and key not in local_alerts:
                    new_alerts.pop(key, None)
            for key, value in local_alerts.items():
                if str(key).startswith('web_'):
                    new_alerts[key] = value
            merged['alerts'] = new_alerts
        else:
            if 'last_run' in local_state:
                merged['last_run'] = local_state.get('last_run')
            # Keep concurrent last_run_s3 from disk
            if disk.get('last_run_s3'):
                merged['last_run_s3'] = disk['last_run_s3']
            for key, value in local_state.items():
                if key in _MERGE_SPECIAL_KEYS:
                    continue
                if key == 'last_run_s3':
                    continue
                merged[key] = value
            new_alerts = {k: v for k, v in disk_alerts.items() if k.startswith('s3_')}
            for k, v in local_alerts.items():
                if not k.startswith('s3_'):
                    new_alerts[k] = v
            merged['alerts'] = new_alerts

        merged['agent_version'] = local_state.get('agent_version') or merged.get('agent_version') or VERSION
        # S3 no migra, crea ni repara el módulo web. El disco sigue mandando en ACK/mute.
        if not include_s3 and isinstance(merged.get('web_health'), dict):
            _wh_migrate_ids(merged)
        merged['alerts_snapshot'] = _rebuild_alerts_snapshot(merged.get('alerts'), merged.get('acks'))
        merged.pop('php_fpm_recoverable', None)
        write_json(STATE, merged)
        return merged
    finally:
        try:
            fcntl.flock(fd, fcntl.LOCK_UN)
        except OSError:
            pass
        try:
            os.close(fd)
        except OSError:
            pass


def _clip_text(value, limit=180):
    text = str(value or '')
    if len(text) <= limit:
        return text
    return text[: max(0, limit - 1)].rstrip() + '…'


def _wh_utf16_len(text):
    try:
        return len(str(text or '').encode('utf-16-le')) // 2
    except Exception:
        return len(str(text or ''))


def fit_telegram_message(message, limit=3900):
    """Keep Telegram sendMessage under the ~4096 UTF-16 unit practical limit."""
    text = str(message or '')
    if _wh_utf16_len(text) <= limit:
        return text
    note = '\n\n… (informe truncado para Telegram)'
    reserve = _wh_utf16_len(note) + 16
    budget = max(0, limit - reserve)
    cut = text
    while cut and _wh_utf16_len(cut) > budget:
        cut = cut[:-1]
    cut = cut.rstrip()
    # No dejar una etiqueta o entidad HTML a medias.
    last_lt = cut.rfind('<')
    last_gt = cut.rfind('>')
    if last_lt > last_gt:
        cut = cut[:last_lt].rstrip()
    last_amp = cut.rfind('&')
    last_semi = cut.rfind(';')
    if last_amp > last_semi and len(cut) - last_amp <= 8:
        cut = cut[:last_amp].rstrip()
    for tag in ('b', 'i', 'code'):
        if cut.count('<' + tag + '>') > cut.count('</' + tag + '>'):
            cut += '</' + tag + '>'
    fitted = cut + note
    while fitted and _wh_utf16_len(fitted) > limit and cut:
        cut = cut[:-1]
        fitted = cut + note
    return fitted


def telegram(cfg, message, html_mode=False):
    token = cfg.get('bot_token', '')
    chat = str(cfg.get('chat_id', ''))
    if not token or not chat:
        raise RuntimeError('Telegram no configurado')
    message = fit_telegram_message(message)
    payload_data = {'chat_id': chat, 'text': message}
    if html_mode:
        payload_data['parse_mode'] = 'HTML'
    payload = urllib.parse.urlencode(payload_data).encode()
    req = urllib.request.Request('https://api.telegram.org/bot{}/sendMessage'.format(token), data=payload)
    with urllib.request.urlopen(req, timeout=15) as response:
        result = json.loads(response.read().decode())
    if not result.get('ok'):
        raise RuntimeError('Telegram no confirmó el mensaje')


def validate_telegram(cfg, send_test=False):
    """Validate token with Telegram API and optionally verify chat delivery."""
    token = str(cfg.get('bot_token', '')).strip()
    chat = str(cfg.get('chat_id', '')).strip()
    if not re.match(r'^\d+:[A-Za-z0-9_-]{20,}$', token):
        raise ValueError('formato de token Telegram incorrecto')
    if not chat:
        raise ValueError('Chat ID vacío')
    try:
        with urllib.request.urlopen(
                'https://api.telegram.org/bot{}/getMe'.format(token), timeout=15) as r:
            response = json.loads(r.read().decode())
        if not response.get('ok'):
            raise ValueError('Telegram no valida el bot')
        if send_test:
            telegram(cfg, '🟢 NOVA | {}\nPrueba Telegram correcta'.format(HOST))
    except urllib.error.HTTPError as exc:
        raise ValueError('Telegram HTTP {} (verifique token y Chat ID)'.format(exc.code))
    except urllib.error.URLError:
        raise ValueError('No se puede conectar con Telegram')
    return True


def configure_telegram():
    if os.geteuid() != 0:
        raise SystemExit('ERROR: se requiere root')
    cfg = read_json(CONFIG, {})
    token = getpass.getpass('Token del bot Telegram: ').strip()
    chat = getpass.getpass('Chat ID Telegram: ').strip()
    candidate = dict(cfg, bot_token=token, chat_id=chat)
    validate_telegram(candidate, send_test=True)
    write_json(CONFIG, candidate)
    print('Telegram: VALIDADO y configuración actualizada (permisos 600)')
    return 0


def report_line(message):
    LOG.parent.mkdir(parents=True, exist_ok=True)
    with LOG.open('a') as f:
        f.write('{} {}\n'.format(datetime.datetime.now().isoformat(), message))


def parse_proc_stat_cpu(text):
    """Parse first aggregate `cpu ` line from /proc/stat into counters."""
    for line in str(text or '').splitlines():
        if not line.startswith('cpu '):
            continue
        parts = line.split()
        try:
            vals = [int(x) for x in parts[1:]]
        except ValueError:
            return None
        if len(vals) < 4:
            return None
        idle = vals[3]
        iowait = vals[4] if len(vals) > 4 else 0
        return {'total': sum(vals), 'idle': idle, 'iowait': iowait}
    return None


def cpu_busy_and_iowait_pct(previous, current):
    """Return (busy_pct, iowait_pct) from two /proc/stat samples.

    busy = non-idle *compute* time: excludes both idle and iowait.
    iowait is reported independently (same denominator). None if not comparable.
    """
    if not previous or not current:
        return None, None
    if 'idle' not in previous or 'iowait' not in previous:
        # Migration from 1.1.0 ({total,wait}) or incomplete sample: skip one cycle.
        return None, None
    delta = current['total'] - previous.get('total', current['total'])
    if delta <= 0:
        return None, None
    idle_d = current['idle'] - previous.get('idle', current['idle'])
    wait_d = current['iowait'] - previous.get('iowait', current['iowait'])
    if idle_d < 0 or wait_d < 0:
        return None, None
    if idle_d + wait_d > delta:
        # Counter skew / wrap edge: refuse rather than invent values.
        return None, None
    busy = 100.0 * (delta - idle_d - wait_d) / float(delta)
    iowait = 100.0 * wait_d / float(delta)
    busy = max(0.0, min(100.0, busy))
    iowait = max(0.0, min(100.0, iowait))
    return busy, iowait


def note_source_error(state, details, source, exc, unavailable_label='No disponible'):
    """Record a data-source failure for the report; rate-limit log lines (no alerts)."""
    details[source] = unavailable_label
    err_name = type(exc).__name__ if exc is not None else 'Error'
    details[source + '_error'] = err_name
    stamp = state.setdefault('source_errors', {})
    now = time.time()
    last = float(stamp.get(source) or 0)
    if now - last >= 900:
        report_line('AVISO fuente {}: {}'.format(source, err_name))
        stamp[source] = now


def sustain_crossed(state, bucket, key, active, now, seconds):
    """True when `active` has been continuously true for at least `seconds`."""
    store = state.setdefault(bucket, {})
    if not active:
        store.pop(key, None)
        return False
    start = store.get(key)
    if start is None:
        store[key] = now
        return False
    try:
        return (now - float(start)) >= float(seconds)
    except (TypeError, ValueError):
        store[key] = now
        return False


def extract_php_fpm_pool(cmdline):
    """Pool name from php-fpm worker cmdline (`pool example.com`)."""
    m = re.search(r'\bpool\s+(\S+)', str(cmdline or ''), re.IGNORECASE)
    return m.group(1) if m else None


def classify_service_group(name, cmdline=''):
    blob = ('{} {}'.format(name or '', cmdline or '')).lower()
    if 'php-fpm' in blob:
        return 'php-fpm'
    if 'apache2' in blob or blob.startswith('httpd') or '/httpd' in blob:
        return 'apache'
    if 'mariadbd' in blob or 'mysqld' in blob or 'mariadb' in blob:
        return 'mariadb'
    if 'nginx' in blob:
        return 'nginx'
    if 'postgres' in blob or 'postmaster' in blob:
        return 'postgres'
    if 'redis-server' in blob or blob.strip() == 'redis':
        return 'redis'
    if 'dockerd' in blob or 'containerd' in blob:
        return 'docker'
    return 'other'


def _proc_stat_fields(stat_text):
    """Return (state, utime, stime, starttime) from /proc/<pid>/stat."""
    rparen = stat_text.rfind(')')
    if rparen < 0:
        raise ValueError('bad stat')
    rest = stat_text[rparen + 2:].split()
    # state, ppid, ... utime(11), stime(12), ... starttime(19) — 0-based in `rest`
    state = rest[0]
    utime = int(rest[11])
    stime = int(rest[12])
    starttime = rest[19]
    return state, utime + stime, starttime


def sample_process_cpu(state, cfg, details, problem, now):
    """Aggregate host-capacity CPU% by service group; alert on hot groups + top list."""
    try:
        hz = float(os.sysconf(os.sysconf_names.get('SC_CLK_TCK', 'SC_CLK_TCK')))
    except (AttributeError, ValueError, OSError, KeyError):
        hz = 100.0
    if hz <= 0:
        hz = 100.0
    cpus = max(1, int(os.cpu_count() or 1))
    prev = state.get('proc_cpu_sample') or {}
    prev_ts = float(state.get('proc_cpu_sample_ts') or 0)
    elapsed = now - prev_ts if prev_ts else 0.0
    current = {}
    groups = {}
    pool_cpu = {}
    top = []
    ignore = [
        str(x).strip().lower()
        for x in (cfg.get('process_cpu_ignore') or cfg.get('process_ignore') or [])
        if str(x).strip()
    ]
    try:
        for pid in os.listdir('/proc'):
            if not pid.isdigit():
                continue
            try:
                status = Path('/proc/{}/status'.format(pid)).read_text()
                name_match = re.search(r'^Name:\s*(.+)$', status, re.MULTILINE)
                name = name_match.group(1).strip() if name_match else pid
                if any(pat in name.lower() for pat in ignore):
                    continue
                cmdline = ''
                try:
                    cmdline = Path('/proc/{}/cmdline'.format(pid)).read_bytes().replace(b'\x00', b' ').decode('utf-8', 'replace').strip()
                except OSError:
                    pass
                if any(pat in cmdline.lower() for pat in ignore):
                    continue
                stat_text = Path('/proc/{}/stat'.format(pid)).read_text()
                _state, jiffies, start = _proc_stat_fields(stat_text)
                key = '{}:{}'.format(pid, start)
                pool = extract_php_fpm_pool(cmdline) if 'php-fpm' in (name + ' ' + cmdline).lower() else None
                current[key] = {
                    'jiffies': jiffies,
                    'name': name,
                    'cmdline': cmdline[:180],
                    'group': classify_service_group(name, cmdline),
                    'php_pool': pool,
                }
            except (OSError, IndexError, ValueError):
                continue
    except OSError as exc:
        note_source_error(state, details, 'service_cpu', exc)
        state['proc_cpu_sample'] = current
        state['proc_cpu_sample_ts'] = now
        return

    if prev and elapsed >= 5.0:
        denom = hz * elapsed * cpus
        if denom > 0:
            for key, meta in current.items():
                old = prev.get(key)
                if not old:
                    continue
                delta = meta['jiffies'] - int(old.get('jiffies', meta['jiffies']))
                if delta < 0:
                    continue
                pct = 100.0 * delta / denom
                if pct < 0.05:
                    continue
                grp = meta['group']
                groups[grp] = groups.get(grp, 0.0) + pct
                if meta.get('php_pool'):
                    pool_cpu[meta['php_pool']] = pool_cpu.get(meta['php_pool'], 0.0) + pct
                top.append((pct, meta['name'], meta.get('cmdline') or meta['name'], key.split(':', 1)[0]))
            details['service_cpu'] = {
                k: round(v, 1) for k, v in sorted(groups.items(), key=lambda x: -x[1]) if k != 'other' or v >= 5
            }
            if pool_cpu:
                # Keep every observed pool in state (report truncates later).
                details['php_fpm_pool_cpu'] = {
                    k: round(v, 1) for k, v in sorted(pool_cpu.items(), key=lambda x: -x[1])
                }
            top_sorted = sorted(top, reverse=True)[:5]
            details['top_cpu_processes'] = [
                {'name': n, 'pid': pid, 'pct': round(p, 1), 'cmd': (cmd[:60] if cmd else n)}
                for p, n, cmd, pid in top_sorted
            ]
            warn = float(cfg.get('service_cpu_warn_pct', 60))
            crit = float(cfg.get('service_cpu_crit_pct', 85))
            warn_sec = float(cfg.get('service_cpu_warn_seconds', 300))
            crit_sec = float(cfg.get('service_cpu_crit_seconds', 180))
            for grp, pct in groups.items():
                if grp == 'other':
                    continue
                gkey = 'service_cpu_' + grp
                crit_hit = sustain_crossed(
                    state, 'cpu_service_sustain', gkey + '_crit', pct >= crit, now, crit_sec
                )
                warn_hit = sustain_crossed(
                    state, 'cpu_service_sustain', gkey + '_warn', pct >= warn, now, warn_sec
                )
                if crit_hit:
                    problem(
                        gkey,
                        'Servicio {} crítico: {:.0f}% CPU host (≥{:.0f}% durante {:.0f}s)'.format(
                            grp, pct, crit, crit_sec
                        ),
                        1,
                    )
                elif warn_hit:
                    problem(
                        gkey,
                        'Servicio {} elevado: {:.0f}% CPU host (≥{:.0f}% durante {:.0f}s)'.format(
                            grp, pct, warn, warn_sec
                        ),
                        2,
                    )

    state['proc_cpu_sample'] = current
    state['proc_cpu_sample_ts'] = now


def _parse_php_fpm_conf(path):
    """Extract pool name, max_children, status_path, listen, domain hint. Read-only."""
    try:
        text = Path(path).read_text(errors='replace')
    except OSError:
        return None
    name = None
    for line in text.splitlines():
        line = line.strip()
        if line.startswith('[') and line.endswith(']') and line not in ('[global]',):
            name = line[1:-1].strip()
            break
    if not name or name == 'global':
        return None

    def _kv(key):
        m = re.search(r'(?m)^\s*' + re.escape(key) + r'\s*=\s*(.+)$', text)
        return m.group(1).strip().strip('"\'') if m else None

    max_children = _kv('pm.max_children')
    try:
        max_children = int(max_children) if max_children else None
    except ValueError:
        max_children = None
    # Plesk: /var/www/vhosts/system/<domain>/conf/php-fpm.conf
    domain = None
    m = re.search(r'/vhosts/system/([^/]+)/conf/php-fpm\.conf$', str(path).replace('\\', '/'))
    if m:
        domain = m.group(1)
    elif '.' in name and ' ' not in name:
        domain = name
    return {
        'name': name,
        'path': str(path),
        'domain': domain,
        'max_children': max_children,
        'status_path': _kv('pm.status_path'),
        'listen': _kv('listen'),
    }


def discover_php_fpm_pools():
    """Find PHP-FPM pool configs (Plesk + generic). Read-only; never modifies files."""
    patterns = (
        '/opt/plesk/php/*/etc/php-fpm.d/*.conf',
        '/etc/php/*/fpm/pool.d/*.conf',
        '/usr/local/php*/etc/php-fpm.d/*.conf',
        '/var/www/vhosts/system/*/conf/php-fpm.conf',
        '/etc/php-fpm.d/*.conf',
    )
    found = {}
    for pattern in patterns:
        try:
            paths = glob.glob(pattern)
        except (OSError, ValueError):
            paths = []
        for path in paths:
            base = os.path.basename(path)
            if base in ('www.conf.default',) or base.endswith('.rpmnew') or base.endswith('.dpkg-dist'):
                continue
            meta = _parse_php_fpm_conf(path)
            if not meta:
                continue
            # Prefer Plesk per-vhost entry when colliding on pool name
            prev = found.get(meta['name'])
            if prev and prev.get('domain') and not meta.get('domain'):
                continue
            found[meta['name']] = meta
    return list(found.values())


def _parse_fpm_status(text):
    data = {}
    for line in str(text).splitlines():
        if ':' not in line:
            continue
        k, _, v = line.partition(':')
        data[k.strip().lower()] = v.strip()

    def _int(key):
        try:
            return int(data.get(key, ''))
        except ValueError:
            return None

    return {
        'active': _int('active processes'),
        'idle': _int('idle processes'),
        'total': _int('total processes'),
        'listen_queue': _int('listen queue'),
        'max_children_reached': _int('max children reached'),
    }


def _fcgi_nv_pair(name, value):
    """Encode one FastCGI name-value pair."""
    nb = name if isinstance(name, bytes) else name.encode('latin-1')
    vb = value if isinstance(value, bytes) else value.encode('latin-1')
    def _len(n):
        if n < 128:
            return bytes([n])
        return bytes([
            0x80 | ((n >> 24) & 0x7F),
            (n >> 16) & 0xFF,
            (n >> 8) & 0xFF,
            n & 0xFF,
        ])
    return _len(len(nb)) + _len(len(vb)) + nb + vb


def _fcgi_record(rec_type, request_id, content=b''):
    content = content or b''
    clen = len(content)
    pad = (8 - (clen % 8)) % 8
    header = bytes([
        1,  # version
        rec_type,
        (request_id >> 8) & 0xFF,
        request_id & 0xFF,
        (clen >> 8) & 0xFF,
        clen & 0xFF,
        pad,
        0,
    ])
    return header + content + (b'\x00' * pad)


def _fcgi_read_records(sock, timeout):
    """Read FastCGI records until END_REQUEST; return STDOUT body."""
    sock.settimeout(timeout)
    buf = b''
    stdout = b''
    while True:
        chunk = sock.recv(4096)
        if not chunk:
            break
        buf += chunk
        while len(buf) >= 8:
            version, rtype, rid_hi, rid_lo, cl_hi, cl_lo, pad, _res = buf[:8]
            clen = (cl_hi << 8) | cl_lo
            total = 8 + clen + pad
            if len(buf) < total:
                break
            content = buf[8:8 + clen]
            buf = buf[total:]
            if rtype == 6:  # STDOUT
                stdout += content
            elif rtype == 3:  # END_REQUEST
                return stdout
    return stdout


def _php_fpm_status_via_fcgi_python(listen, status_path, timeout=2):
    """Query pm.status_path over FastCGI (Unix socket or host:port). Stdlib only."""
    script = status_path if status_path.startswith('/') else '/' + status_path
    params = b''.join([
        _fcgi_nv_pair('GATEWAY_INTERFACE', 'CGI/1.1'),
        _fcgi_nv_pair('REQUEST_METHOD', 'GET'),
        _fcgi_nv_pair('SCRIPT_FILENAME', script),
        _fcgi_nv_pair('SCRIPT_NAME', script),
        _fcgi_nv_pair('REQUEST_URI', script),
        _fcgi_nv_pair('QUERY_STRING', ''),
        _fcgi_nv_pair('SERVER_SOFTWARE', 'obenus-nova/' + VERSION),
        _fcgi_nv_pair('SERVER_NAME', 'localhost'),
        _fcgi_nv_pair('SERVER_PROTOCOL', 'HTTP/1.0'),
        _fcgi_nv_pair('REMOTE_ADDR', '127.0.0.1'),
    ])
    begin = _fcgi_record(1, 1, bytes([0, 1, 0, 0, 0, 0, 0, 0]))  # RESPONDER
    payload = begin + _fcgi_record(4, 1, params) + _fcgi_record(4, 1, b'') + _fcgi_record(5, 1, b'')

    sock = None
    try:
        if listen.startswith('/'):
            sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
            sock.settimeout(timeout)
            sock.connect(listen)
        else:
            host, _, port = listen.partition(':')
            if not host or not port.isdigit():
                return None, 'listen_invalido'
            sock = socket.create_connection((host, int(port)), timeout=timeout)
        sock.sendall(payload)
        raw = _fcgi_read_records(sock, timeout)
    except (OSError, socket.error, ValueError) as exc:
        return None, type(exc).__name__
    finally:
        if sock is not None:
            try:
                sock.close()
            except OSError:
                pass
    if not raw:
        return None, 'respuesta_vacia'
    # Strip optional CGI headers
    text = raw.decode('utf-8', 'replace')
    if '\r\n\r\n' in text:
        text = text.split('\r\n\r\n', 1)[1]
    elif '\n\n' in text:
        text = text.split('\n\n', 1)[1]
    parsed = _parse_fpm_status(text)
    if parsed.get('active') is None and parsed.get('total') is None:
        return None, 'status_no_parseable'
    return parsed, None


def _php_fpm_status_via_cgi_fcgi(listen, status_path, timeout=2):
    """Use cgi-fcgi binary when present (preferred)."""
    binary = shutil.which('cgi-fcgi')
    if not binary:
        return None, 'sin_cgi-fcgi'
    script = status_path if status_path.startswith('/') else '/' + status_path
    connect = listen
    env = os.environ.copy()
    env.update({
        'SCRIPT_FILENAME': script,
        'SCRIPT_NAME': script,
        'REQUEST_METHOD': 'GET',
        'QUERY_STRING': '',
        'REQUEST_URI': script,
    })
    try:
        proc = subprocess.run(
            [binary, '-bind', '-connect', connect],
            env=env,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            timeout=timeout + 1,
            check=False,
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        return None, type(exc).__name__
    out = (proc.stdout or b'').decode('utf-8', 'replace')
    if proc.returncode != 0 and not out.strip():
        return None, 'cgi-fcgi_rc_{}'.format(proc.returncode)
    if '\r\n\r\n' in out:
        out = out.split('\r\n\r\n', 1)[1]
    elif '\n\n' in out:
        out = out.split('\n\n', 1)[1]
    parsed = _parse_fpm_status(out)
    if parsed.get('active') is None and parsed.get('total') is None:
        return None, 'status_no_parseable'
    return parsed, None


def php_fpm_query_status(listen, status_path, timeout=2):
    """Query real FPM status via FastCGI. Returns (status_dict|None, error|None)."""
    if not listen or not status_path:
        return None, 'sin_listen_o_status_path'
    if shutil.which('cgi-fcgi'):
        st, err = _php_fpm_status_via_cgi_fcgi(listen, status_path, timeout)
        if st is not None:
            return st, None
        # Fall through to pure Python FastCGI
        py_st, py_err = _php_fpm_status_via_fcgi_python(listen, status_path, timeout)
        if py_st is not None:
            return py_st, None
        return None, err or py_err
    return _php_fpm_status_via_fcgi_python(listen, status_path, timeout)


def php_fpm_is_saturated(status, max_children, active_ratio=0.9, unknown_min=20):
    """True only from real FPM status fields — never from /proc states."""
    if not status or status.get('active') is None:
        return False
    act = int(status['active'])
    idle = int(status['idle'] or 0)
    total = int(status['total'] if status.get('total') is not None else act + idle)
    queue = int(status.get('listen_queue') or 0)
    if max_children and max_children > 0:
        need = max(1, int(round(max_children * float(active_ratio))))
        busy_enough = act >= need and idle == 0
        queued = queue > 0 and act >= max(1, int(round(max_children * 0.7)))
        at_cap_busy = total >= max_children and idle == 0 and act >= need
        return bool(busy_enough or queued or at_cap_busy)
    return bool(idle == 0 and act >= int(unknown_min))


def count_php_fpm_pool_processes(pool_name):
    """Count php-fpm worker processes for a pool (total only).

    Does NOT use Linux R/S states and never infers active vs idle.
    """
    needle = str(pool_name or '').strip().lower()
    if not needle:
        return 0
    total = 0
    try:
        for pid in os.listdir('/proc'):
            if not pid.isdigit():
                continue
            try:
                cmdline = (
                    Path('/proc/{}/cmdline'.format(pid))
                    .read_bytes()
                    .replace(b'\x00', b' ')
                    .decode('utf-8', 'replace')
                )
            except OSError:
                continue
            low = cmdline.lower()
            if 'php-fpm' not in low or 'master process' in low:
                continue
            # Prefer explicit "pool <name>"; fall back to token match for Plesk labels.
            if ('pool ' + needle) in low or re.search(r'\bpool\s+' + re.escape(needle) + r'\b', low):
                total += 1
    except OSError:
        return total
    return total


def php_fpm_pool_sort_key(row):
    """Rank pools for Telegram: saturation → queue → CPU → workers → domain."""
    sat = 1 if row.get('saturated') else 0
    queue = int(row.get('queue') or 0)
    cpu = float(row.get('cpu_pct') or 0)
    workers = int(row.get('workers') or 0)
    active = row.get('active')
    max_c = row.get('max') or 0
    pressure = 0.0
    if active is not None and max_c:
        try:
            pressure = float(active) / float(max_c)
        except (TypeError, ValueError, ZeroDivisionError):
            pressure = 0.0
    label = str(row.get('domain') or row.get('name') or '')
    return (-sat, -queue, -cpu, -pressure, -workers, label)


def format_php_fpm_pool_line(row):
    """One-line summary for reports; domain first when known."""
    label = row.get('domain') or row.get('name') or '?'
    workers = row.get('workers')
    cpu = row.get('cpu_pct')
    parts = [str(label)]
    if row.get('occupancy') == 'ok' and row.get('active') is not None:
        parts.append('{} act/{} idle'.format(row.get('active'), row.get('idle') or 0))
        if row.get('queue'):
            parts.append('cola {}'.format(row['queue']))
        if row.get('max'):
            parts.append('max {}'.format(row['max']))
    else:
        parts.append('Actividad no disponible')
        if workers is not None:
            parts.append('{} procs'.format(workers))
    if cpu is not None:
        parts.append('CPU {:.0f}%'.format(cpu))
    if row.get('saturated'):
        parts.append('SATURADO')
    return ', '.join(parts)


def run_php_fpm_checks(cfg, state, problem, details, now):
    """PHP-FPM occupancy via FastCGI status only. Never edits pool/Plesk config.

    Stores metrics for ALL pools in state/details; Telegram uses a ranked subset.
    Without real status: «Actividad no disponible» + independent process count.
    """
    enabled = cfg.get('php_fpm_monitor_enabled')
    if enabled is None:
        enabled = bool(shutil.which('plesk'))
    if not enabled:
        details['php_fpm'] = 'desactivado'
        return
    try:
        pools = discover_php_fpm_pools()
    except (OSError, ValueError) as exc:
        note_source_error(state, details, 'php_fpm', exc)
        return
    if not pools:
        details['php_fpm'] = 'sin pools'
        return

    active_ratio = float(cfg.get('php_fpm_active_ratio', 0.9))
    confirm_sec = float(cfg.get('php_fpm_saturate_seconds', 180))
    unknown_min = int(cfg.get('php_fpm_min_active_unknown_max', 20))
    timeout = float(cfg.get('php_fpm_status_timeout', 2))
    report_limit = int(cfg.get('php_fpm_report_pools', 8))
    pool_cpu = details.get('php_fpm_pool_cpu') or {}
    rows = []
    status_ok = 0
    no_status_path = 0
    unreachable = 0
    state['php_fpm_recoverable'] = set()

    for pool in pools:
        name = pool['name']
        domain = pool.get('domain') or name
        max_c = pool.get('max_children')
        cpu_pct = pool_cpu.get(name)
        if cpu_pct is None and domain:
            cpu_pct = pool_cpu.get(domain)
        # Process count is independent of FastCGI occupancy (never R/S → active/idle).
        workers = count_php_fpm_pool_processes(name)
        if workers == 0 and domain and domain != name:
            workers = count_php_fpm_pool_processes(domain)
        row = {
            'name': name,
            'domain': domain,
            'max': max_c,
            'cpu_pct': cpu_pct,
            'workers': workers,
            'occupancy': 'unavailable',
            'activity': 'Actividad no disponible',
            'active': None,
            'idle': None,
            'total': None,
            'queue': None,
            'saturated': False,
            'reason': None,
        }
        akey = 'php_fpm_' + re.sub(r'[^a-zA-Z0-9_.-]+', '_', name)[:80]
        prior = (state.get('alerts') or {}).get(akey) or {}
        prior_active = bool(
            prior.get('notified') or prior.get('deferred') or int(prior.get('count') or 0) > 0
        )

        if not pool.get('status_path'):
            row['reason'] = 'sin pm.status_path'
            row['data_status'] = 'unavailable'
            no_status_path += 1
            rows.append(row)
            sustain_crossed(state, 'php_fpm_sustain', akey, False, now, confirm_sec)
            continue
        if not pool.get('listen'):
            row['reason'] = 'sin listen'
            row['data_status'] = 'unknown'
            unreachable += 1
            rows.append(row)
            if prior_active:
                base = prior.get('message') or 'PHP-FPM pool {} saturado'.format(domain)
                problem(akey, '{} [estado FastCGI no disponible: sin listen]'.format(base), 2)
            else:
                sustain_crossed(state, 'php_fpm_sustain', akey, False, now, confirm_sec)
            continue

        st, err = php_fpm_query_status(pool.get('listen'), pool.get('status_path'), timeout)
        if st is None:
            row['reason'] = 'fastcgi_inaccesible ({})'.format(err or 'error')
            row['data_status'] = 'unknown'
            unreachable += 1
            rows.append(row)
            if prior_active:
                base = prior.get('message') or 'PHP-FPM pool {} saturado'.format(domain)
                if '[estado FastCGI no disponible' not in base:
                    base = '{} [estado FastCGI no disponible: {}]'.format(base, err or 'error')
                problem(akey, base, 1)
            else:
                sustain_crossed(state, 'php_fpm_sustain', akey, False, now, confirm_sec)
            continue

        status_ok += 1
        act = st.get('active')
        idle = st.get('idle') if st.get('idle') is not None else 0
        total = st.get('total')
        if total is None and act is not None:
            total = act + idle
        queue = st.get('listen_queue') or 0
        saturated = php_fpm_is_saturated(st, max_c, active_ratio, unknown_min)
        row.update({
            'occupancy': 'ok',
            'data_status': 'ok',
            'activity': '{} activos / {} inactivos'.format(act, idle),
            'active': act,
            'idle': idle,
            'total': total,
            'queue': queue,
            'saturated': saturated,
            'reason': None,
        })
        if total is not None:
            row['workers'] = total
        rows.append(row)

        if saturated:
            label = domain if domain else name
            msg = 'PHP-FPM pool {} saturado: {} activos / {} idle'.format(label, act, idle)
            if max_c:
                msg += ' (max {})'.format(max_c)
            if queue:
                msg += ', cola {}'.format(queue)
            if cpu_pct is not None:
                msg += ', CPU pool {:.0f}%'.format(cpu_pct)
            if sustain_crossed(state, 'php_fpm_sustain', akey, True, now, confirm_sec):
                problem(akey, msg, 2)
            elif prior_active:
                problem(akey, msg, 1)
        else:
            sustain_crossed(state, 'php_fpm_sustain', akey, False, now, confirm_sec)
            recoverable = state.setdefault('php_fpm_recoverable', set())
            if not isinstance(recoverable, set):
                recoverable = set(recoverable or [])
                state['php_fpm_recoverable'] = recoverable
            recoverable.add(akey)

    # Full list always persisted (ProBetaX had 17 pools; never drop to 12).
    rows_sorted = sorted(rows, key=php_fpm_pool_sort_key)
    details['php_fpm_pools'] = rows_sorted
    details['php_fpm_pool_count'] = len(rows_sorted)
    details['php_fpm_pools_report'] = rows_sorted[: max(1, report_limit)]

    parts = ['{} pools'.format(len(rows_sorted))]
    if status_ok:
        parts.append('{} con status'.format(status_ok))
    if no_status_path:
        parts.append('{} sin pm.status_path'.format(no_status_path))
    if unreachable:
        parts.append('{} FastCGI N/D'.format(unreachable))
    hot = [r for r in rows_sorted if r.get('saturated')]
    if not hot:
        hot = [
            r for r in rows_sorted
            if r.get('occupancy') == 'ok'
            and r.get('max')
            and r.get('active') is not None
            and r['active'] >= max(1, int(round(r['max'] * 0.7)))
        ]
    if hot:
        parts.append('calientes: ' + ', '.join((r.get('domain') or r['name']) for r in hot[:4]))
    if pool_cpu:
        top_dom = sorted(pool_cpu.items(), key=lambda x: -x[1])[:4]
        parts.append('CPU: ' + ', '.join('{} {:.0f}%'.format(k, v) for k, v in top_dom))
    # Ranked preview for compact summary line
    preview = [format_php_fpm_pool_line(r) for r in rows_sorted[:3]]
    if preview:
        parts.append('top: ' + ' | '.join(preview))
    details['php_fpm'] = '; '.join(parts)
    if status_ok == 0 and (no_status_path or unreachable):
        details['php_fpm_occupancy'] = 'Actividad no disponible'


def check_ssl(domain, port):
    try:
        context = ssl.create_default_context()
        with socket.create_connection((domain, port), timeout=5) as sock:
            with context.wrap_socket(sock, server_hostname=domain) as conn:
                cert = conn.getpeercert()
        days = int((ssl.cert_time_to_seconds(cert['notAfter']) - time.time()) / 86400)
        return {'name': '{}:{}'.format(domain, port), 'days': days, 'error': None}
    except Exception as exc:
        return {'name': '{}:{}'.format(domain, port), 'days': None, 'error': type(exc).__name__}


def ssl_domains(cfg):
    domains = []
    for entry in cfg.get('ssl_domains', []):
        if isinstance(entry, str):
            domains.append((entry, 443))
        elif isinstance(entry, dict):
            domains.append((entry['host'], int(entry.get('port', 443))))
    if cfg.get('plesk_ssl_autodiscovery', False) and shutil.which('plesk'):
        rc, output = command([
            'plesk', 'db', '-Ne',
            "SELECT name FROM domains WHERE htype = 'vrt_hst'"
        ], 15)
        if rc == 0:
            domains += [(x.strip(), 443) for x in output.splitlines()
                        if x.strip() and ' ' not in x]
        else:
            report_line('ERROR SSL descubrimiento Plesk: ' + output[:180])
    return sorted(set(domains))


def advanced_host_checks(cfg, state, problem):
    """Linux host checks with independent state and debounced notifications."""
    details = {}
    try:
        values = {}
        for line in Path('/proc/meminfo').read_text().splitlines():
            k, _, v = line.partition(':')
            values[k] = int(v.strip().split()[0])
        available = values['MemAvailable'] / 1024.0
        total_mb = values['MemTotal'] / 1024.0
        swap_total = values.get('SwapTotal', 0)
        swap_pct = 100.0 * (swap_total - values.get('SwapFree', 0)) / swap_total if swap_total else 0.0
        details['ram_available_mb'] = round(available)
        details['ram_total_mb'] = round(total_mb)
        details['swap_pct'] = round(swap_pct, 1)
        if available < 500:
            problem('host_ram_available_critical', 'RAM disponible crítica: {:.0f} MB'.format(available), 1)
        elif available < 1024:
            problem('host_ram_available_low', 'RAM disponible baja: {:.0f} MB'.format(available), 3)
    except (OSError, KeyError, ValueError, ZeroDivisionError):
        pass
    try:
        loads = os.getloadavg()
        details['load'] = [round(x, 2) for x in loads]
        cpus = os.cpu_count() or 1
        details['cpus'] = cpus
        ratio = loads[1] / float(cpus)
        details['load_per_cpu'] = round(ratio, 2)
        per_cpu_lim = float(cfg.get('load_per_cpu_threshold', 1.5))
        if ratio >= per_cpu_lim:
            problem(
                'host_load',
                'Carga a 5 min elevada: {:.2f} ({:.2f}× por CPU, {} cores)'.format(loads[1], ratio, cpus),
                2,
            )
    except OSError:
        pass
    try:
        blocked = 0
        for pid in os.listdir('/proc'):
            if not pid.isdigit():
                continue
            try:
                stat_line = Path('/proc/{}/stat'.format(pid)).read_text()
                if stat_line[stat_line.rfind(')') + 2:].split()[0] == 'D':
                    blocked += 1
            except (OSError, IndexError):
                pass
        details['blocked'] = blocked
        if blocked >= cfg.get('blocked_threshold', 10):
            problem('host_blocked', '{} procesos bloqueados (estado D)'.format(blocked), 2)
    except OSError:
        pass
    try:
        now_cpu = time.time()
        current = parse_proc_stat_cpu(Path('/proc/stat').read_text())
        previous = state.get('advanced_cpu', {}) or {}
        # Keep legacy `wait` mirror for older state readers / OCC probes.
        if current:
            current = dict(current)
            current['wait'] = current.get('iowait', 0)
            state['advanced_cpu'] = current
            busy, iowait = cpu_busy_and_iowait_pct(previous, current)
            if busy is not None:
                details['cpu_pct'] = round(busy, 1)
                warn_pct = float(cfg.get('cpu_warn_pct', 80))
                crit_pct = float(cfg.get('cpu_crit_pct', 95))
                warn_sec = float(cfg.get('cpu_warn_seconds', 300))
                crit_sec = float(cfg.get('cpu_crit_seconds', 180))
                crit_hit = sustain_crossed(
                    state, 'cpu_host_sustain', 'crit', busy >= crit_pct, now_cpu, crit_sec
                )
                warn_hit = sustain_crossed(
                    state, 'cpu_host_sustain', 'warn', busy >= warn_pct, now_cpu, warn_sec
                )
                if crit_hit:
                    problem(
                        'host_cpu_critical',
                        'CPU crítica: {:.0f}% (≥{:.0f}% durante {:.0f} min)'.format(
                            busy, crit_pct, crit_sec / 60.0
                        ),
                        1,
                    )
                elif warn_hit:
                    problem(
                        'host_cpu_high',
                        'CPU elevada: {:.0f}% (≥{:.0f}% durante {:.0f} min)'.format(
                            busy, warn_pct, warn_sec / 60.0
                        ),
                        2,
                    )
            if iowait is not None:
                details['iowait_pct'] = round(iowait, 1)
                if iowait > cfg.get('iowait_threshold', 20):
                    problem('host_iowait', 'I/O wait elevado: {:.1f}%'.format(iowait), 3)
            elif previous and 'wait' in previous and 'idle' not in previous:
                # One-cycle migration from 1.1.0: only approximate iowait; busy waits next cycle.
                delta = current['total'] - previous.get('total', current['total'])
                wait = current['iowait'] - previous.get('wait', current['iowait'])
                if delta > 0 and wait >= 0:
                    details['iowait_pct'] = round(100.0 * wait / delta, 1)
            if busy is None and 'cpu_pct' not in details:
                details['cpu_pct_unavailable'] = True
    except (OSError, ValueError, IndexError, TypeError) as exc:
        note_source_error(state, details, 'cpu', exc)
    try:
        swap = {}
        for line in Path('/proc/vmstat').read_text().splitlines():
            parts = line.split()
            if parts[0] in ('pswpin', 'pswpout'):
                swap[parts[0]] = int(parts[1])
        previous = state.get('advanced_swap', {})
        state['advanced_swap'] = swap
        if previous:
            delta = sum(max(0, swap.get(k, 0) - previous.get(k, swap.get(k, 0))) for k in ('pswpin', 'pswpout'))
            details['swap_pages'] = delta
            available = details.get('ram_available_mb', 999999)
            pct = details.get('swap_pct', 0)
            critical = (pct >= 98 and available < 750) or (available < 500 and delta >= 1024)
            pressure = pct >= 85 and available < 1500 and delta >= 1024
            cooldown = state.get('swap_cooldown_until', 0) > time.time()
            if critical:
                problem('host_swap_pressure', 'Presión crítica de memoria: RAM {} MB, swap {}%, {} páginas'.format(available, pct, delta), 1)
            elif pressure and not cooldown:
                problem('host_swap_pressure', 'Presión de memoria: RAM {} MB, swap {}%, {} páginas'.format(available, pct, delta), 3)
    except (OSError, ValueError, IndexError):
        pass
    try:
        history = state.setdefault('advanced_process_history', {})
        now = time.time()
        active = set()
        count = 0
        heavy = []
        total_mb = float(details.get('ram_total_mb') or 0)
        if total_mb <= 0:
            try:
                for line in Path('/proc/meminfo').read_text().splitlines():
                    if line.startswith('MemTotal:'):
                        total_mb = int(line.split()[1]) / 1024.0
                        break
            except (OSError, ValueError, IndexError):
                total_mb = 0
        ignore = [
            str(x).strip().lower()
            for x in (cfg.get('process_ignore') or [])
            if str(x).strip()
        ]
        crit_pct = float(cfg.get('process_critical_pct', 65))
        high_pct = float(cfg.get('process_high_pct', 50))
        growth_pct_lim = float(cfg.get('process_growth_pct', 15))
        for pid in os.listdir('/proc'):
            if not pid.isdigit():
                continue
            try:
                status = Path('/proc/{}/status'.format(pid)).read_text()
                match = re.search(r'^VmRSS:\s*(\d+)\s+kB', status, re.MULTILINE)
                if not match:
                    continue
                rss = int(match.group(1)) / 1024.0
                name_match = re.search(r'^Name:\s*(.+)$', status, re.MULTILINE)
                name = name_match.group(1).strip() if name_match else pid
                stat_line = Path('/proc/{}/stat'.format(pid)).read_text()
                start = stat_line[stat_line.rfind(')') + 2:].split()[19]
                key = '{}:{}'.format(pid, start)
                active.add(key)
                count += 1
                if rss >= 250:
                    heavy.append((rss, name, pid))
                old = history.get(key, [])
                old = [x for x in old if isinstance(x, list) and len(x) == 2 and now - x[0] <= 390]
                oldest = next((x for x in old if now - x[0] >= 225), None)
                growth = rss - oldest[1] if oldest else 0
                ignored = any(pat in name.lower() for pat in ignore)
                if not ignored and total_mb > 0:
                    pct = 100.0 * rss / total_mb
                    growth_pct = 100.0 * growth / total_mb
                    if pct >= crit_pct:
                        problem(
                            'process_' + key,
                            'Proceso {} (PID {}) crítico: {:.0f} MB ({:.0f}% RAM)'.format(name, pid, rss, pct),
                            1,
                        )
                    elif growth_pct >= growth_pct_lim:
                        problem(
                            'process_' + key,
                            'Proceso {} (PID {}) creció {:.0f} MB ({:.0f}% RAM) en 5 min'.format(
                                name, pid, growth, growth_pct
                            ),
                            1,
                        )
                    elif pct >= high_pct:
                        problem(
                            'process_' + key,
                            'Proceso {} (PID {}) consume {:.0f} MB ({:.0f}% RAM)'.format(name, pid, rss, pct),
                            3,
                        )
                old.append([now, rss])
                history[key] = old[-8:]
            except (OSError, IndexError, ValueError):
                pass
        for key in list(history):
            if key not in active:
                del history[key]
        details['processes'] = count
        details['top_processes'] = [{'name': n, 'pid': pid, 'mb': round(r)} for r, n, pid in sorted(heavy, reverse=True)[:3]]
    except OSError:
        pass
    try:
        sample_process_cpu(state, cfg, details, problem, time.time())
    except (OSError, ValueError, TypeError, KeyError) as exc:
        note_source_error(state, details, 'service_cpu', exc)
    try:
        run_php_fpm_checks(cfg, state, problem, details, time.time())
    except (OSError, ValueError, TypeError, KeyError) as exc:
        note_source_error(state, details, 'php_fpm', exc)
    state['advanced_details'] = details


def _parse_systemctl_show(text):
    out = {}
    for line in (text or '').splitlines():
        if '=' not in line:
            continue
        k, _, v = line.partition('=')
        out[k.strip()] = v.strip()
    return out


def _unit_ignored(unit, ignore_units, ignore_patterns):
    low = str(unit).lower()
    if low in ignore_units:
        return True
    return any(p in low for p in ignore_patterns)


def _private_tmp_enabled(raw):
    return str(raw or '').strip().lower() in _PRIVATE_TMP_TRUE


def _safe_unit_key(unit):
    return safe_check_name(str(unit).replace('.service', '').replace('.timer', ''))


def discover_private_tmp_units(cfg, limit=50):
    """Return list of (unit, MainPID, PrivateTmp raw) for active services with PrivateTmp."""
    if not shutil.which('systemctl'):
        return []
    ignore_units = [
        str(x).strip().lower()
        for x in (cfg.get('private_tmp_ignore_units') or [])
        if str(x).strip()
    ]
    ignore_patterns = [
        str(x).strip().lower()
        for x in (cfg.get('private_tmp_ignore_patterns') or [
            'cloud-init', 'cloud-config', 'cloud-final', 'snap.', '.activate.service',
        ])
        if str(x).strip()
    ]
    rc, output = command([
        'systemctl', 'list-units', '--type=service', '--state=running',
        '--no-legend', '--plain', '--no-pager',
    ], 12)
    if rc != 0:
        return []
    units = []
    for line in output.splitlines():
        unit = line.split()[0] if line.strip() else ''
        if not unit.endswith('.service'):
            continue
        if _unit_ignored(unit, ignore_units, ignore_patterns):
            continue
        units.append(unit)
        if len(units) >= limit:
            break
    found = []
    for unit in units:
        rc, show = command([
            'systemctl', 'show', unit,
            '--property=MainPID,PrivateTmp,ActiveState,Type',
            '--no-pager',
        ], 5)
        if rc != 0:
            continue
        props = _parse_systemctl_show(show)
        if props.get('ActiveState') != 'active':
            continue
        if str(props.get('Type') or '').lower() in ('oneshot', 'idle'):
            continue
        if not _private_tmp_enabled(props.get('PrivateTmp')):
            continue
        try:
            pid = int(props.get('MainPID') or 0)
        except (TypeError, ValueError):
            pid = 0
        if pid <= 1:
            continue
        found.append((unit, pid, props.get('PrivateTmp')))
    return found


def _probe_proc_tmp(pid, rel, confirm_write=False):
    """Probe /proc/PID/root/{tmp|var/tmp}. Returns (ok, nlink_or_None, reason).

    confirm_write=True also creates/deletes a tiny probe file (used only by
    --repair-private-tmp confirmation, never by the minute monitor).
    """
    path = '/proc/{}/root/{}'.format(pid, rel)
    try:
        st = os.lstat(path)
    except FileNotFoundError:
        return False, None, 'missing'
    except PermissionError:
        return False, None, 'inaccessible'
    except OSError as exc:
        # ENOENT / ESTALE often when the private mount was removed under a live process.
        if getattr(exc, 'errno', None) in (2, 116):  # ENOENT, ESTALE
            return False, None, 'missing'
        return False, None, 'inaccessible'
    if not stat.S_ISDIR(st.st_mode):
        return False, st.st_nlink, 'not_dir'
    if st.st_nlink == 0:
        return False, 0, 'nlink0'
    if confirm_write:
        probe = os.path.join(path, '.obenus-nova-tmp-probe')
        try:
            with open(probe, 'w') as fh:
                fh.write('ok')
            os.unlink(probe)
        except OSError:
            return False, st.st_nlink, 'write_fail'
    return True, st.st_nlink, None


def collect_private_tmp_incidents(cfg, confirm_write=False):
    """Return (checked, incidents) where incidents are dicts with unit/pid/paths."""
    units = discover_private_tmp_units(cfg, limit=int(cfg.get('private_tmp_max_units', 50)))
    incidents = []
    for unit, pid, ptmp_raw in units:
        broken = []
        for rel, label in (('tmp', '/tmp'), ('var/tmp', '/var/tmp')):
            ok, nlink, reason = _probe_proc_tmp(pid, rel, confirm_write=confirm_write)
            if not ok:
                broken.append({'rel': rel, 'label': label, 'nlink': nlink, 'reason': reason})
        if broken:
            incidents.append({
                'unit': unit,
                'pid': pid,
                'private_tmp': ptmp_raw,
                'broken': broken,
            })
    return len(units), incidents


def run_private_tmp_checks(cfg, state, problem, details):
    """Detect deleted/inaccessible PrivateTmp dirs for live systemd services (read-only)."""
    if not cfg.get('private_tmp_enabled', True):
        details['private_tmp'] = 'desactivado'
        return
    pid_map = state.setdefault('private_tmp_pid', {})
    if not isinstance(pid_map, dict):
        pid_map = {}
        state['private_tmp_pid'] = pid_map
    units = discover_private_tmp_units(cfg, limit=int(cfg.get('private_tmp_max_units', 50)))
    incidents = []
    checked = 0
    seen_keys = set()
    for unit, pid, ptmp_raw in units:
        checked += 1
        ukey = _safe_unit_key(unit)
        seen_keys.add(ukey)
        prev_pid = pid_map.get(ukey)
        pid_changed = prev_pid is not None and int(prev_pid) != int(pid)
        pid_map[ukey] = int(pid)
        for rel, label in (('tmp', '/tmp'), ('var/tmp', '/var/tmp')):
            ok, nlink, reason = _probe_proc_tmp(pid, rel, confirm_write=False)
            if ok:
                continue
            # PID change this cycle → likely legitimate restart; wait for stable PID.
            if pid_changed:
                continue
            akey = 'private_tmp_{}_{}'.format(ukey, 'tmp' if rel == 'tmp' else 'vartmp')
            msg = (
                'ALERTA CRÍTICA – DIRECTORIO TEMPORAL ELIMINADO | '
                'Servicio: {} | Estado: activo | PrivateTmp: {} | '
                'Directorio: {} | Enlaces: {} ({}) | '
                'El servicio sigue activo con su tmp privado eliminado. '
                'Reparación segura: nova --repair-private-tmp (dry-run) '
                'o nova --repair-private-tmp --apply (reinicio individual).'
            ).format(unit, ptmp_raw or 'habilitado', label, nlink if nlink is not None else 'n/d', reason)
            problem(akey, _clip_text(msg, 340), 2)
            incidents.append('{} {}'.format(unit, label))
    # Drop stale PID tracking for units no longer running with PrivateTmp.
    for stale in list(pid_map):
        if stale not in seen_keys:
            pid_map.pop(stale, None)
    if incidents:
        details['private_tmp'] = _clip_text(
            '{} revisados / {} incidencias: {}'.format(
                checked, len(incidents), ', '.join(incidents[:4])),
            160,
        )
    else:
        details['private_tmp'] = '{} revisados / OK'.format(checked)
    details['private_tmp_incidents'] = len(incidents)
    details['private_tmp_checked'] = checked


def _private_tmp_repair_denied(unit, cfg):
    """Units never restarted by --repair-private-tmp --apply (safety denylist)."""
    deny = [
        str(x).strip().lower()
        for x in (cfg.get('private_tmp_repair_deny') or [
            'sshd.service', 'ssh.service', 'dbus.service', 'dbus-broker.service',
            'NetworkManager.service', 'networking.service', 'network.service',
            'firewalld.service', 'nftables.service', 'iptables.service',
            'systemd.service', 'cron.service', 'crond.service',
        ])
        if str(x).strip()
    ]
    low = str(unit).lower()
    return low in deny or any(low == d or low.startswith(d.rstrip('.service')) for d in deny)


def repair_private_tmp(apply=False):
    """Remediate broken PrivateTmp mounts by restarting only confirmed units.

    Default is dry-run (no changes). With --apply: sequential systemctl restart
    of affected units, never from cron/--run. Denylist protects SSH/network/dbus.
    """
    if apply and os.geteuid() != 0:
        print('ERROR: --repair-private-tmp --apply requiere root')
        return 1
    cfg = read_json(CONFIG, {})
    if not shutil.which('systemctl'):
        print('ERROR: systemctl no disponible')
        return 1
    checked, incidents = collect_private_tmp_incidents(cfg, confirm_write=True)
    print('PrivateTmp: {} servicios revisados | {} con tmp roto (confirmado)'.format(
        checked, len(incidents)))
    if not incidents:
        print('Nada que reparar.')
        return 0
    planned = []
    skipped = []
    for item in incidents:
        unit = item['unit']
        reasons = ', '.join('{}:{}'.format(b['label'], b['reason']) for b in item['broken'])
        if _private_tmp_repair_denied(unit, cfg):
            skipped.append((unit, 'denylist', reasons))
            continue
        planned.append((unit, item['pid'], reasons))
    for unit, why, reasons in skipped:
        print('OMITIDO {} ({}) — {}'.format(unit, why, reasons))
    if not planned:
        print('No hay unidades reparables (todas en denylist o ninguna rota).')
        return 0
    print('Plan ({}):'.format('APPLY' if apply else 'DRY-RUN'))
    for unit, pid, reasons in planned:
        print(' - {} (pid {}): {}'.format(unit, pid, reasons))
    if not apply:
        print('Sin cambios. Para reiniciar uno a uno: nova --repair-private-tmp --apply')
        return 0
    pause = float(cfg.get('private_tmp_repair_pause_seconds', 3))
    if pause < 1:
        pause = 1
    if pause > 30:
        pause = 30
    ok_n = 0
    fail_n = 0
    for unit, _pid, reasons in planned:
        print('Reiniciando {} …'.format(unit))
        rc, out = command(['systemctl', 'restart', unit], 60)
        if rc != 0:
            print('  FALLO restart rc={} {}'.format(rc, _clip_text(out, 120)))
            fail_n += 1
            continue
        time.sleep(pause)
        # Re-discover PID and confirm tmp healthy
        rc, show = command([
            'systemctl', 'show', unit,
            '--property=MainPID,ActiveState', '--no-pager',
        ], 5)
        props = _parse_systemctl_show(show) if rc == 0 else {}
        try:
            new_pid = int(props.get('MainPID') or 0)
        except (TypeError, ValueError):
            new_pid = 0
        if props.get('ActiveState') != 'active' or new_pid <= 1:
            print('  FALLO: no quedó active (state={} pid={})'.format(
                props.get('ActiveState'), new_pid))
            fail_n += 1
            continue
        still_bad = []
        for rel, label in (('tmp', '/tmp'), ('var/tmp', '/var/tmp')):
            healthy, nlink, reason = _probe_proc_tmp(new_pid, rel, confirm_write=True)
            if not healthy:
                still_bad.append('{}:{}'.format(label, reason))
        if still_bad:
            print('  FALLO post-check: {}'.format(', '.join(still_bad)))
            fail_n += 1
        else:
            print('  OK tmp recreado (pid {})'.format(new_pid))
            ok_n += 1
    print('Resultado: {} OK | {} fallos'.format(ok_n, fail_n))
    print('Las alertas Telegram se cerrarán solas en los próximos ciclos --run si el fallo no vuelve.')
    return 0 if fail_n == 0 else 2


def _mount_options_for(path):
    """Best-effort mount options for path from /proc/mounts (longest prefix)."""
    best = ''
    best_opts = ''
    try:
        for line in Path('/proc/mounts').read_text().splitlines():
            parts = line.split()
            if len(parts) < 4:
                continue
            mount, opts = parts[1], parts[3]
            if path == mount or path.startswith(mount.rstrip('/') + '/') or mount == '/':
                if len(mount) >= len(best):
                    best = mount
                    best_opts = opts
    except OSError:
        return ''
    return best_opts


def run_tmp_dirs_checks(cfg, state, problem, details):
    """Validate host /tmp and /var/tmp (existence, mode, ownership, space, RO). Read-only."""
    if not cfg.get('tmp_dirs_check_enabled', True):
        details['tmp_dirs'] = 'desactivado'
        return
    expected_cfg = cfg.get('tmp_dirs_expected') or {}
    if not isinstance(expected_cfg, dict):
        expected_cfg = {}
    ignore = set(str(x) for x in (cfg.get('tmp_dirs_ignore') or []) if str(x).strip())
    paths = [p for p in ('/tmp', '/var/tmp') if p not in ignore]
    rows = []
    issues = 0
    disk_threshold = float(cfg.get('tmp_disk_threshold', cfg.get('disk_threshold', 90)))
    inode_threshold = float(cfg.get('tmp_inode_threshold', cfg.get('inode_threshold', 90)))
    for path in paths:
        exp = expected_cfg.get(path) or {}
        want_mode = int(exp.get('mode', 0o1777))
        want_uid = int(exp.get('uid', 0))
        want_gid = int(exp.get('gid', 0))
        key_base = 'tmp_dir_' + path.strip('/').replace('/', '_')
        try:
            st = os.lstat(path)
        except OSError:
            problem(key_base + '_missing', 'Directorio temporal ausente: {}'.format(path), 2)
            rows.append('{} AUSENTE'.format(path))
            issues += 1
            continue
        if stat.S_ISLNK(st.st_mode):
            # Follow only to validate target as directory; still report symlink specially.
            try:
                st_t = os.stat(path)
            except OSError:
                problem(key_base + '_missing', 'Enlace temporal roto: {}'.format(path), 2)
                rows.append('{} enlace roto'.format(path))
                issues += 1
                continue
            st = st_t
        if not stat.S_ISDIR(st.st_mode):
            problem(key_base + '_type', '{} no es un directorio'.format(path), 2)
            rows.append('{} no-dir'.format(path))
            issues += 1
            continue
        mode = stat.S_IMODE(st.st_mode)
        sticky = bool(mode & stat.S_ISVTX)
        if mode != want_mode or not sticky:
            problem(
                key_base + '_perms',
                'Permisos inesperados en {}: {:04o} (esperado {:04o}, sticky {})'.format(
                    path, mode, want_mode, 'sí' if sticky else 'no'),
                2,
            )
            issues += 1
        if st.st_uid != want_uid or st.st_gid != want_gid:
            problem(
                key_base + '_owner',
                'Propietario inesperado en {}: {}:{} (esperado {}:{})'.format(
                    path, st.st_uid, st.st_gid, want_uid, want_gid),
                2,
            )
            issues += 1
        opts = _mount_options_for(path)
        ro = 'ro' in opts.split(',') if opts else False
        try:
            if hasattr(os, 'statvfs'):
                sv = os.statvfs(path)
                if getattr(sv, 'f_flag', 0) & getattr(os, 'ST_RDONLY', 1):
                    ro = True
                pct = 100.0 * (sv.f_blocks - sv.f_bavail) / sv.f_blocks if sv.f_blocks else 0.0
                ipct = 100.0 * (sv.f_files - sv.f_ffree) / sv.f_files if sv.f_files else 0.0
                if pct >= disk_threshold:
                    problem(key_base + '_space', 'Espacio bajo en {}: {:.1f}%'.format(path, pct), 2)
                    issues += 1
                if ipct >= inode_threshold:
                    problem(key_base + '_inodes', 'Inodos bajos en {}: {:.1f}%'.format(path, ipct), 2)
                    issues += 1
                space_s = '{:.0f}%/{:.0f}%ino'.format(pct, ipct)
            else:
                space_s = '?'
        except OSError:
            problem(key_base + '_fs', 'Sistema de archivos no disponible: {}'.format(path), 2)
            space_s = 'N/D'
            issues += 1
            ro = ro
        if ro:
            problem(key_base + '_ro', 'Montaje de solo lectura: {}'.format(path), 2)
            issues += 1
        rows.append('{} {:04o}{} {}'.format(path, mode, ' ro' if ro else '', space_s))
    details['tmp_dirs'] = '; '.join(rows) if rows else 'Sin datos'
    details['tmp_dirs_issues'] = issues


def run_systemd_failed_checks(cfg, problem, details):
    """Enrich systemd --failed units with description/result/restarts (read-only)."""
    if not cfg.get('systemd_failed_enabled', True) or not shutil.which('systemctl'):
        details['systemd_failed'] = 'desactivado' if not cfg.get('systemd_failed_enabled', True) else 'No disponible'
        return
    ignore_units = [
        str(x).strip().lower()
        for x in (cfg.get('systemd_ignore_units') or [
            'cloud-init.service', 'cloud-init-local.service',
            'cloud-config.service', 'cloud-final.service',
            'snap.lxd.activate.service',
        ])
        if str(x).strip()
    ]
    ignore_patterns = [
        str(x).strip().lower()
        for x in (cfg.get('systemd_ignore_patterns') or [
            'cloud-init', 'cloud-config', 'cloud-final',
            'snap.', '.activate.service',
        ])
        if str(x).strip()
    ]
    critical_patterns = [
        str(x).strip().lower()
        for x in (cfg.get('systemd_failed_critical_patterns') or [
            'httpd', 'apache', 'nginx', 'dovecot', 'postfix', 'mariadb', 'mysql',
            'postgresql', 'sshd', 'ssh.service', 'firewalld', 'network',
        ])
        if str(x).strip()
    ]
    rc, output = command(['systemctl', '--failed', '--no-legend', '--plain', '--no-pager'], 10)
    if rc != 0:
        details['systemd_failed'] = 'No disponible'
        return
    failed = []
    for line in output.splitlines():
        unit = line.split()[0] if line.strip() else ''
        if not (unit.endswith('.service') or unit.endswith('.timer')):
            continue
        if _unit_ignored(unit, ignore_units, ignore_patterns):
            continue
        failed.append(unit)
    rows = []
    for unit in failed[:20]:
        rc, show = command([
            'systemctl', 'show', unit,
            '--property=Description,ActiveState,SubState,Result,ExecMainStatus,ExecMainCode,'
            'ActiveEnterTimestamp,NRestarts',
            '--no-pager',
        ], 5)
        props = _parse_systemctl_show(show) if rc == 0 else {}
        desc = props.get('Description') or unit
        result = props.get('Result') or '?'
        status = props.get('ExecMainStatus') or ''
        code = props.get('ExecMainCode') or ''
        nrestarts = props.get('NRestarts') or '0'
        when = props.get('ActiveEnterTimestamp') or ''
        low = unit.lower()
        is_crit = any(p in low for p in critical_patterns)
        akey = 'systemd_failed_' + _safe_unit_key(unit)
        msg = 'Systemd failed: {} | {} | result={} exit={}/{} restarts={}'.format(
            unit, _clip_text(desc, 60), result, code, status, nrestarts).strip()
        if when:
            msg = '{} | {}'.format(msg, _clip_text(when, 40))
        if is_crit:
            msg = 'CRÍTICO: ' + msg
        problem(akey, _clip_text(msg, 280), 2)
        rows.append('{} ({})'.format(unit, result))
    if failed:
        extra = '' if len(failed) <= 6 else ' (+{} más)'.format(len(failed) - 6)
        details['systemd_failed'] = _clip_text(', '.join(rows[:6]) + extra, 160)
    else:
        details['systemd_failed'] = 'Ninguno'
    details['systemd_failed_count'] = len(failed)


def _temp_log_matches(line):
    return any(p.search(line) for p in _TEMP_LOG_PATTERNS)


def _iter_temp_log_files():
    seen = set()
    for pat in _TEMP_LOG_FILE_CANDIDATES:
        if '*' in pat:
            for path in glob.glob(pat):
                if path not in seen and os.path.isfile(path):
                    seen.add(path)
                    yield path
        elif os.path.isfile(pat) and pat not in seen:
            seen.add(pat)
            yield pat


def _read_file_incremental(path, cursor_entry, max_bytes=256 * 1024):
    """Return (new_lines, updated_cursor). cursor_entry: {ino, size, pos}."""
    cursor_entry = dict(cursor_entry or {})
    try:
        st = os.stat(path)
    except OSError:
        return [], {}
    ino, size = st.st_ino, st.st_size
    pos = int(cursor_entry.get('pos') or 0)
    if cursor_entry.get('ino') != ino or pos > size:
        pos = max(0, size - max_bytes)
    try:
        with open(path, 'rb') as fh:
            fh.seek(pos)
            data = fh.read(max_bytes)
            new_pos = fh.tell()
    except OSError:
        return [], {'ino': ino, 'size': size, 'pos': pos}
    text = data.decode('utf-8', errors='replace')
    lines = text.splitlines()
    return lines, {'ino': ino, 'size': size, 'pos': new_pos}


def run_temp_error_log_checks(cfg, state, problem, details):
    """Incremental scan of journal/files for temporary-file application errors."""
    if not cfg.get('temp_log_scan_enabled', True):
        details['temp_log_errors'] = 'desactivado'
        return
    cursor = state.setdefault('temp_log_cursor', {})
    if not isinstance(cursor, dict):
        cursor = {}
        state['temp_log_cursor'] = cursor
    hits = []
    # Journal units (short window; cursor by last timestamp string).
    units = cfg.get('temp_log_units') or [
        'httpd.service', 'httpd', 'apache2.service', 'nginx.service',
        'dovecot.service', 'php-fpm.service', 'php8.2-fpm.service',
    ]
    if shutil.which('journalctl'):
        since = cursor.get('journal_since') or '2 min ago'
        for unit in units[:12]:
            rc, out = command([
                'journalctl', '-u', str(unit), '--since', str(since),
                '--no-pager', '-o', 'short-iso',
            ], 8)
            if rc != 0 or not out.strip():
                continue
            for line in out.splitlines()[-200:]:
                if _temp_log_matches(line):
                    hits.append(('journal:' + str(unit), line.strip()[:180]))
        cursor['journal_since'] = datetime.datetime.now(datetime.timezone.utc).strftime(
            '%Y-%m-%d %H:%M:%S'
        )
    # File logs
    for path in list(_iter_temp_log_files())[:10]:
        key = 'file:' + path
        lines, new_c = _read_file_incremental(path, cursor.get(key))
        cursor[key] = new_c
        for line in lines[-200:]:
            if _temp_log_matches(line):
                hits.append((path, line.strip()[:180]))
    # Correlate with PrivateTmp incidents already recorded this cycle.
    pt_detail = str(details.get('private_tmp') or '')
    grouped = {}
    for src, line in hits[:30]:
        svc_hint = src
        for name in ('dovecot', 'httpd', 'apache', 'nginx', 'php-fpm', 'php', 'roundcube'):
            if name in (src + line).lower():
                svc_hint = name
                break
        grouped.setdefault(svc_hint, []).append(line)
    for svc, lines in list(grouped.items())[:8]:
        akey = 'temp_log_' + safe_check_name(svc)
        extra = ''
        if details.get('private_tmp_incidents'):
            if svc.lower() in pt_detail.lower():
                extra = ' (correlacionado con PrivateTmp)'
            else:
                extra = ' (posible relación con PrivateTmp)'
        problem(
            akey,
            'Errores de temporales en {}: {}{}'.format(svc, lines[0], extra),
            2,
        )
    if hits:
        details['temp_log_errors'] = '{} hallazgos'.format(len(hits))
    else:
        details['temp_log_errors'] = 'Ninguno'
    details['temp_log_hit_count'] = len(hits)


def ensure_nova_link(target=None, link=None):
    """Idempotent /usr/local/bin/nova → agent. Returns (status, detail)."""
    target = Path(target or TARGET)
    link = Path(link or NOVA_LINK)
    try:
        link.parent.mkdir(parents=True, exist_ok=True)
        if link.is_symlink() or link.exists():
            try:
                current = Path(os.readlink(str(link))) if link.is_symlink() else link.resolve()
            except OSError:
                current = None
            if current is not None and str(current) == str(target):
                return 'ok', str(link)
            if link.exists() and not link.is_symlink():
                return 'skip', 'existe y no es symlink: ' + str(link)
            try:
                link.unlink()
            except OSError as exc:
                return 'error', type(exc).__name__
        os.symlink(str(target), str(link))
        return 'created', str(link)
    except OSError as exc:
        return 'error', type(exc).__name__


# Presentation only: debounce thresholds remain independent of severity.
SEVERITY_ICONS = ('🟢', '🟡', '🔴', '🚨')
SEVERITY_LABELS = ('CORRECTO', 'ADVERTENCIA', 'ERROR', 'CRÍTICO')
UNAVAIL_ICON = '⚪'


def escape_html(value):
    return html.escape(str(value), quote=False)


def format_review_date(value):
    """Format saved ISO timestamp for display, without changing its timezone."""
    raw = str(value)
    for pattern in ('%Y-%m-%dT%H:%M:%S.%f', '%Y-%m-%dT%H:%M:%S'):
        try:
            return datetime.datetime.strptime(raw, pattern).strftime('%d/%m/%Y %H:%M:%S')
        except ValueError:
            pass
    return raw


def problem_severity(key, message):
    if key == 'host_ram_available_critical':
        return 3
    if key == 'host_cpu_critical':
        return 3
    if key == 'host_cpu_high':
        return 2
    if key == 'host_swap_pressure':
        return 3 if 'crítica' in message.lower() else 1
    if key.startswith('php_fpm_'):
        return 2
    if key.startswith('service_cpu_'):
        return 3 if 'crítico:' in message.lower() else 2
    if key.startswith('process_'):
        return 3 if 'crítico:' in message.lower() else 1
    if key.startswith('ssl_'):
        if message.startswith('SSL inválido'):
            return 2
        match = re.search(r'caduca en (-?\d+) días', message)
        return 2 if match and int(match.group(1)) <= 0 else 1
    if key.startswith('private_tmp_'):
        return 3
    if key.startswith('tmp_dir_'):
        return 2
    if key.startswith('temp_log_'):
        return 2
    if key.startswith('systemd_failed_'):
        return 3 if 'crítico:' in message.lower() else 2
    if key.startswith('web_'):
        low = message.lower()
        if 'crítico' in low or 'critical' in low:
            return 3
        if 'alto' in low or '| alto' in low:
            return 2
        return 1
    if key.startswith(('service_', 'docker_state_', 'docker_health_', 's3_',
                       'http_', 'checkd_', 'file_backup_')):
        return 2
    if key in ('docker_unavailable', 'plesk_backup_missing',
               'plesk_backup_age', 'plesk_backup_result', 'host_connectivity'):
        return 2
    return 1


def event_message(key, message, recovered=False):
    severity = 0 if recovered else problem_severity(key, message)
    title = 'RECUPERADO' if recovered else SEVERITY_LABELS[severity]
    return '{} <b>NOVA | {}</b>\n<b>{}</b>\n{}'.format(
        SEVERITY_ICONS[severity], escape_html(HOST), title,
        escape_html(message))


def detailed_report(cfg, state, problems):
    """HTML-escaped Telegram report, avoiding Markdown parsing issues."""
    d = state.get('advanced_details', {})
    info = state.get('report_details', {})
    esc = escape_html
    active = {k: v for k, v in state.get('alerts', {}).items()
              if v.get('notified')}
    active.update(problems)
    overall = max([problem_severity(k, v.get('message', ''))
                   for k, v in active.items()] or [0])
    row_keys = {
        'RAM utilizada': ('host_ram',),
        'RAM disponible': ('host_ram_available_',),
        'Swap': ('host_swap_pressure',),
        'Actividad swap': ('host_swap_pressure',),
        'CPU': ('host_cpu_',),
        'Carga 1/5/15 min': ('host_load',),
        'Carga por núcleo': ('host_load',),
        'Procesos bloqueados': ('host_blocked',),
        'I/O wait': ('host_iowait',),
        'CPU por servicio': ('service_cpu_',),
        'Procesos con más CPU': ('service_cpu_', 'host_cpu_'),
        'Procesos vigilados': ('process_',),
        'Procesos con más RAM': ('process_',),
        'PHP-FPM': ('php_fpm_',),
        'Ocupación PHP-FPM': ('php_fpm_',),
        'CPU pools PHP-FPM': ('php_fpm_', 'service_cpu_'),
        'Pools relevantes': ('php_fpm_',),
        'Pools PHP-FPM (total)': ('php_fpm_',),
        'Disco /': ('disk_root',),
        'Backup Plesk': ('plesk_backup_missing', 'plesk_backup_age'),
        'PMM': ('plesk_backup_result',),
        'S3': ('s3_',),
        'Certificados': ('ssl_',),
        'Contenedores': ('docker_state_', 'docker_unavailable'),
        'Memoria elevada': ('docker_memory_',),
        'Healthchecks': ('docker_health_',),
        'HTTP checks': ('http_',),
        'Backups ficheros': ('file_backup_',),
        'Hooks checks.d': ('checkd_',),
        'Directorios temporales': ('tmp_dir_',),
        'PrivateTmp': ('private_tmp_',),
        'Systemd failed': ('systemd_failed_',),
        'Errores temporales en logs': ('temp_log_',),
        'Salud web': ('web_',),
    }
    now = local_now(cfg)
    lines = ['{} <b>NOVA | INFORME DIARIO — {}</b>'.format(
                 SEVERITY_ICONS[overall], SEVERITY_LABELS[overall]),
             '🖥 <b>Servidor:</b> ' + esc(HOST),
             '🗓 <b>Fecha:</b> ' + now.strftime('%d/%m/%Y %H:%M'),
             '', '🧠 <b>MEMORIA Y SISTEMA</b>']
    def item(label, value):
        levels = [problem_severity(k, v.get('message', ''))
                  for k, v in active.items()
                  if any(k.startswith(prefix) for prefix in row_keys.get(label, ()))]
        unavailable = str(value) in (
            'Sin datos', 'No disponible', 'No instalado', 'desactivado', 'sin pools',
            'Actividad no disponible',
        ) or str(value).startswith('No disponible') or str(value).startswith('Actividad no disponible')
        level = max(levels or [1 if unavailable else 0])
        # A saved review date is informational, not a health verdict.
        # Real S3 incidents above retain their error severity.
        if label == 'S3' and not levels:
            lines.append('ℹ️ <b>S3:</b> ' + esc(value))
            return
        text = esc(value)
        if level:
            text = '<b>' + text + '</b>'
        lines.append('{} <b>{}:</b> {}'.format(SEVERITY_ICONS[level], esc(label), text))
    item('RAM utilizada', info.get('ram', 'Sin datos'))
    item('RAM disponible', '{} MB'.format(d['ram_available_mb']) if 'ram_available_mb' in d else 'Sin datos')
    item('Swap', '{}%'.format(d['swap_pct']) if 'swap_pct' in d else 'Sin datos')
    item('Actividad swap', '{} páginas desde última lectura'.format(d['swap_pages']) if 'swap_pages' in d else 'Sin datos')
    if 'cpu_pct' in d:
        item('CPU', '{}%'.format(d['cpu_pct']))
    else:
        item('CPU', d.get('cpu', 'No disponible') if d.get('cpu') else 'No disponible')
    item('Carga 1/5/15 min', ' / '.join(map(str, d['load'])) if 'load' in d else 'Sin datos')
    if 'load_per_cpu' in d:
        item('Carga por núcleo', '{}× ({} cores)'.format(d['load_per_cpu'], d.get('cpus', '?')))
    item('Procesos bloqueados', d.get('blocked', 'Sin datos'))
    item('I/O wait', '{}%'.format(d['iowait_pct']) if 'iowait_pct' in d else 'Sin datos')
    if isinstance(d.get('service_cpu'), dict) and d['service_cpu']:
        item(
            'CPU por servicio',
            ', '.join('{} {}%'.format(k, v) for k, v in list(d['service_cpu'].items())[:6]),
        )
    elif d.get('service_cpu') == 'No disponible' or d.get('service_cpu_error'):
        item('CPU por servicio', 'No disponible')
    if d.get('top_cpu_processes'):
        item(
            'Procesos con más CPU',
            ', '.join('{} {:.0f}%'.format(x['name'], x['pct']) for x in d['top_cpu_processes'][:5]),
        )
    if d.get('php_fpm_pool_cpu'):
        item(
            'CPU pools PHP-FPM',
            ', '.join('{} {:.0f}%'.format(k, v) for k, v in list(d['php_fpm_pool_cpu'].items())[:6]),
        )
    item('Procesos vigilados', d.get('processes', 'Sin datos'))
    if d.get('top_processes'):
        item('Procesos con más RAM', ', '.join('{} {} MB'.format(x['name'], x['mb']) for x in d['top_processes']))
    if d.get('php_fpm'):
        item('PHP-FPM', d.get('php_fpm'))
    elif d.get('php_fpm_error'):
        item('PHP-FPM', 'No disponible')
    if d.get('php_fpm_occupancy'):
        item('Ocupación PHP-FPM', d.get('php_fpm_occupancy'))
    report_pools = d.get('php_fpm_pools_report') or []
    if report_pools:
        item(
            'Pools relevantes',
            ' · '.join(format_php_fpm_pool_line(r) for r in report_pools),
        )
    elif d.get('php_fpm_pool_count'):
        item('Pools PHP-FPM (total)', str(d.get('php_fpm_pool_count')))
    lines.extend(['', '💽 <b>ALMACENAMIENTO Y BACKUPS</b>'])
    item('Disco /', info.get('disk', 'Sin datos'))
    item('Backup Plesk', info.get('backup', 'No disponible'))
    item('PMM', info.get('pmm', 'Sin datos'))
    if cfg.get('s3_enabled'):
        item('S3', 'Última revisión: ' + format_review_date(state.get('last_run_s3', 'Sin datos')))
    lines.extend(['', '🔐 <b>SEGURIDAD SSL</b>'])
    item('Certificados', info.get('ssl', 'Sin datos'))
    lines.extend(['', '🐳 <b>DOCKER</b>'])
    item('Contenedores', info.get('docker', 'No instalado'))
    item('Memoria elevada', info.get('docker_memory', 'Sin datos'))
    item('Healthchecks', info.get('docker_health', 'Sin datos'))
    lines.extend(['', '🔌 <b>CHECKS EXTERNOS</b>'])
    item('HTTP checks', info.get('http_checks', 'Sin datos'))
    item('Backups ficheros', info.get('file_backups', 'Sin datos'))
    item('Hooks checks.d', info.get('checks_d', 'Sin datos'))
    lines.extend(['', '🛡 <b>SEGURIDAD Y SALUD DEL SISTEMA</b>'])
    item('Directorios temporales', _clip_text(info.get('tmp_dirs', 'Sin datos'), 140))
    item('PrivateTmp', _clip_text(info.get('private_tmp', 'Sin datos'), 140))
    failed_n = info.get('systemd_failed_count')
    failed_label = info.get('systemd_failed', 'Sin datos')
    if isinstance(failed_n, int) and failed_n > 6:
        failed_label = '{} ({} unidades)'.format(_clip_text(failed_label, 100), failed_n)
    item('Systemd failed', _clip_text(failed_label, 140))
    item('Errores temporales en logs', _clip_text(info.get('temp_log_errors', 'Sin datos'), 100))
    for _wh_line in web_health_report_lines(state):
        lines.append(_wh_line)
    # 1.4.1 backlog placeholders (not monitored yet).
    for label in ('Auditd', 'Logrotate', 'Journald', 'Cloud-init'):
        lines.append('{} <b>{}:</b> No disponible'.format(UNAVAIL_ICON, esc(label)))
    lines.extend(['', '<b>INCIDENCIAS</b>'])
    notified = sum(1 for v in state.get('alerts', {}).values() if v.get('notified'))
    lines.append('Alertas notificadas activas: {}'.format(notified))
    if active:
        ranked = sorted(active.items(), key=lambda pair: (
            -problem_severity(pair[0], pair[1].get('message', '')), pair[0]))
        max_incidents = int(cfg.get('report_max_incidents', 12))
        shown = ranked[:max_incidents]
        for key, data in shown:
            message = _clip_text(data.get('message', ''), 220)
            severity = problem_severity(key, data.get('message', ''))
            lines.append('{} <b>{}: {}</b>'.format(
                SEVERITY_ICONS[severity], SEVERITY_LABELS[severity], esc(message)))
        omitted = len(ranked) - len(shown)
        if omitted > 0:
            lines.append('… y {} incidencias más (omitidas por longitud)'.format(omitted))
    else:
        lines.append('🟢 Sin incidencias detectadas en los datos disponibles')
    return fit_telegram_message('\n'.join(lines))


# ---------------------------------------------------------------------------
# Web Health Monitor (1.5.0) — solo lectura. No repara, no toca Apache/nginx/PHP/WP.
# Las comprobaciones HTTP se originan en ESTE servidor: no prueban disponibilidad
# desde Internet. Primera pasada de logs = línea base (sin alertar histórico).
# ---------------------------------------------------------------------------

_WH_DOMAIN_RE = re.compile(
    r'^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$'
)
_WH_LOG_ROOTS = (
    '/var/www/vhosts/',
    '/var/log/httpd/',
    '/var/log/apache2/',
    '/var/log/nginx/',
    '/var/log/php',
    '/var/log/mysql',
    '/var/log/mariadb',
    '/var/log/mysqld.log',
)
_WH_SECRET_PATTERNS = (
    re.compile(r'(?i)(password|passwd|pwd|secret|token|api[_-]?key|authorization|cookie)\s*[:=]\s*\S+'),
    re.compile(r'(?i)(bearer\s+)[a-z0-9._\-]+'),
    re.compile(r'(?i)(mysql|mysqli|pgsql)://[^@\s]+@'),
    re.compile(r'(?i)(session[_-]?id|phpsessid|wordpress_logged_in[^=]*)=[^;\s]+'),
    re.compile(r'(?i)(set-cookie:\s*)[^\r\n]+'),
)
_WH_ERROR_PAGE_DEFAULTS = (
    'internal server error',
    'error establishing a database connection',
    'briefly unavailable for scheduled maintenance',
    'there has been a critical error on this website',
    'wordpress › error',
    'ah01071: got error',
    '503 service unavailable',
    '502 bad gateway',
)
_WH_WP_PLUGIN_RE = re.compile(r'wp-content/plugins/([^/\'"\s]+)', re.I)
_WH_WP_THEME_RE = re.compile(r'wp-content/themes/([^/\'"\s]+)', re.I)
_WH_SEVERITY_RANK = {'info': 0, 'medium': 1, 'high': 2, 'critical': 3}
_WH_SEVERITY_ES = {
    'info': 'INFORMATIVO', 'medium': 'MEDIO', 'high': 'ALTO', 'critical': 'CRÍTICO',
}


def web_health_valid_domain(name):
    text = str(name or '').strip().lower().rstrip('.')
    if not text or '/' in text or '..' in text or ' ' in text:
        return False
    return bool(_WH_DOMAIN_RE.match(text))


def _wh_cfg_get(cfg, key):
    defaults = web_health_defaults()
    if key in cfg:
        return cfg.get(key)
    return defaults.get(key)


def web_health_enabled(cfg):
    return bool(_wh_cfg_get(cfg, 'web_health_enabled'))


def _wh_rule(rid, category, severity, patterns, title, explanation, impact,
             causes, actions, commands, confidence='media', correlate=None,
             threshold=1, group=300, false_positives=''):
    return {
        'id': rid,
        'name': rid,
        'category': category,
        'severity': severity,
        'patterns': patterns,
        'title': title,
        'explanation': explanation,
        'impact': impact,
        'causes': causes,
        'actions': actions,
        'commands': commands,
        'confidence': confidence,
        'correlate': correlate or [],
        'threshold': threshold,
        'group_seconds': group,
        'false_positives': false_positives,
    }


def web_health_builtin_rules():
    """Catálogo determinista. Separado del flujo de checks del host."""
    R = _wh_rule
    rules = [
        R('http_dns', 'disponibilidad', 'high', [r'HTTP local .* DNS', r'error_class.: .dns'],
          'No se resuelve el nombre DNS del dominio',
          'Este servidor no pudo traducir el nombre del dominio a una IP.',
          'Si el DNS público también falla, los visitantes no llegan a la web.',
          ['Zona DNS', 'Registro A/AAAA ausente', 'Resolutor local'],
          ['Comprobar dig/host del dominio'],
          ['clear', 'getent hosts DOMINIO'], 'alta'),
        R('http_tls', 'disponibilidad', 'high', [r'HTTP local .* certif', r'ssl handshake', r'certificate verify failed', r'certificate has expired', r'certificate is not yet valid'],
          'Falló la negociación TLS o el certificado',
          'La conexión HTTPS no se pudo establecer con un certificado válido.',
          'Los navegadores pueden mostrar un aviso de seguridad o no cargar la web.',
          ['Certificado caducado', 'Nombre que no coincide', 'Cadena incompleta'],
          ['Revisar el certificado del dominio'],
          ['clear', 'echo | openssl s_client -connect DOMINIO:443 -servername DOMINIO 2>/dev/null | openssl x509 -noout -dates'],
          'alta'),
        R('http_timeout', 'disponibilidad', 'high', [r'timeout de conexión', r'HTTP local .* timeout'],
          'La comprobación HTTP agotó el tiempo de espera',
          'Este servidor no obtuvo respuesta a tiempo.',
          'La web puede estar saturada o filtrada.',
          ['Servicio lento', 'Firewall local', 'PHP bloqueado'],
          ['Revisar carga y error_log'],
          ['clear', 'curl -I -m 8 https://DOMINIO/'], 'media'),
        R('http_refused', 'disponibilidad', 'critical', [r'conexión rechazada', r'Connection refused'],
          'El puerto web rechazó la conexión',
          'Nadie acepta conexiones en 80/443 en el destino comprobado desde este servidor.',
          'La web no carga.',
          ['nginx/Apache parados', 'Puerto no escuchando'],
          ['Comprobar que el servicio web está activo'],
          ['clear', 'ss -lntp | grep -E ":80|:443"'], 'alta'),
        R('http_empty', 'disponibilidad', 'medium', [r'respuesta vacía'],
          'La web respondió sin contenido',
          'Hubo respuesta HTTP pero el cuerpo estaba vacío. No siempre es una caída.',
          'Los visitantes pueden ver una página en blanco.',
          ['Aplicación que cierra pronto', 'Proxy'],
          ['Repetir la petición y revisar logs'],
          ['clear', 'curl -sS -D- -o /dev/null -m 8 https://DOMINIO/'], 'media'),
        R('http_redirect_loop', 'disponibilidad', 'high', [r'bucle de redirecciones'],
          'La web entra en un bucle de redirecciones',
          'Las redirecciones se apuntan entre sí y el navegador no llega al contenido.',
          'La web no carga.',
          ['HTTP/HTTPS mal combinados', 'www y no-www'],
          ['Seguir las redirecciones'],
          ['clear', 'curl -I -L -m 8 https://DOMINIO/'], 'alta'),
        R('http_app_error', 'disponibilidad', 'high', [r'página de error con HTTP'],
          'La web devolvió HTTP correcto pero el contenido es una página de error',
          'Un código 200 no garantiza que la aplicación funcione. El HTML contiene un patrón de error conocido.',
          'Los visitantes ven un error aunque el código HTTP parezca correcto.',
          ['Error de WordPress', 'Mantenimiento', 'Fallo de base de datos'],
          ['Leer el cuerpo y el error_log'],
          ['clear', 'curl -sS -m 8 https://DOMINIO/ | head'], 'alta'),
        R('http_500', 'disponibilidad', 'high', [r'\bHTTP/\d\.\d" 500\b', r'\bstatus[=:] ?500\b'],
          'La web devolvió un error interno (HTTP 500)',
          'El servidor recibió la petición pero la aplicación o PHP falló al generar la página.',
          'Los visitantes pueden ver una página de error en lugar del contenido.',
          ['Error fatal de PHP o de un plugin', 'Fallo de base de datos', 'Regla de firewall cortando la respuesta'],
          ['Revisar error_log del dominio', 'Comprobar PHP-FPM y MySQL'],
          ['clear', 'tail -n 80 /var/www/vhosts/system/DOMINIO/logs/error_log'],
          'alta', ['php_fatal', 'modsec_body', 'db_connect'], 2),
        R('http_502', 'disponibilidad', 'high', [r'\bHTTP/\d\.\d" 502\b', r'502 Bad Gateway'],
          'La web devolvió HTTP 502 (puerta de enlace incorrecta)',
          'El proxy (normalmente nginx) no obtuvo una respuesta válida de Apache o PHP.',
          'La web puede estar caída o intermitente para los visitantes.',
          ['Apache o PHP-FPM detenidos o saturados', 'Socket PHP inexistente'],
          ['Comprobar nginx, Apache y PHP-FPM'],
          ['clear', 'systemctl is-active nginx httpd apache2'], 'alta', ['fpm_down', 'apache_down'], 2),
        R('http_503', 'disponibilidad', 'high', [r'\bHTTP/\d\.\d" 503\b', r'503 Service'],
          'La web devolvió HTTP 503 (servicio no disponible)',
          'El servicio se declara temporalmente incapaz de atender. A veces es mantenimiento; si persiste, es una caída.',
          'Los usuarios no pueden usar la web mientras dure.',
          ['Mantenimiento', 'Saturación', 'PHP-FPM sin procesos libres'],
          ['Confirmar si hay mantenimiento programado', 'Revisar carga y PHP-FPM'],
          ['clear', 'systemctl --failed --no-pager'], 'media', ['fpm_max_children'], 2),
        R('http_504', 'disponibilidad', 'high', [r'\bHTTP/\d\.\d" 504\b', r'504 Gateway'],
          'La web agotó el tiempo de espera (HTTP 504)',
          'Una capa intermedia esperó demasiado a Apache o PHP y cortó la petición.',
          'Páginas lentas o que no llegan a cargar.',
          ['Consultas lentas', 'PHP-FPM saturado', 'Backend bloqueado'],
          ['Revisar slow log y ocupación PHP-FPM'],
          ['clear', 'tail -n 50 /var/www/vhosts/system/DOMINIO/logs/proxy_error_log'],
          'alta', ['fpm_max_children', 'upstream_timeout'], 2),
        R('php_fatal', 'php', 'high',
          [r'PHP Fatal error', r'PHP Parse error', r'Uncaught (?:Error|Exception|TypeError)'],
          'PHP detuvo la ejecución por un error fatal',
          'El intérprete PHP encontró un fallo del que no pudo recuperarse. La petición suele terminar en error 500.',
          'La página o una función concreta deja de funcionar.',
          ['Plugin o tema incompatible', 'Fichero PHP corrupto o ausente', 'Límite de memoria'],
          ['Identificar el fichero y el plugin citados en el mensaje', 'No actualizar nada de forma automática'],
          ['clear', 'grep -E "Fatal error|Parse error" /var/www/vhosts/system/DOMINIO/logs/error_log | tail'],
          'alta', [], 1),
        R('php_warning', 'php', 'medium', [r'PHP Warning'],
          'PHP registró un aviso (Warning)',
          'PHP continuó ejecutando, pero algo no fue como se esperaba. Un aviso aislado rara vez tumba la web; muchos avisos seguidos sí pueden degradarla.',
          'Posible degradación o funciones incompletas. Impacto no confirmado si es aislado.',
          ['Variable indefinida', 'Recurso ausente', 'Plugin antiguo'],
          ['Agrupar avisos repetidos', 'Relacionar con el plugin si aparece la ruta'],
          ['clear', 'grep "PHP Warning" /var/www/vhosts/system/DOMINIO/logs/error_log | tail'],
          'media', [], 20, 300, 'Avisos aislados de crawlers o código antiguo'),
        R('php_notice', 'php', 'info', [r'PHP Notice', r'PHP Deprecated', r'Undefined array key',
                                       r'Undefined variable', r'Undefined index'],
          'PHP registró un aviso menor (Notice/Deprecated)',
          'Son avisos de calidad de código. Por sí solos no demuestran que la web esté caída.',
          'Impacto operativo no confirmado.',
          ['Código no actualizado a la versión de PHP'],
          ['Revisar solo si coinciden con fallos HTTP'],
          ['clear', 'grep -E "PHP (Notice|Deprecated)" /var/www/vhosts/system/DOMINIO/logs/error_log | tail'],
          'media', [], 50, 300, 'Muy habituales en WordPress antiguo'),
        R('php_memory', 'php', 'high', [r'Allowed memory size of \d+ bytes exhausted'],
          'PHP agotó la memoria permitida',
          'El script pidió más memoria de la configurada y PHP lo detuvo.',
          'La página afectada no se completa; puede provocar HTTP 500.',
          ['Importación pesada', 'Plugin con fuga de memoria', 'Límite demasiado bajo'],
          ['Ver qué script aparece en el error', 'Revisar memory_limit del dominio'],
          ['clear', 'grep "Allowed memory size" /var/www/vhosts/system/DOMINIO/logs/error_log | tail'],
          'alta'),
        R('php_timeout', 'php', 'high', [r'Maximum execution time of \d+ seconds exceeded'],
          'PHP superó el tiempo máximo de ejecución',
          'El script tardó más de lo permitido y fue abortado.',
          'La petición falla o queda a medias.',
          ['Proceso externo lento', 'Consulta pesada', 'Bucle'],
          ['Identificar el script', 'Revisar MySQL y llamadas externas'],
          ['clear', 'grep "Maximum execution time" /var/www/vhosts/system/DOMINIO/logs/error_log | tail'],
          'alta'),
        R('php_null', 'php', 'medium',
          [r'Attempt to read property .+ on null', r'Call to a member function .+ on null',
           r'Call to undefined function', r'Undefined constant'],
          'PHP intentó usar un objeto, función o constante que no existía',
          'El código esperaba un valor que no estaba disponible. Suele romper esa petición.',
          'Función concreta de la web puede fallar.',
          ['Plugin incompatible con la versión de PHP o de WordPress'],
          ['Anotar plugin/tema si aparece la ruta wp-content'],
          ['clear', 'grep -E "on null|undefined function" /var/www/vhosts/system/DOMINIO/logs/error_log | tail'],
          'media'),
        R('php_perm', 'php', 'high', [r'PHP (?:Warning|Fatal).*(?:Permission denied|Failed to open stream)'],
          'PHP no pudo leer o escribir un fichero',
          'Faltan permisos o el fichero no existe. No implica por sí solo un compromiso.',
          'Cargas, caché o actualizaciones pueden fallar.',
          ['Permisos incorrectos', 'Fichero borrado', 'open_basedir'],
          ['Comprobar propietario y ruta citada'],
          ['clear', 'ls -ld /var/www/vhosts/DOMINIO/httpdocs'], 'media'),
        R('ah01071', 'php-fpm', 'high', [r'AH01071'],
          'Apache no pudo hablar con PHP (AH01071)',
          'Apache delegó el PHP y recibió un error de FastCGI. El código solo no dice la causa: hay que leer el mensaje asociado.',
          'Las páginas PHP pueden devolver 500 o 503.',
          ['PHP-FPM caído o saturado', 'Script fatal', 'Socket ausente'],
          ['Leer el texto junto a AH01071', 'Comprobar el pool PHP-FPM del dominio'],
          ['clear', 'grep AH01071 /var/www/vhosts/system/DOMINIO/logs/error_log | tail'],
          'media', ['php_fatal', 'fpm_max_children', 'fpm_socket']),
        R('ah01075', 'php-fpm', 'high', [r'AH01075'],
          'Apache recibió un error al leer la respuesta PHP (AH01075)',
          'AH01075 es genérico: Apache no obtuvo una respuesta FastCGI completa. La causa real está en el mensaje y en los eventos cercanos, no en el código solo.',
          'La petición del visitante puede acabar en HTTP 500.',
          ['PHP-FPM cerró la conexión', 'El firewall cortó un cuerpo de respuesta demasiado grande', 'Timeout'],
          ['Buscar en el mismo intervalo errores de ModSecurity o PHP-FPM', 'No atribuir una causa única sin esas evidencias'],
          ['clear', 'grep -E "AH01075|Response body too large" /var/www/vhosts/system/DOMINIO/logs/*error* | tail'],
          'media', ['modsec_body', 'fpm_max_children', 'upstream_timeout']),
        R('ah01067', 'php-fpm', 'high', [r'AH01067'],
          'Apache no pudo iniciar la conexión FastCGI (AH01067)',
          'Apache no llegó a establecer el diálogo con PHP.',
          'Las páginas PHP no se generan.',
          ['Socket o puerto PHP-FPM incorrecto', 'Servicio PHP-FPM parado'],
          ['Comprobar que el pool del dominio está activo'],
          ['clear', 'ls -l /var/www/vhosts/system/DOMINIO/php-fpm.sock'], 'media', ['fpm_socket']),
        R('ah02454', 'php-fpm', 'medium', [r'AH02454'],
          'Apache no encontró un handler FastCGI (AH02454)',
          'Falta la configuración del handler PHP para esa petición.',
          'Algunas URLs PHP pueden no ejecutarse.',
          ['Handler PHP desasignado', 'Cambio de versión PHP incompleto'],
          ['Revisar el handler PHP del dominio'],
          ['clear', 'plesk bin site -i DOMINIO'], 'media'),
        R('fpm_socket', 'php-fpm', 'high',
          [r'No such file or directory.*php-fpm', r'failed to connect to.*fpm',
           r'FastCGI: failed to connect', r'Connection refused.*9000'],
          'No se encuentra o no responde el socket/puerto de PHP-FPM',
          'El servidor web intentó pasar el PHP a FPM y no había nadie escuchando.',
          'La web PHP queda inaccesible.',
          ['Pool parado', 'Ruta de socket distinta tras un cambio'],
          ['Comprobar el servicio PHP-FPM y el socket del dominio'],
          ['clear', 'systemctl status php-fpm --no-pager'], 'alta'),
        R('fpm_max_children', 'php-fpm', 'high',
          [r'server reached pm\.max_children', r'max_children'],
          'PHP-FPM alcanzó el máximo de procesos simultáneos',
          'Todos los trabajadores PHP del pool estaban ocupados. Las peticiones nuevas esperan o fallan.',
          'Lentitud generalizada o HTTP 504 en ese dominio o pool.',
          ['Pico de tráfico', 'Scripts lentos', 'Límite pm.max_children bajo'],
          ['Ver ocupación del pool', 'Revisar consultas lentas'],
          ['clear', 'grep max_children /var/log/php-fpm/* /var/www/vhosts/system/*/logs/* 2>/dev/null | tail'],
          'alta', ['http_504', 'upstream_timeout']),
        R('fpm_timeout', 'php-fpm', 'high',
          [r'FastCGI timeout', r'FastCGI: comm with server.*failed', r'Failed to read FastCGI header',
           r'FastCGI: incomplete headers', r'Connection reset.*fcgi'],
          'La comunicación FastCGI se cortó o expiró',
          'Apache o nginx no completaron el intercambio con PHP.',
          'Páginas PHP incompletas o con error.',
          ['PHP-FPM saturado', 'Script colgado', 'Reinicio del pool'],
          ['Correlacionar con max_children y errores fatales'],
          ['clear', 'tail -n 50 /var/www/vhosts/system/DOMINIO/logs/error_log'], 'media'),
        R('upstream_timeout', 'web', 'high',
          [r'upstream timed out', r'upstream prematurely closed', r'no live upstreams',
           r'connect\(\) failed.*upstream'],
          'El proxy no obtuvo respuesta a tiempo del backend',
          'nginx (u otro proxy) esperó a Apache/PHP y la conexión falló o se cerró antes de tiempo.',
          'HTTP 502/504 o páginas en blanco.',
          ['Apache saturado', 'PHP lento', 'Backend reiniciándose'],
          ['Comprobar Apache, PHP-FPM y carga'],
          ['clear', 'tail -n 40 /var/log/nginx/error.log'], 'alta', ['fpm_max_children']),
        R('apache_internal', 'web', 'medium',
          [r'Internal recursion', r'redirect cycle', r'AH00124', r'Request exceeded the limit'],
          'Apache detectó un ciclo interno o un fallo de proceso',
          'Una redirección interna no termina o un proceso del servidor web falló.',
          'Algunas URLs pueden no resolver.',
          ['Reglas de reescritura', 'Fallo del worker'],
          ['Revisar .htaccess y error_log'],
          ['clear', 'tail -n 40 /var/www/vhosts/system/DOMINIO/logs/error_log'], 'media'),
        R('too_many_files', 'sistema', 'high', [r'Too many open files', r'AH00023', r'errno 24'],
          'El proceso se quedó sin descriptores de fichero',
          'El servidor web o PHP no puede abrir más ficheros o sockets.',
          'Nuevas conexiones pueden ser rechazadas.',
          ['Límite ulimit bajo', 'Fuga de conexiones'],
          ['Comprobar límites del servicio'],
          ['clear', 'systemctl show httpd -p LimitNOFILE'], 'alta'),
        R('segfault', 'sistema', 'high', [r'Segmentation fault', r'signal 11', r'AH00051'],
          'Un proceso del servidor web terminó de forma abrupta',
          'El sistema registró un fallo grave del proceso (segfault o hijo muerto). Hace falta ver si se repite.',
          'Peticiones en curso se cortan; si el servicio no rearranca, la web cae.',
          ['Módulo defectuoso', 'Falta de memoria'],
          ['Comprobar systemd y dmesg'],
          ['clear', 'dmesg -T | tail -n 30'], 'media'),
        R('modsec_body', 'modsecurity', 'high',
          [r'Response body too large', r'Response body \(.*\) is larger than the configured limit',
           r'SecResponseBodyLimit'],
          'El firewall cortó una respuesta por superar el tamaño permitido',
          'ModSecurity rechazó el cuerpo de la respuesta porque supera el límite configurado (a menudo 1 MiB). No es un ataque: es un límite de tamaño. Apache suele registrar después AH01075 y el visitante puede ver HTTP 500.',
          'Páginas o descargas grandes pueden fallar aunque la aplicación esté bien.',
          ['Límite SecResponseBodyLimit demasiado bajo para esa aplicación', 'Exportación o listado muy grande'],
          ['Confirmar el límite y el tamaño de la respuesta', 'No desactivar el firewall de forma global'],
          ['clear', 'grep -i "Response body too large" /var/www/vhosts/system/DOMINIO/logs/* | tail'],
          'alta', ['ah01075', 'http_500']),
        R('modsec_req_body', 'modsecurity', 'medium', [r'Request body too large', r'SecRequestBodyLimit'],
          'El firewall rechazó una petición por cuerpo demasiado grande',
          'La subida o el POST superó el tamaño permitido por ModSecurity.',
          'Formularios o subidas grandes pueden fallar.',
          ['Límite bajo para esa aplicación', 'Subida legítima grande'],
          ['Revisar el límite del dominio'],
          ['clear', 'grep -i "Request body too large" /var/www/vhosts/system/DOMINIO/logs/* | tail'],
          'alta'),
        R('modsec_denied', 'modsecurity', 'info',
          [r'ModSecurity: Access denied', r'ModSecurity: Warning\..*Access denied'],
          'ModSecurity bloqueó una petición',
          'El firewall denegó el acceso. En la mayoría de casos es un sondeo o ataque automatizado bloqueado correctamente. Solo es relevante si coincide con fallos de usuarios legítimos.',
          'Un atacante no llega a la aplicación. Un falso positivo podría impedir una acción legítima.',
          ['Regla OWASP', 'Falso positivo de un plugin'],
          ['No generar una alerta por cada bloqueo', 'Investigar solo si hay quejas o errores 403 masivos en URLs reales'],
          ['clear', 'grep "Access denied" /var/www/vhosts/system/DOMINIO/logs/* | tail'],
          'media', [], 1, 300, 'Escaneos masivos de Internet'),
        R('modsec_engine', 'modsecurity', 'medium',
          [r'ModSecurity: Failed to', r'rules failed to load', r'ModSecurity: collection_store'],
          'ModSecurity tuvo un error de procesamiento',
          'El motor del firewall no pudo evaluar o registrar una regla con normalidad.',
          'Puede dejar pasar tráfico o bloquear de más, según el fallo.',
          ['Regla mal formada', 'Disco lleno en el directorio de auditoría'],
          ['Revisar el log de ModSecurity y el espacio en disco'],
          ['clear', 'tail -n 40 /var/log/modsec_audit.log'], 'media'),
        R('db_gone', 'bbdd', 'critical', [r'MySQL server has gone away', r'server has gone away'],
          'La aplicación perdió la conexión con MySQL/MariaDB',
          'La base de datos cerró la conexión o no respondió a tiempo.',
          'WordPress y otras apps suelen mostrar error de conexión o HTTP 500.',
          ['MySQL reiniciado', 'Timeout', 'Paquete demasiado grande'],
          ['Comprobar que mysqld/mariadb está activo'],
          ['clear', 'systemctl is-active mariadb mysql mysqld'], 'alta'),
        R('db_too_many', 'bbdd', 'critical', [r'Too many connections'],
          'MySQL/MariaDB alcanzó el máximo de conexiones',
          'No quedan conexiones libres para nuevas peticiones.',
          'Las webs que usan base de datos pueden caer a la vez.',
          ['Pico de tráfico', 'Conexiones no cerradas', 'max_connections bajo'],
          ['Ver procesos MySQL y consumo'],
          ['clear', 'mysqladmin processlist'], 'alta'),
        R('db_connect', 'bbdd', 'critical',
          [r'Error establishing a database connection', r'Can\'t connect to (?:local )?MySQL',
           r'Connection refused.*3306', r'Access denied for user'],
          'La aplicación no pudo conectar con la base de datos',
          'PHP no estableció sesión con MySQL. Puede ser servicio caído, credenciales o permisos. Un "Access denied" no demuestra un ataque.',
          'La web dinámica deja de funcionar.',
          ['Servicio parado', 'Credenciales cambiadas', 'Socket ausente'],
          ['Comprobar servicio y socket', 'No volcar contraseñas en tickets'],
          ['clear', 'systemctl is-active mariadb mysql mysqld'], 'alta'),
        R('db_lock', 'bbdd', 'medium', [r'Lock wait timeout', r'Deadlock found'],
          'La base de datos tuvo un bloqueo o un interbloqueo',
          'Dos operaciones se esperaron demasiado o se cruzaron. Suele ser transitorio.',
          'Algunas acciones (pedidos, login) pueden fallar de forma aislada.',
          ['Consultas lentas', 'Tablas muy escritas'],
          ['Revisar si se repite y qué plugin escribe'],
          ['clear', 'grep -E "Deadlock|Lock wait" /var/log/mysql/* /var/log/mariadb/* 2>/dev/null | tail'],
          'media'),
        R('wp_critical', 'wordpress', 'high',
          [r'There has been a critical error on this website', r'WordPress database error'],
          'WordPress mostró un error crítico',
          'WordPress detuvo la carga por un fallo grave. El componente donde se ve el error no siempre es el que lo provoca.',
          'Los visitantes pueden ver solo el mensaje de error crítico.',
          ['Plugin o tema', 'PHP incompatible', 'Base de datos'],
          ['Mirar el fatal de PHP asociado y la ruta wp-content'],
          ['clear', 'tail -n 50 /var/www/vhosts/DOMINIO/httpdocs/wp-content/debug.log'],
          'alta', ['php_fatal', 'db_connect']),
        R('wp_maint', 'wordpress', 'medium',
          [r'briefly unavailable for scheduled maintenance', r'\.maintenance'],
          'WordPress parece estar en modo mantenimiento',
          'WordPress muestra mantenimiento durante actualizaciones. Si el fichero .maintenance se queda, la web sigue cerrada.',
          'Los visitantes no ven el sitio mientras dure.',
          ['Actualización a medias', 'Fichero .maintenance residual'],
          ['Comprobar si existe .maintenance y su fecha'],
          ['clear', 'ls -l /var/www/vhosts/DOMINIO/httpdocs/.maintenance'], 'media'),
        R('wp_missing', 'wordpress', 'critical',
          [r'Failed opening required.*wp-settings\.php', r'wp-config\.php.*No such file'],
          'Faltan ficheros esenciales de WordPress',
          'El PHP no encuentra un fichero imprescindible del núcleo o de la configuración.',
          'WordPress no arranca.',
          ['Despliegue incompleto', 'Borrado accidental'],
          ['Comprobar httpdocs sin modificar nada'],
          ['clear', 'ls /var/www/vhosts/DOMINIO/httpdocs/wp-settings.php'], 'alta'),
        R('oom', 'sistema', 'critical', [r'Out of memory: Kill', r'oom-kill', r'Killed process'],
          'El sistema mató un proceso por falta de memoria',
          'El kernel OOM Killer terminó un proceso para proteger el servidor. Hay que ver cuál fue y si era web, PHP o MySQL.',
          'Si cae MySQL, PHP-FPM o el servidor web, varias webs pueden verse afectadas.',
          ['Falta de RAM', 'Proceso desbocado'],
          ['Identificar el proceso matado en dmesg'],
          ['clear', 'dmesg -T | grep -i -E "oom|killed process" | tail'], 'alta'),
        R('disk_full', 'sistema', 'critical',
          [r'No space left on device', r'Disk quota exceeded', r'disk full'],
          'No queda espacio o cuota de disco',
          'El sistema no puede escribir. Logs, sesiones, base de datos y actualizaciones pueden fallar.',
          'Impacto operativo amplio, no solo de una web.',
          ['Disco lleno', 'Cuota del usuario Plesk', 'Inodos agotados'],
          ['Comprobar espacio e inodos'],
          ['clear', 'df -h; df -i'], 'alta'),
        R('fs_readonly', 'sistema', 'critical', [r'Read-only file system', r'filesystem is read-only'],
          'El sistema de ficheros está en solo lectura',
          'Linux remontó el disco en solo lectura, normalmente tras un error de E/S.',
          'Las webs no pueden escribir caché, sesiones ni datos.',
          ['Error de disco', 'Corrupción'],
          ['Revisar dmesg y montajes'],
          ['clear', 'findmnt -no OPTIONS /'], 'alta'),
        R('io_error', 'sistema', 'high', [r'I/O error', r'Buffer I/O error', r'blk_update_request'],
          'Hay errores de entrada/salida en disco',
          'El kernel no pudo leer o escribir un bloque. Puede preceder a un sistema de solo lectura.',
          'Cualquier servicio del servidor puede degradarse.',
          ['Disco degradado', 'Problema de almacenamiento'],
          ['Revisar dmesg y SMART si está disponible'],
          ['clear', 'dmesg -T | grep -i "I/O error" | tail'], 'media'),
    ]
    return rules


def web_health_classify_line(line, rules):
    text = str(line or '')
    hits = []
    for rule in rules:
        if any(p.search(text) for p in rule['_compiled']):
            hits.append(rule)
    return hits


def _wh_component_from_line(line):
    plugin = _WH_WP_PLUGIN_RE.search(line or '')
    theme = _WH_WP_THEME_RE.search(line or '')
    if plugin:
        return 'plugin:' + plugin.group(1)
    if theme:
        return 'tema:' + theme.group(1)
    return ''


def web_health_join_multiline(lines):
    events = []
    buf = ''
    for line in lines:
        if buf and (line.startswith(' ') or line.startswith('\t') or line.startswith('#')):
            buf += ' ' + line.strip()
            continue
        if buf:
            events.append(buf)
        buf = line
    if buf:
        events.append(buf)
    return events


def web_health_global_incident(http_results, host_evidence):
    failed = [d for d, r in http_results.items() if r and not r.get('ok') and not r.get('protected')]
    if len(failed) < 2:
        return None
    if not host_evidence:
        return {
            'id': 'web_multi_domain_down',
            'domain': ','.join(failed[:8]),
            'rule_id': 'multi_domain',
            'severity': 'high',
            'title': 'Varios dominios fallan a la vez',
            'what': (
                'Varias webs del mismo servidor no responden bien en esta comprobación local. '
                'La coincidencia temporal no basta para afirmar una causa común.'
            ),
            'impact': 'Puede haber una incidencia compartida o fallos independientes.',
            'causes': [
                'Hecho: {} dominios con fallo HTTP local.'.format(len(failed)),
                'Hipótesis pendiente: servicio común (web, PHP o base de datos).',
            ],
            'actions': ['Comprobar Apache/nginx, PHP-FPM y MySQL.', 'No atribuir aún una causa única.'],
            'confidence': 'media',
            'evidence': failed[:8],
            'facts': True,
        }
    return {
        'id': 'web_global_stack',
        'domain': ','.join(failed[:8]),
        'rule_id': 'global_stack',
        'severity': 'critical',
        'title': 'Fallo general del servicio web en el servidor',
        'what': (
            'Varios dominios fallan a la vez y hay evidencia de problema en el servicio web, '
            'PHP, base de datos o el sistema. {}'.format(sanitize_web_text(host_evidence, 180))
        ),
        'impact': 'Los clientes de varios sitios pueden estar afectados.',
        'causes': ['Hecho: fallos simultáneos.', 'Hecho: evidencia de servicio: ' + sanitize_web_text(host_evidence, 160)],
        'actions': ['Revisar el servicio citado y el alcance en los dominios listados.'],
        'confidence': 'alta',
        'evidence': failed[:8],
        'facts': True,
    }


def _wh_host_evidence(details):
    bits = []
    failed = str(details.get('systemd_failed') or '')
    low = failed.lower()
    for token in ('httpd', 'apache', 'nginx', 'php-fpm', 'mariadb', 'mysql', 'mysqld'):
        if token in low:
            bits.append('systemd failed menciona ' + token)
    if details.get('php_fpm_error'):
        bits.append('PHP-FPM no disponible')
    return '; '.join(bits)


def web_health_ai_interpret(sanitized_event, cfg):
    """Interfaz futura. Desactivada: el motor determinista no depende de IA."""
    if not cfg.get('web_health_ai_enabled', False):
        return None
    return {
        'hypothesis': True,
        'text': 'La IA no está configurada; se conserva el diagnóstico determinista.',
        'event': sanitize_web_text(sanitized_event, 200),
    }


def _wh_find_wp_cli():
    for cand in ('wp', '/usr/local/bin/wp', '/usr/bin/wp'):
        path = cand if cand.startswith('/') else shutil.which(cand)
        if path and os.path.isfile(path):
            return path
    return None


def _wh_min_severity_ok(cfg, severity):
    minimum = str(_wh_cfg_get(cfg, 'web_health_min_severity') or 'medium')
    return _WH_SEVERITY_RANK.get(severity, 1) >= _WH_SEVERITY_RANK.get(minimum, 1)


# ---------------------------------------------------------------------------
# Nova 1.5.1 — correcciones de auditoría Web Health (P0/P1).
# Estas definiciones sustituyen a las de 1.5.0. Solo lectura. Sin reparaciones.
# ---------------------------------------------------------------------------

_WH_ACCESS_RE = re.compile(
    r'^\S+ \S+ \S+ \[[^\]]+\] "(?:GET|POST|HEAD|PUT|DELETE|OPTIONS|PATCH) [^"]*" (\d{3}) '
)
_WH_ACCESS_FULL_RE = re.compile(
    r'^(\S+) \S+ \S+ \[[^\]]+\] "(GET|POST|HEAD|PUT|DELETE|OPTIONS|PATCH) ([^"]*) HTTP/[^"]*" (\d{3})'
)
_WH_PROBE_LABELS = {
    'author': 'enumeración de usuarios de WordPress (?author=)',
    'users': 'listado de usuarios de WordPress (wp-json)',
    'secrets': 'búsqueda de ficheros secretos (.env, .git, copias de configuración)',
    'wordpress': 'sondeo de instalador, XML-RPC o rutas de WordPress',
    'rce': 'intento de ejecución remota (PHPUnit, phpinfo, cgi-bin)',
    'traversal': 'intento de leer ficheros del sistema',
    'webshell': 'búsqueda de puertas traseras PHP',
    'backup': 'búsqueda de copias de seguridad o volcados SQL',
    'actuator': 'sondeo de paneles de diagnóstico (actuator, profiler)',
}
_WH_LOG_TS_RE = re.compile(
    r'\[(\d{2})/([A-Za-z]{3})/(\d{4}):(\d{2}):(\d{2}):(\d{2}) ([+-]\d{4})\]'
)
_WH_MONTHS = {
    'Jan': 1, 'Feb': 2, 'Mar': 3, 'Apr': 4, 'May': 5, 'Jun': 6,
    'Jul': 7, 'Aug': 8, 'Sep': 9, 'Oct': 10, 'Nov': 11, 'Dec': 12,
}
_WH_TEST_ALLOW_PREFIXES = ()


def web_health_defaults():
    return {
        'web_health_enabled': False,
        'web_health_exclude_domains': [],
        'web_health_extra_urls': {},
        'web_health_auth_ok_domains': [],
        'web_health_ssrf_allow': [],
        'web_health_http_fallback': False,
        'web_health_log_interval_seconds': 60,
        'web_health_http_interval_seconds': 300,
        'web_health_discover_interval_seconds': 3600,
        'web_health_wordpress_enabled': False,
        'web_health_wordpress_interval_seconds': 86400,
        'web_health_http_timeout': 8,
        'web_health_http_fail_confirm': 2,
        'web_health_http_recover_confirm': 2,
        'web_health_group_seconds': 300,
        'web_health_remind_seconds': 3600,
        'web_health_php_warn_threshold': 20,
        'web_health_http_500_threshold': 8,
        'web_health_min_severity': 'medium',
        'web_health_max_seconds': 12,
        'web_health_concurrency': 4,
        'web_health_max_log_bytes': 262144,
        'web_health_max_domains': 0,
        'web_health_http_batch': 20,
        'web_health_retention_days': 30,
        'web_health_ai_enabled': False,
        'web_health_error_page_patterns': list(_WH_ERROR_PAGE_DEFAULTS) + [
            'error crítico en esta web',
            'ha habido un error crítico',
            'error al establecer una conexión con la base de datos',
        ],
        'web_health_custom_rules': [],
        'web_health_domain_containers': {},
        'web_health_update_grace_seconds': 900,
    }


def web_health_incident_id(rule, domain, component=''):
    raw = '{}|{}|{}'.format(rule or '', domain or '', component or '')
    digest = hashlib.sha256(raw.encode('utf-8')).hexdigest()[:12]
    label = re.sub(r'[^A-Za-z0-9_.-]+', '_', str(domain or 'global'))[:48]
    return 'web_{}_{}_{}'.format(safe_check_name(rule)[:28], label, digest)


def sanitize_web_text(value, limit=400):
    text = str(value or '')
    text = re.sub(r'(?i)(authorization\s*:\s*)(.+)', r'\1[oculto]', text)
    text = re.sub(r'(?i)\b(bearer\s+)(\S+)', r'\1[oculto]', text)
    text = re.sub(r'(?i)(cookie\s*:\s*)(.+)', r'\1[oculto]', text)
    text = re.sub(r'(?i)(set-cookie\s*:\s*)(.+)', r'\1[oculto]', text)
    text = re.sub(
        r'(?i)(["\']?(?:password|passwd|pwd|secret|token|api[_-]?key|session(?:id)?)["\']?\s*[:=]\s*["\']?)([^"\'\s,}]+)',
        r'\1[oculto]',
        text,
    )
    text = re.sub(
        r'(?i)\b(password|passwd|pwd|secret|token|api[_-]?key|session(?:id)?)\b(\s*[:=]\s*|\s+)(\S+)',
        r'\1\2[oculto]',
        text,
    )
    text = re.sub(r'(?i)(mysql|mysqli|pgsql)://[^@\s]+@', r'\1://[oculto]@', text)

    def _strip_url(match):
        raw = match.group(0)
        try:
            parts = urllib.parse.urlsplit(raw)
            host = parts.hostname or ''
            netloc = host
            if parts.port:
                netloc = '{}:{}'.format(host, parts.port)
            clean = urllib.parse.urlunsplit((parts.scheme, netloc, parts.path or '/', '', ''))
            if parts.query or parts.username or parts.password:
                clean += '?[oculto]'
            return clean
        except Exception:
            return '[url]'

    text = re.sub(r'https?://[^\s\'"]+', _strip_url, text)
    text = re.sub(r'(?i)([?&][^=\s]+)=([^&\s]+)', r'\1=[oculto]', text)
    text = text.replace('\x00', '')
    return _clip_text(text, limit)


def _wh_safe_log_roots():
    return (
        '/var/www/vhosts/system/',
        '/var/log/httpd/',
        '/var/log/apache2/',
        '/var/log/nginx/',
        '/var/log/php-fpm/',
        '/var/log/mysql/',
        '/var/log/mariadb/',
        '/var/log/plesk/',
        '/var/log/plesk-php',
        '/opt/plesk/php/',
    )


def _wh_path_allowed(path):
    try:
        st = os.lstat(path)
    except OSError:
        return False
    if stat.S_ISLNK(st.st_mode) or not stat.S_ISREG(st.st_mode):
        return False
    real = os.path.realpath(path)
    prefixes = list(_wh_safe_log_roots()) + list(_WH_TEST_ALLOW_PREFIXES or ())
    allowed = False
    for root in prefixes:
        root = root.rstrip('/')
        if real == root or real.startswith(root + '/') or (
            root.endswith('plesk-php') and real.startswith(root + '-')
        ):
            allowed = True
            break
    if not allowed:
        base = os.path.basename(real)
        if base in ('messages', 'syslog', 'mysqld.log', 'mariadb.log') and real.startswith('/var/log/'):
            allowed = True
        elif base.startswith('php') and base.endswith('.log') and real.startswith('/var/log/'):
            allowed = True
        elif 'modsec' in base and real.startswith('/var/log/'):
            allowed = True
        elif base == 'debug.log' and '/wp-content/' in real and real.startswith('/var/www/vhosts/'):
            allowed = True
    if not allowed:
        return False
    # El descriptor no puede acabar fuera de la ruta comprobada.
    if os.path.realpath(path) != real:
        return False
    return True


def web_health_probe_kind(uri, status=None):
    """Clasifica una URI de sondeo habitual. None si no es una sonda conocida."""
    raw = str(uri or '')
    path = raw.split('?', 1)[0]
    query = raw.split('?', 1)[1] if '?' in raw else ''
    low = raw.lower()
    path_low = path.lower()
    try:
        code = int(status) if status is not None and str(status) != '' else None
    except (TypeError, ValueError):
        code = None
    if re.search(r'(?:^|[?&])author=', low) or re.search(r'(?:^|[?&])author=', query.lower()):
        return 'author'
    if 'wp-json/wp/v2/users' in low or 'rest_route=/wp/v2/users' in low:
        return 'users'
    if re.search(r'(?:^|/)\.(?:env|git|svn|hg|aws|docker|ssh)(?:/|$|\.)', path_low) or re.search(
        r'(?:wp-config\.php(?:\.|~|$)|/\.git-credentials|/credentials\.json|/config\.json$)', path_low
    ):
        if path_low.endswith('.json') and '/wp-json/' in path_low:
            pass
        else:
            return 'secrets'
    if any(token in path_low for token in (
        'wp-admin/install.php', 'wlwmanifest.xml', 'wp-config.php.bak', 'wp-config.php.old',
        'wp-config.php.save', 'wp-config.php~',
    )):
        return 'wordpress'
    if 'xmlrpc.php' in path_low and code in (400, 404):
        return 'wordpress'
    if any(token in path_low for token in (
        'phpunit', 'eval-stdin.php', 'phpinfo', '/cgi-bin/', 'hnap1', 'boaform',
    )):
        return 'rce'
    if '../' in raw or '..%2f' in low or 'etc/passwd' in low or '/proc/self/' in low:
        return 'traversal'
    if any(token in path_low for token in (
        'eval-stdin', 'wp_filemanager', 'hellopress', 'alfa.php', 'wso.php', 'shell.php',
        'filemanager.php', 'about.php',
    )):
        return 'webshell'
    if path_low.endswith(('.sql', '.sql.gz', '.bak', '.old', '.swp')) or path_low.endswith('debug.log'):
        return 'backup'
    if any(token in path_low for token in (
        '/actuator', '/telescope/', '/_profiler', '/_ignition', '/server-status', '/phpmyadmin', '/adminer',
    )):
        return 'actuator'
    if code in (404, 500) and path_low.endswith('.php') and not path_low.endswith((
        '/index.php', '/wp-login.php', '/wp-cron.php', '/xmlrpc.php',
    )):
        # Un PHP inexistente o que revienta al ser inventado es el patrón del escáner.
        # xmlrpc y wp-login quedan fuera: pueden ser uso real.
        if code == 404 or '/wp-content/' in path_low or '/wp-includes/' in path_low or path_low.count('/') <= 2:
            return 'webshell'
    return None


def web_health_probe_from_line(line):
    """Extrae IP, URI, estado y tipo de sonda de una línea de acceso."""
    match = _WH_ACCESS_FULL_RE.match(str(line or ''))
    if not match:
        return None
    ip, _method, uri, status = match.groups()
    kind = web_health_probe_kind(uri, status)
    if not kind:
        return None
    return {
        'ip': ip,
        'uri': uri,
        'status': int(status),
        'kind': kind,
    }


def _wh_is_access_source(source, line):
    src = str(source or '')
    if 'access_log' in src or src.endswith('access_ssl_log') or 'proxy_access' in src:
        return True
    return bool(_WH_ACCESS_RE.match(str(line or '')))


def web_health_classify_event(line, rules, source=''):
    text = str(line or '')
    if _wh_is_access_source(source, text):
        match = _WH_ACCESS_RE.match(text)
        if not match:
            # Línea de acceso sin formato reconocible: no usar URI/UA como evidencia.
            if 'access' in str(source or ''):
                return []
        else:
            try:
                code = int(match.group(1))
            except (TypeError, ValueError):
                return []
            if code < 500:
                return []
            wanted = 'http_{}'.format(code) if code in (500, 502, 503, 504) else 'http_500'
            return [r for r in rules if r.get('id') == wanted]
    low = text.lower()
    if 'postfix/' in low or 'dovecot' in low or 'starttls' in low:
        return [r for r in web_health_classify_line(text, rules) if r.get('id') != 'http_tls']
    # Una orden de cron o un script cuyo nombre contiene tls no es un fallo de certificado.
    if re.search(r'\bCRON\[\d+\]:', text) or re.search(r'[\w.-]*tls[\w.-]*\.(?:php|py|sh)\b', low):
        return [r for r in web_health_classify_line(text, rules) if r.get('id') != 'http_tls']
    hits = web_health_classify_line(text, rules)
    if re.search(r'PHP Warning', text, re.I):
        hits = [r for r in hits if r.get('id') not in ('php_notice', 'php_null')]
    if re.search(r'PHP (Warning|Notice|Deprecated)', text, re.I) or 'primary script unknown' in low:
        hits = [r for r in hits if r.get('id') != 'ah01071']
    return hits


def _wh_parse_log_ts(line, fallback):
    apache = re.search(
        r'\[(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun) ([A-Za-z]{3}) +(\d{1,2}) (\d{2}):(\d{2}):(\d{2})(?:\.\d+)? (\d{4})\]',
        str(line or ''),
    )
    if apache:
        mon, day, hh, mm, ss, year = apache.groups()
        try:
            month = _WH_MONTHS.get(mon)
            if month:
                dt = datetime.datetime(int(year), month, int(day), int(hh), int(mm), int(ss))
                # Apache escribe la hora local del servidor, sin zona.
                return time.mktime(dt.timetuple())
        except (TypeError, ValueError, OverflowError):
            return fallback
    match = _WH_LOG_TS_RE.search(str(line or ''))
    if not match:
        # PHP-FPM / syslog compacto: 19-Dec-2026 09:00:00
        match2 = re.search(
            r'(\d{2})-([A-Za-z]{3})-(\d{4}) (\d{2}):(\d{2}):(\d{2})',
            str(line or ''),
        )
        if not match2:
            return fallback
        day, mon, year, hh, mm, ss = match2.groups()
        tz = '+0000'
    else:
        day, mon, year, hh, mm, ss, tz = match.groups()
    try:
        month = _WH_MONTHS.get(mon)
        if not month:
            return fallback
        sign = 1 if tz[0] == '+' else -1
        offset = sign * (int(tz[1:3]) * 3600 + int(tz[3:5]) * 60)
        dt = datetime.datetime(int(year), month, int(day), int(hh), int(mm), int(ss))
        epoch = (dt - datetime.datetime(1970, 1, 1)).total_seconds() - offset
        return epoch
    except (TypeError, ValueError, OverflowError):
        return fallback


def discover_plesk_web_domains(cfg, runner=None):
    runner = runner or command
    exclude = set(
        str(x).strip().lower()
        for x in (_wh_cfg_get(cfg, 'web_health_exclude_domains') or [])
        if str(x).strip()
    )
    sql = (
        "SELECT d.name, d.htype, IFNULL(d.status,0), "
        "IFNULL(h.www_root,''), IFNULL(s.login,''), IFNULL(h.php_handler_id,''), "
        "IFNULL(d.id,0) "
        "FROM domains d "
        "LEFT JOIN hosting h ON h.dom_id = d.id "
        "LEFT JOIN sys_users s ON s.id = h.sys_user_id"
    )
    rc, output = runner(['plesk', 'db', '-Ne', sql], 20)
    rows = []
    source = 'sql'
    if rc == 0:
        for line in (output or '').splitlines():
            parts = line.split('\t') if '\t' in line else line.split()
            if parts:
                rows.append(parts)
        if not rows and not (output or '').strip():
            return []
    else:
        sql2 = (
            "SELECT d.name, d.htype, IFNULL(d.status,0), "
            "IFNULL(h.www_root,''), IFNULL(s.login,''), IFNULL(h.php,'') "
            "FROM domains d "
            "LEFT JOIN hosting h ON h.dom_id = d.id "
            "LEFT JOIN sys_users s ON s.id = h.sys_user_id"
        )
        rc, output = runner(['plesk', 'db', '-Ne', sql2], 20)
        if rc == 0:
            for line in (output or '').splitlines():
                parts = line.split('\t') if '\t' in line else line.split()
                if parts:
                    rows.append(parts)
        else:
            rc2, listing = runner(['plesk', 'bin', 'domain', '--list'], 20)
            if rc2 != 0:
                return [{
                    'name': '',
                    'monitor': False,
                    'discovery_error': True,
                    'skip_reason': 'descubrimiento Plesk fallido',
                    'logs': [],
                }]
            source = 'fallback'
            for name in (listing or '').splitlines():
                rows.append([name.strip(), '', '', '', '', ''])
    found = []
    seen = set()
    limit = _wh_cfg_get(cfg, 'web_health_max_domains')
    try:
        limit = int(limit)
    except (TypeError, ValueError):
        limit = 0
    for parts in rows:
        name = str(parts[0] if parts else '').strip().lower()
        if not web_health_valid_domain(name) or name in seen:
            continue
        seen.add(name)
        htype = str(parts[1] if len(parts) > 1 else '')
        status = str(parts[2] if len(parts) > 2 else '')
        www_root = str(parts[3] if len(parts) > 3 else '').strip()
        sys_user = str(parts[4] if len(parts) > 4 else '').strip()
        php_ver = str(parts[5] if len(parts) > 5 else '').strip()
        dom_id = str(parts[6] if len(parts) > 6 else '')
        unknown = source == 'fallback' or status == ''
        suspended = (not unknown) and status not in ('0', 'active')
        hosting = htype in ('vrt_hst', 'subdomain', 'subdom') or bool(www_root)
        if source == 'fallback':
            hosting = False
        if not www_root and web_health_valid_domain(name):
            for guess in (
                '/var/www/vhosts/{}/httpdocs'.format(name),
                '/var/www/vhosts/{}/httpsdocs'.format(name),
            ):
                if os.path.isdir(guess):
                    www_root = guess
                    if source != 'fallback':
                        hosting = True
                    break
        logs = discover_domain_logs(name, www_root) if source != 'fallback' else []
        wp = bool(www_root and os.path.isfile(os.path.join(www_root, 'wp-config.php')))
        monitor = bool(hosting and not suspended and not unknown and name not in exclude)
        reason = ''
        if name in exclude:
            reason = 'excluido por configuración'
        elif unknown:
            reason = 'estado de suspensión desconocido'
        elif suspended:
            reason = 'suspendido'
        elif not hosting:
            reason = 'sin alojamiento web ({})'.format(htype or 'desconocido')
        found.append({
            'name': name,
            'id': dom_id,
            'htype': htype,
            'status': status if status != '' else 'unknown',
            'www_root': www_root,
            'sys_user': sys_user,
            'php': php_ver,
            'wordpress': wp,
            'logs': logs,
            'aliases': [],
            'monitor': monitor,
            'skip_reason': reason,
            'discovery_error': False,
        })
        if limit > 0 and len(found) >= limit:
            break
    if source == 'sql' and found and runner is not None:
        found = _wh_attach_aliases(found, runner)
    return found


def _wh_attach_aliases(found, runner):
    by_name = dict((d.get('name'), d) for d in found)
    try:
        rc, output = runner([
            'plesk', 'db', '-Ne',
            "SELECT d.name, a.name FROM domain_aliases a JOIN domains d ON d.id = a.dom_id",
        ], 12)
    except Exception:
        return found
    if rc != 0:
        return found
    for line in (output or '').splitlines():
        parts = line.split('\t') if '\t' in line else line.split()
        if len(parts) < 2:
            continue
        parent = str(parts[0]).strip().lower()
        alias = str(parts[1]).strip().lower()
        if parent in by_name and web_health_valid_domain(alias):
            aliases = by_name[parent].setdefault('aliases', [])
            if alias not in aliases and alias != parent:
                aliases.append(alias)
    return found


def discover_domain_logs(domain, www_root=''):
    if not web_health_valid_domain(domain):
        return []
    base = '/var/www/vhosts/system/{}/logs'.format(domain)
    names = (
        'error_log', 'access_log', 'access_ssl_log',
        'proxy_error_log', 'proxy_access_log', 'proxy_access_ssl_log',
    )
    paths = []
    for name in names:
        path = os.path.join(base, name)
        if _wh_path_allowed(path):
            paths.append(path)
    if www_root:
        debug = os.path.join(www_root, 'wp-content', 'debug.log')
        if _wh_path_allowed(debug):
            paths.append(debug)
    return paths


def _wh_global_logs():
    candidates = [
        '/var/log/httpd/error_log', '/var/log/apache2/error.log',
        '/var/log/nginx/error.log', '/var/log/php-fpm/error.log',
        '/var/log/mysql/error.log', '/var/log/mariadb/mariadb.log',
        '/var/log/mysqld.log', '/var/log/messages', '/var/log/syslog',
        '/var/log/apache2/modsec_audit.log',
    ]
    out = []
    for path in candidates:
        if _wh_path_allowed(path) and path not in out:
            out.append(path)
    patterns = (
        '/var/log/php*-fpm.log',
        '/var/log/php-fpm/*.log',
        '/var/log/plesk-php*-fpm/*.log',
        '/opt/plesk/php/*/var/log/php-fpm.log',
        '/var/log/plesk/panel.log',
    )
    for pat in patterns:
        for path in glob.glob(pat):
            if _wh_path_allowed(path) and path not in out:
                out.append(path)
    return out


def _wh_find_rotated(path, ino, dev):
    directory = os.path.dirname(path) or '.'
    try:
        names = os.listdir(directory)
    except OSError:
        return None
    for name in names:
        candidate = os.path.join(directory, name)
        if candidate == path:
            continue
        try:
            st = os.lstat(candidate)
        except OSError:
            continue
        if stat.S_ISLNK(st.st_mode) or not stat.S_ISREG(st.st_mode):
            continue
        if st.st_ino == ino and getattr(st, 'st_dev', 0) == dev:
            return candidate
    return None


def _wh_mark(fd, pos):
    pos = int(pos or 0)
    if pos <= 0:
        return ''
    start = max(0, pos - 32)
    os.lseek(fd, start, os.SEEK_SET)
    chunk = os.read(fd, pos - start)
    return hashlib.sha256(chunk).hexdigest()[:16]


def _wh_cursor_public(ino, dev, size, pos, backlog=False, baseline=False, loss=False, partial_len=0, mark=''):
    return {
        'ino': ino,
        'dev': dev,
        'size': size,
        'pos': pos,
        'partial': '',
        'partial_len': int(partial_len or 0),
        'baseline': bool(baseline),
        'backlog': bool(backlog),
        'loss': bool(loss),
        'mark': mark or '',
    }


_WH_LINE_HOLD = {}


def _wh_rule_public(rule):
    """Copia serializable de una regla. El regex compilado no puede ir al estado."""
    rule = rule or {}
    out = {}
    for key in (
        'id', 'name', 'category', 'severity', 'patterns', 'title', 'explanation',
        'impact', 'causes', 'actions', 'commands', 'confidence', 'correlate',
        'threshold', 'group', 'false_positives',
    ):
        if key in rule:
            out[key] = rule.get(key)
    return out


def _wh_persist_cursor(path, cur):
    """El estado persistido no guarda el fragmento incompleto: se releerá desde el fichero."""
    cur = dict(cur or {})
    hold = _WH_LINE_HOLD.pop(path, None)
    if cur.get('skip_nl'):
        # La línea ya superó el presupuesto: el cursor avanza y no se rebobina.
        cur['partial'] = ''
        cur['backlog'] = True
        return cur
    if hold:
        start = hold.get('start')
        cur['pos'] = int(cur.get('pos') or 0) if start is None else int(start)
        cur['partial'] = ''
        cur['partial_len'] = int(hold.get('n') or 0)
        cur['backlog'] = True
    else:
        cur['partial'] = ''
    return cur


def _wh_cursor_error(cursor_entry, reason):
    cur = dict(cursor_entry or {})
    cur['error'] = reason
    cur['partial'] = ''
    return cur


def _wh_pending_cursor(pending):
    pending = pending or {}
    return {
        'ino': pending.get('ino'),
        'dev': pending.get('dev') or 0,
        'size': pending.get('size') or 0,
        'pos': pending.get('pos') or 0,
        'mark': pending.get('mark') or '',
        'skip_nl': bool(pending.get('skip_nl')),
        'partial_len': pending.get('partial_len') or 0,
    }


def _wh_first_delim(buf):
    """Primer LF o CR. CRLF cuenta como un solo delimitador."""
    i_n = buf.find(b'\n')
    i_r = buf.find(b'\r')
    if i_n < 0 and i_r < 0:
        return -1, 0
    if i_r < 0 or (0 <= i_n < i_r):
        return i_n, 1
    if i_r + 1 < len(buf) and buf[i_r + 1:i_r + 2] == b'\n':
        return i_r, 2
    return i_r, 1


def _wh_resolve_inode_path(live_path, ino, dev):
    if ino is None:
        return None
    found = _wh_find_rotated(live_path, ino, dev)
    if found:
        return found
    try:
        st = os.lstat(live_path)
    except OSError:
        return None
    if (not stat.S_ISLNK(st.st_mode)) and st.st_ino == ino and getattr(st, 'st_dev', 0) == dev:
        return live_path
    return None


def _wh_rotation_queue(path, cursor_entry, current_ino, current_dev):
    queue = []
    for item in list(cursor_entry.get('rotate_queue') or []):
        if isinstance(item, dict):
            queue.append(dict(item))
    pending = cursor_entry.get('rotate_pending')
    if isinstance(pending, dict) and pending.get('ino') is not None:
        if not any(q.get('ino') == pending.get('ino') and q.get('dev') == pending.get('dev') for q in queue):
            queue.append(dict(pending))
    old_ino = cursor_entry.get('ino')
    old_dev = cursor_entry.get('dev', current_dev)
    if old_ino is not None and (old_ino != current_ino or old_dev != current_dev):
        if not any(q.get('ino') == old_ino and q.get('dev', old_dev) == old_dev for q in queue):
            queue.append({
                'ino': old_ino,
                'dev': old_dev,
                'pos': cursor_entry.get('pos') or 0,
                'size': cursor_entry.get('size') or 0,
                'mark': cursor_entry.get('mark') or '',
                'skip_nl': bool(cursor_entry.get('skip_nl')),
                'partial_len': cursor_entry.get('partial_len') or 0,
            })
    return queue


def _wh_drain_rotated(path, cursor_entry, max_bytes, ino, dev, size):
    """Drena la cola de inodos rotados, reencontrando cada uno por dev/inodo."""
    queue = _wh_rotation_queue(path, cursor_entry, ino, dev)
    drained = []
    loss = False
    while queue:
        pending = queue[0]
        old_path = _wh_resolve_inode_path(path, pending.get('ino'), pending.get('dev', dev))
        if not old_path:
            loss = True
            queue.pop(0)
            continue
        old_lines, old_cur, _base = web_health_read_incremental(
            old_path, _wh_pending_cursor(pending), max_bytes, False
        )
        drained.extend(old_lines)
        old_cur = old_cur or {}
        if old_cur.get('ino') not in (None, pending.get('ino')):
            loss = True
            queue.pop(0)
            continue
        unfinished = bool(
            old_cur.get('backlog')
            or old_cur.get('skip_nl')
            or int(old_cur.get('partial_len') or 0)
            or int(old_cur.get('pos') or 0) < int(old_cur.get('size') or 0)
        )
        if old_cur.get('error'):
            loss = True
            queue.pop(0)
            continue
        if unfinished:
            pending.update({
                'path': old_path,
                'ino': old_cur.get('ino', pending.get('ino')),
                'dev': old_cur.get('dev', pending.get('dev')),
                'pos': old_cur.get('pos') or 0,
                'size': old_cur.get('size') or 0,
                'mark': old_cur.get('mark') or '',
                'skip_nl': bool(old_cur.get('skip_nl')),
                'partial_len': old_cur.get('partial_len') or 0,
            })
            queue[0] = pending
            cur = _wh_cursor_public(ino, dev, size, 0, backlog=True, loss=loss)
            cur['rotate_queue'] = queue
            cur['rotate_pending'] = pending
            return drained, cur, True
        queue.pop(0)
    return drained, {'loss': loss, 'rotate_pending': None, 'rotate_queue': []}, False


def web_health_read_incremental(path, cursor_entry, max_bytes, baseline=False):
    cursor_entry = dict(cursor_entry or {})
    max_bytes = max(1, int(max_bytes or 262144))
    try:
        lst = os.lstat(path)
    except OSError:
        return [], _wh_cursor_error(cursor_entry, 'missing'), False
    if stat.S_ISLNK(lst.st_mode) or not stat.S_ISREG(lst.st_mode):
        return [], _wh_cursor_error(cursor_entry, 'not_regular'), False
    if not _wh_path_allowed(path):
        return [], _wh_cursor_error(cursor_entry, 'path'), False
    flags = os.O_RDONLY
    if hasattr(os, 'O_NOFOLLOW'):
        flags |= os.O_NOFOLLOW
    if hasattr(os, 'O_NONBLOCK'):
        flags |= os.O_NONBLOCK
    fd = None
    drained = []
    loss = False
    pending_keep = cursor_entry.get('rotate_pending')
    try:
        fd = os.open(path, flags)
        st = os.fstat(fd)
        if not stat.S_ISREG(st.st_mode):
            return [], _wh_cursor_error(cursor_entry, 'not_regular'), False
        if st.st_ino != lst.st_ino or getattr(st, 'st_dev', 0) != getattr(lst, 'st_dev', 0):
            return [], _wh_cursor_error(cursor_entry, 'raced'), False
        try:
            opened = os.readlink('/proc/self/fd/{}'.format(fd))
        except OSError:
            opened = path
        opened_ok = _wh_path_allowed(path)
        if opened and opened != path:
            opened_ok = opened_ok and (
                _wh_path_allowed(opened)
                or any(str(opened).startswith(p) for p in (_WH_TEST_ALLOW_PREFIXES or ()))
                or str(opened).startswith(str(path))
            )
            # El descriptor debe seguir siendo el mismo inodo comprobado.
            if st.st_ino != lst.st_ino:
                opened_ok = False
        if not opened_ok:
            return [], _wh_cursor_error(cursor_entry, 'path'), False
        ino, size, dev = st.st_ino, st.st_size, getattr(st, 'st_dev', 0)
        pos = int(cursor_entry.get('pos') or 0)
        first = not cursor_entry or cursor_entry.get('ino') is None
        rotated = (not first) and (
            cursor_entry.get('ino') != ino or cursor_entry.get('dev', dev) != dev
        )
        prev_size = int(cursor_entry.get('size') or 0)
        truncated = (not first) and (not rotated) and (pos > size or (prev_size and size < prev_size))
        if (not first) and (not rotated) and (not truncated) and pos > 0 and cursor_entry.get('mark'):
            if _wh_mark(fd, pos) != cursor_entry.get('mark'):
                truncated = True
        if (baseline or first) and first:
            return [], _wh_cursor_public(ino, dev, size, size, baseline=True, mark=_wh_mark(fd, size)), True
        if rotated or pending_keep or cursor_entry.get('rotate_queue'):
            os.close(fd)
            fd = None
            drained, pend_cur, waiting = _wh_drain_rotated(path, cursor_entry, max_bytes, ino, dev, size)
            if waiting:
                pend_cur['mark'] = ''
                return drained, pend_cur, False
            loss = bool(pend_cur.get('loss'))
            pending_keep = None
            pos = 0
            cursor_entry = dict(cursor_entry)
            cursor_entry['skip_nl'] = False
            fd = os.open(path, flags)
            st = os.fstat(fd)
            ino, size, dev = st.st_ino, st.st_size, getattr(st, 'st_dev', 0)
        elif truncated:
            if pos < prev_size:
                loss = True
            pos = 0
            cursor_entry['skip_nl'] = False
        if cursor_entry.get('skip_nl') and not truncated:
            os.lseek(fd, pos, os.SEEK_SET)
            skipped = os.read(fd, max_bytes)
            cut, delim_len = _wh_first_delim(skipped)
            if cut < 0:
                new_pos = os.lseek(fd, 0, os.SEEK_CUR)
                cur = _wh_cursor_public(
                    ino, dev, size, new_pos, backlog=new_pos < size, loss=True,
                    partial_len=int(cursor_entry.get('partial_len') or 0) + len(skipped),
                )
                cur['skip_nl'] = new_pos < size
                if new_pos >= size:
                    cur['skip_nl'] = False
                    cur['backlog'] = False
                return drained, _wh_attach_mark(path, cur), False
            if skipped[cut:cut + 1] == b'\r' and cut + 1 == len(skipped) and (pos + len(skipped)) < size:
                # CRLF partido entre bloques: no consumir todavía el registro siguiente.
                cur = _wh_cursor_public(ino, dev, size, pos + cut, backlog=True, loss=True)
                cur['skip_nl'] = True
                return drained, _wh_attach_mark(path, cur), False
            pos = pos + cut + delim_len
            cursor_entry['skip_nl'] = False
        hold = _WH_LINE_HOLD.get(path) or {}
        held = b''
        if hold and hold.get('ino') == ino and not rotated and not truncated:
            held = hold.get('data') or b''
            start = hold.get('start')
            if start is None:
                start = pos
            pos = int(start) + len(held)
        elif rotated or truncated:
            _WH_LINE_HOLD.pop(path, None)
        os.lseek(fd, pos, os.SEEK_SET)
        data = held + os.read(fd, max_bytes)
        new_pos = os.lseek(fd, 0, os.SEEK_CUR)
        backlog = new_pos < size
    except OSError:
        return [], _wh_cursor_error(cursor_entry, 'read'), False
    finally:
        if fd is not None:
            try:
                os.close(fd)
            except OSError:
                pass
    buf = data
    skip_nl = False
    if buf.endswith(b'\n') or buf.endswith(b'\r') or not buf:
        complete, rest = buf, b''
        keep_pos = new_pos
        _WH_LINE_HOLD.pop(path, None)
    else:
        cut = max(buf.rfind(b'\n'), buf.rfind(b'\r'))
        if cut < 0:
            # Una lectura corta puede partir la línea y se reensambla en el mismo proceso.
            # Si el fragmento ya alcanza el tope, se emite un prefijo y el cursor avanza.
            if len(buf) >= 4096:
                loss = True
                complete, rest = buf[:4096], b''
                keep_pos = new_pos
                skip_nl = new_pos < size
                _WH_LINE_HOLD.pop(path, None)
            elif len(_WH_LINE_HOLD.get(path, {}).get('data') or b'') + len(buf) > 65536:
                loss = True
                complete, rest = buf, b''
                keep_pos = new_pos
                _WH_LINE_HOLD.pop(path, None)
            else:
                held_meta = _WH_LINE_HOLD.get(path) or {}
                if held_meta.get('start') is None:
                    start = pos
                else:
                    start = int(held_meta.get('start'))
                _WH_LINE_HOLD[path] = {'ino': ino, 'start': start, 'data': buf, 'n': len(buf)}
                cur = _wh_cursor_public(
                    ino, dev, size, new_pos, backlog=True, partial_len=len(buf),
                )
                if drained:
                    cur['rotate_pending'] = None
                return drained, _wh_attach_mark(path, cur), False
        else:
            complete, rest = buf[:cut + 1], buf[cut + 1:]
            held_meta = _WH_LINE_HOLD.get(path) or {}
            if held_meta.get('start') is None:
                line_start = pos
            else:
                line_start = int(held_meta.get('start'))
            keep_pos = line_start + len(complete)
            if rest:
                _WH_LINE_HOLD[path] = {'ino': ino, 'start': keep_pos, 'data': rest, 'n': len(rest)}
            else:
                _WH_LINE_HOLD.pop(path, None)
    text = complete.decode('utf-8', errors='replace')
    lines = drained + text.splitlines()
    if skip_nl and text and text not in lines:
        lines.append(text)
    cur = _wh_cursor_public(
        ino, dev, size, keep_pos, backlog=backlog or bool(rest) or skip_nl, loss=loss, partial_len=len(rest),
    )
    if skip_nl:
        cur['skip_nl'] = True
        cur['loss'] = True
    return lines, _wh_attach_mark(path, cur), False


def _wh_attach_mark(path, cur):
    flags = os.O_RDONLY
    if hasattr(os, 'O_NOFOLLOW'):
        flags |= os.O_NOFOLLOW
    if hasattr(os, 'O_NONBLOCK'):
        flags |= os.O_NONBLOCK
    fd = None
    try:
        fd = os.open(path, flags)
        st = os.fstat(fd)
        if cur.get('ino') is not None and st.st_ino != cur.get('ino'):
            cur['mark'] = cur.get('mark') or ''
            return cur
        cur['mark'] = _wh_mark(fd, cur.get('pos') or 0)
    except OSError:
        cur['mark'] = cur.get('mark') or ''
    finally:
        if fd is not None:
            try:
                os.close(fd)
            except OSError:
                pass
    return cur


def _wh_host_ips():
    ips = set(['127.0.0.1', '::1'])
    try:
        hostname = socket.gethostname()
        for info in socket.getaddrinfo(hostname, None):
            ips.add(info[4][0])
    except Exception:
        pass
    try:
        for info in socket.getaddrinfo(None, 0, socket.AF_INET, socket.SOCK_DGRAM, 0, socket.AI_PASSIVE):
            ips.add(info[4][0])
    except Exception:
        pass
    return ips


def _wh_ip_blocked(ip, allow):
    allow = set(allow or [])
    if ip in allow:
        return False
    try:
        import ipaddress
        addr = ipaddress.ip_address(ip.split('%')[0])
    except Exception:
        return True
    mapped = getattr(addr, 'ipv4_mapped', None)
    if mapped is not None:
        return _wh_ip_blocked(str(mapped), allow)
    if addr.version == 4:
        packed = int(addr)
        # 100.64.0.0/10 (CGNAT) no es global en todas las versiones de Python.
        if (packed & 0xFFC00000) == 0x64400000:
            return True
    if (
        addr.is_loopback or addr.is_private or addr.is_link_local or addr.is_multicast
        or addr.is_reserved or addr.is_unspecified or not addr.is_global
    ):
        return True
    if ip.startswith('169.254.169.254'):
        return True
    return False


def _wh_resolve_allowed(host, allow, timeout):
    box = {}

    def worker():
        try:
            box['infos'] = socket.getaddrinfo(host, None)
        except Exception as exc:
            box['exc'] = exc

    started = time.monotonic()
    th = threading.Thread(target=worker)
    th.daemon = True
    th.start()
    th.join(max(0.05, float(timeout or 2)))
    dns_ms = int((time.monotonic() - started) * 1000)
    if th.is_alive():
        return False, 'timeout', dns_ms, None
    if box.get('exc') or not box.get('infos'):
        return False, 'dns', dns_ms, None
    chosen = None
    for info in box['infos']:
        ip = info[4][0]
        if _wh_ip_blocked(ip, allow):
            return False, 'ssrf', dns_ms, None
        if chosen is None:
            chosen = ip
    return True, None, dns_ms, chosen


def _wh_pin_url(url, ip):
    parsed = urllib.parse.urlparse(url)
    host = ip
    if ':' in str(ip) and not str(ip).startswith('['):
        host = '[{}]'.format(ip)
    if parsed.port:
        host = '{}:{}'.format(host, parsed.port)
    return urllib.parse.urlunsplit((parsed.scheme, host, parsed.path or '/', parsed.query, ''))


class _WHPinnedHTTPSConnection(http.client.HTTPSConnection):
    def __init__(self, host, pinned_ip=None, server_hostname=None, **kwargs):
        http.client.HTTPSConnection.__init__(self, host, **kwargs)
        self._pinned_ip = pinned_ip
        self._server_hostname = server_hostname or host

    def connect(self):
        target = self._pinned_ip or self.host
        sock = socket.create_connection((target, self.port), self.timeout)
        context = getattr(self, '_context', None) or ssl.create_default_context()
        self.sock = context.wrap_socket(sock, server_hostname=self._server_hostname)
        try:
            peer = self.sock.getpeername()[0]
        except Exception:
            peer = None
        if self._pinned_ip and peer and peer != self._pinned_ip:
            try:
                self.sock.close()
            except Exception:
                pass
            raise OSError('peer distinto de la IP validada')


class _WHPinnedHTTPSHandler(urllib.request.HTTPSHandler):
    def __init__(self, pinned_ip, server_hostname):
        urllib.request.HTTPSHandler.__init__(self)
        self._pinned_ip = pinned_ip
        self._server_hostname = server_hostname

    def https_open(self, req):
        return self.do_open(self._connection, req)

    def _connection(self, host, **kwargs):
        return _WHPinnedHTTPSConnection(
            host, pinned_ip=self._pinned_ip, server_hostname=self._server_hostname, **kwargs
        )


class _WHNoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def _wh_invoke_probe(url, timeout, patterns, deadline, allow):
    try:
        return web_health_http_probe(
            url, timeout=timeout, error_patterns=patterns, deadline=deadline, allow=allow,
        )
    except TypeError:
        return web_health_http_probe(url, timeout=timeout, error_patterns=patterns)


def web_health_http_probe(url, timeout=8, error_patterns=None, deadline=None, allow=None):
    result = {
        'url': sanitize_web_text(url, 180), 'ok': False, 'status': None, 'final_status': None,
        'redirects': [], 'error': None, 'error_class': None,
        'dns_ms': None, 'connect_ms': None, 'tls_ms': None, 'ttfb_ms': None, 'total_ms': None,
        'bytes': 0, 'protected': False, 'app_error': False, 'origin': 'servidor',
        'tls_error': None, 'sample_ts': time.time(),
        'ttfb_includes_handshake': True,
    }
    error_patterns = error_patterns or list(_WH_ERROR_PAGE_DEFAULTS)
    allow = set(allow or [])
    t0 = time.monotonic()

    def left():
        if deadline is None:
            return float(timeout)
        return max(0.05, deadline - time.monotonic())

    current = url
    seen = set()
    opener = None
    initial = None
    body = b''
    status = None
    try:
        for _hop in range(6):
            if deadline is not None and time.monotonic() >= deadline:
                result['error'] = 'presupuesto agotado'
                result['error_class'] = 'budget'
                break
            if current in seen:
                result['error'] = 'bucle de redirecciones'
                result['error_class'] = 'redirect_loop'
                break
            seen.add(current)
            parsed = urllib.parse.urlparse(current)
            if parsed.scheme not in ('http', 'https') or not parsed.hostname:
                result['error'] = 'url inválida'
                result['error_class'] = 'config'
                break
            if parsed.username or parsed.password:
                result['error'] = 'url con credenciales'
                result['error_class'] = 'config'
                break
            port = parsed.port or (443 if parsed.scheme == 'https' else 80)
            host_allowed = parsed.hostname in allow
            if port not in (80, 443) and not host_allowed:
                result['error'] = 'puerto no permitido'
                result['error_class'] = 'config'
                break
            resolved = _wh_resolve_allowed(parsed.hostname, allow, min(float(timeout), left()))
            ok_host, why, dns_ms = resolved[0], resolved[1], resolved[2]
            pinned_ip = resolved[3] if len(resolved) > 3 else None
            if result['dns_ms'] is None:
                result['dns_ms'] = dns_ms
            if not ok_host or not pinned_ip:
                result['error'] = 'destino no permitido' if why == 'ssrf' else ('timeout DNS' if why == 'timeout' else 'DNS')
                result['error_class'] = why if why != 'timeout' else 'timeout'
                break
            if port not in (80, 443) and pinned_ip not in allow and parsed.hostname not in allow:
                result['error'] = 'puerto no permitido'
                result['error_class'] = 'config'
                break
            req_timeout = min(float(timeout), left())
            pinned = _wh_pin_url(current, pinned_ip)
            req = urllib.request.Request(
                pinned,
                headers={
                    'User-Agent': 'obenus-nova-webhealth/' + VERSION,
                    'Accept': 'text/html,*/*',
                    'Host': parsed.hostname,
                },
                method='GET',
            )
            handlers = [urllib.request.ProxyHandler({}), _WHNoRedirect]
            if parsed.scheme == 'https':
                handlers.append(_WHPinnedHTTPSHandler(pinned_ip, parsed.hostname))
            opener = urllib.request.build_opener(*handlers)
            t_req = time.monotonic()
            try:
                resp = opener.open(req, timeout=req_timeout)
                try:
                    if result['ttfb_ms'] is None:
                        result['ttfb_ms'] = int((time.monotonic() - t_req) * 1000)
                    status = getattr(resp, 'status', None) or resp.getcode()
                    body = resp.read(8192)
                finally:
                    resp.close()
            except urllib.error.HTTPError as exc:
                if result['ttfb_ms'] is None:
                    result['ttfb_ms'] = int((time.monotonic() - t_req) * 1000)
                status = exc.code
                try:
                    body = exc.read(8192)
                except Exception:
                    body = b''
                if status in (301, 302, 303, 307, 308):
                    loc = exc.headers.get('Location') if exc.headers else None
                    if initial is None:
                        initial = status
                    if not loc:
                        break
                    nxt = urllib.parse.urljoin(current, loc)
                    result['redirects'].append({
                        'status': status,
                        'to': sanitize_web_text(nxt, 180),
                    })
                    current = nxt
                    continue
            except ssl.SSLError as exc:
                result['error'] = 'TLS'
                result['error_class'] = 'tls'
                result['tls_error'] = type(exc).__name__
                break
            if initial is None:
                initial = status
            result['final_status'] = status
            break
        else:
            result['error'] = 'demasiadas redirecciones'
            result['error_class'] = 'redirect_loop'
    except socket.timeout:
        result['error'] = 'timeout'
        result['error_class'] = 'timeout'
    except Exception as exc:
        name = type(exc).__name__
        result['error'] = name
        if 'timed out' in str(exc).lower() or name == 'timeout':
            result['error_class'] = 'timeout'
        elif 'CERTIFICATE' in str(exc).upper() or 'SSL' in name.upper():
            result['error_class'] = 'tls'
            result['tls_error'] = name
        else:
            result['error_class'] = result.get('error_class') or 'http'
    result['status'] = initial if initial is not None else status
    result['bytes'] = len(body or b'')
    text = (body or b'').decode('utf-8', errors='replace').lower()
    final = result.get('final_status')
    if result.get('error_class') in ('dns', 'ssrf', 'timeout', 'redirect_loop', 'budget', 'config', 'tls'):
        result['ok'] = False
    elif final in (401, 403):
        result['protected'] = True
        result['ok'] = False
        result['error'] = 'HTTP {}'.format(final)
        result['error_class'] = 'auth'
    elif final == 204:
        result['ok'] = True
    elif final is not None and 200 <= int(final) < 300:
        result['ok'] = True
        for pat in error_patterns:
            if str(pat).lower() in text:
                result['ok'] = False
                result['app_error'] = True
                result['error'] = 'página de error con HTTP {}'.format(final)
                result['error_class'] = 'app_error'
                break
        if result['ok'] and result['bytes'] == 0:
            result['ok'] = False
            result['error'] = 'respuesta vacía'
            result['error_class'] = 'empty'
    elif final in (500, 502, 503, 504):
        result['error'] = 'HTTP {}'.format(final)
        result['error_class'] = 'http_{}'.format(final)
    elif final is not None and 300 <= int(final) < 400:
        result['ok'] = False
        result['error'] = 'redirección sin destino final'
        result['error_class'] = 'redirect'
    elif final is not None:
        result['error'] = 'HTTP {}'.format(final)
        result['error_class'] = 'http_other'
    result['total_ms'] = int((time.monotonic() - t0) * 1000)
    return result


def web_health_all_rules(cfg):
    rules = list(web_health_builtin_rules())
    extra = (cfg or {}).get('web_health_custom_rules') or []
    if isinstance(extra, list):
        seen = set(r.get('id') for r in rules)
        for item in extra[:20]:
            if not isinstance(item, dict) or not item.get('id') or not item.get('patterns'):
                continue
            rid = str(item.get('id'))
            if rid in seen or not re.match(r'^[a-z0-9_]{1,40}$', rid):
                continue
            if str(item.get('severity') or 'medium') not in _WH_SEVERITY_RANK:
                continue
            safe_pats = []
            for raw in list(item.get('patterns') or [])[:5]:
                text = str(raw)
                if len(text) > 120 or text.count('(') > 8 or '.*.*' in text:
                    continue
                if re.search(r'\([^)]*[+*][^)]*\)[+*{]', text):
                    continue
                safe_pats.append(text)
            if not safe_pats:
                continue
            clone = dict(item)
            clone['patterns'] = safe_pats
            rules.append(clone)
            seen.add(rid)
    compiled = []
    for rule in rules:
        pats = []
        for raw in rule.get('patterns') or []:
            try:
                pats.append(re.compile(raw, re.I))
            except re.error:
                continue
        if not pats:
            continue
        item = dict(rule)
        item['_compiled'] = pats
        compiled.append(item)
    return compiled


def _wh_ah01075_kind(line):
    low = str(line or '').lower()
    if 'response body too large' in low or 'output filter' in low:
        return 'filtro'
    if 'timeout' in low:
        return 'timeout'
    if 'reset' in low or 'connection reset' in low:
        return 'reset'
    return 'generico'


def web_health_correlate(events, window_seconds=300, cfg=None):
    window_seconds = int(window_seconds or 300)
    cfg = cfg or {}
    warn_th = int(_wh_cfg_get(cfg, 'web_health_php_warn_threshold') or 20)
    http500_th = int(_wh_cfg_get(cfg, 'web_health_http_500_threshold') or 8)
    by_domain = {}
    for ev in events:
        by_domain.setdefault(ev.get('domain') or '_global', []).append(ev)
    incidents = []
    for domain, items in by_domain.items():
        items = sorted(items, key=lambda x: x.get('ts') or 0)
        used = set()
        body_ev = [e for e in items if 'modsec_body' in (e.get('rule_ids') or [])]
        ah_ev = [e for e in items if 'ah01075' in (e.get('rule_ids') or [])]
        paired_ah = []
        paired_body = []
        for b in body_ev:
            for a in ah_ev:
                if id(a) in used:
                    continue
                if abs((a.get('ts') or 0) - (b.get('ts') or 0)) > window_seconds:
                    continue
                kind = _wh_ah01075_kind(a.get('line'))
                if kind in ('reset', 'timeout'):
                    continue
                paired_body.append(b)
                paired_ah.append(a)
                used.add(id(b))
                used.add(id(a))
                break
        if paired_body and paired_ah:
            limit = ''
            blob = ' '.join(e.get('line') or '' for e in paired_body)
            m = re.search(r'(?i)limit\s+(\d+)', blob)
            if m:
                limit = m.group(1)
            incidents.append({
                'id': web_health_incident_id('corr_modsec_body', domain, limit),
                'domain': domain,
                'rule_id': 'corr_modsec_body',
                'severity': 'high',
                'title': 'El firewall está interrumpiendo una respuesta demasiado grande',
                'what': (
                    'ModSecurity registró que el cuerpo de la respuesta supera el tamaño permitido'
                    + (' ({} bytes)'.format(limit) if limit else '')
                    + ' y Apache anotó AH01075 en la misma ventana. AH01075 solo no bastaría para afirmar esta causa.'
                ),
                'impact': 'El visitante puede recibir HTTP 500 aunque la aplicación haya generado la página.',
                'causes': [
                    'Hecho: Response body too large en los registros.',
                    'Hecho: AH01075 en el mismo dominio y ventana temporal.',
                    'Hipótesis respaldada: el límite de respuesta del firewall es demasiado bajo para esa página.',
                ],
                'actions': [
                    'Revisar el límite SecResponseBodyLimit solo en este dominio.',
                    'Mantener el WAF activo; no desactivarlo de forma global.',
                ],
                'confidence': 'alta',
                'evidence': [sanitize_web_text(e.get('line'), 180) for e in (paired_body + paired_ah)[:4]],
                'component': '',
                'count': len(paired_body),
                'facts': True,
            })
        for b in body_ev:
            if id(b) in used:
                continue
            rule = (b.get('rules') or {}).get('modsec_body') or {}
            incidents.append({
                'id': web_health_incident_id('modsec_body', domain, ''),
                'domain': domain,
                'rule_id': 'modsec_body',
                'severity': rule.get('severity') or 'high',
                'title': rule.get('title') or 'ModSecurity rechazó una respuesta demasiado grande',
                'what': (
                    'ModSecurity registró que el cuerpo de la respuesta supera el tamaño permitido. '
                    'No hay un AH01075 emparejado en esta ventana; el hecho del firewall se conserva solo.'
                ),
                'impact': rule.get('impact') or 'El visitante puede recibir un error aunque la aplicación haya generado la página.',
                'causes': list(rule.get('causes') or ['Hecho: Response body too large en los registros.']),
                'actions': list(rule.get('actions') or ['Revisar el límite de respuesta solo en este dominio.']),
                'confidence': 'media',
                'evidence': [sanitize_web_text(b.get('line'), 180)],
                'component': '',
                'count': 1,
                'facts': True,
            })
            used.add(id(b))
        sat = [e for e in items if 'fpm_max_children' in (e.get('rule_ids') or [])]
        tout = [e for e in items if any(r in (e.get('rule_ids') or []) for r in ('http_504', 'upstream_timeout', 'fpm_timeout'))]
        if sat and tout:
            close = False
            for s in sat:
                for t in tout:
                    if abs((s.get('ts') or 0) - (t.get('ts') or 0)) <= window_seconds:
                        close = True
            if close:
                incidents.append({
                    'id': web_health_incident_id('corr_fpm_sat', domain, ''),
                    'domain': domain,
                    'rule_id': 'corr_fpm_sat',
                    'severity': 'high',
                    'title': 'PHP alcanzó su capacidad máxima de procesamiento simultáneo',
                    'what': 'PHP-FPM registró pm.max_children y hay timeouts cercanos en el mismo dominio.',
                    'impact': 'Algunas páginas tardan demasiado o no se completan.',
                    'causes': ['Hecho: max_children.', 'Hecho: timeout o 504 en la ventana.'],
                    'actions': ['Revisar ocupación del pool.', 'No reiniciar servicios automáticamente.'],
                    'confidence': 'alta',
                    'evidence': [sanitize_web_text(e.get('line'), 180) for e in (sat + tout)[:4]],
                    'component': '',
                    'count': len(sat),
                    'facts': True,
                })
                for e in sat + tout:
                    used.add(id(e))
        grouped = {}
        warn_count = 0
        for ev in items:
            line = ev.get('line') or ''
            ids = list(ev.get('rule_ids') or [])
            if 'ah01071' in ids and (
                re.search(r'PHP (Warning|Notice|Deprecated)', line, re.I)
                or 'primary script unknown' in line.lower()
            ):
                ids = [x for x in ids if x != 'ah01071']
            if re.search(r'PHP Warning', line, re.I):
                ids = [x for x in ids if x not in ('php_notice', 'php_null')]
            if 'php_warning' in ids or 'php_null' in ids:
                warn_count += 1
            for rid in ids:
                if rid in ('modsec_denied', 'modsec_body', 'php_warning', 'php_null'):
                    continue
                if id(ev) in used and rid in ('ah01075', 'http_500', 'modsec_body'):
                    continue
                grouped.setdefault(rid, []).append(ev)
        if warn_count >= warn_th:
            incidents.append({
                'id': web_health_incident_id('php_warning', domain, ''),
                'domain': domain,
                'rule_id': 'php_warning',
                'severity': 'medium',
                'title': 'PHP registró avisos repetidos',
                'what': 'Hay {} avisos PHP en la ventana. Un aviso aislado no demuestra caída.'.format(warn_count),
                'impact': 'Impacto no confirmado salvo que coincida con errores HTTP.',
                'causes': ['Código o plugin que genera avisos repetidos.'],
                'actions': ['Agrupar y revisar el componente citado.'],
                'confidence': 'media',
                'evidence': [sanitize_web_text(e.get('line'), 180) for e in items if 'php_warning' in (e.get('rule_ids') or [])][:3],
                'component': '',
                'count': warn_count,
                'facts': True,
            })
        for rid, evs in grouped.items():
            rule = (evs[0].get('rules') or {}).get(rid) or {}
            threshold = int(rule.get('threshold') or 1)
            if rid in ('http_500', 'http_502', 'http_503', 'http_504'):
                threshold = max(threshold, http500_th)
            if rid == 'php_notice':
                threshold = max(threshold, 50)
            if rid == 'php_fatal':
                threshold = 1
            if len(evs) < threshold:
                continue
            # Hestia deja a propósito un socket inexistente en el host por defecto
            # para no servir código PHP. Eso no es un handler roto de un sitio.
            if rid == 'ah02454' and str(domain) == '_global':
                lines = [str(e.get('line') or '') for e in evs]
                if lines and all('hestia-php-disabled.sock' in line for line in lines):
                    continue
            component = next((e.get('component') for e in evs if e.get('component')), '')
            sev = rule.get('severity') or 'medium'
            title = rule.get('title') or rid
            what = rule.get('explanation') or 'Error reconocido en los registros.'
            if rid == 'ah01071':
                sev = 'medium'
                what = (
                    'AH01071 es el envoltorio de Apache. Hay que leer el mensaje PHP asociado; '
                    'un Warning no demuestra que PHP-FPM esté caído.'
                )
            if rid == 'ah01075':
                kind = _wh_ah01075_kind(evs[0].get('line'))
                sev = 'medium'
                title = 'Apache no completó la lectura de una respuesta PHP'
                what = (
                    'AH01075 es genérico ({}). No confirma por sí solo la causa. '
                    'Hace falta el mensaje cercano y, si existe, la correlación.'.format(kind)
                )
            incidents.append({
                'id': web_health_incident_id(rid, domain, component),
                'domain': domain,
                'rule_id': rid,
                'severity': sev,
                'title': title,
                'what': what,
                'impact': rule.get('impact') or 'Impacto potencial; no confirmado para todos los visitantes.',
                'causes': list(rule.get('causes') or ['Causa pendiente de comprobación.']),
                'actions': list(rule.get('actions') or ['Revisar los registros del dominio.']),
                'confidence': rule.get('confidence') or 'media',
                'evidence': [sanitize_web_text(e.get('line'), 180) for e in evs[:3]],
                'component': sanitize_web_text(component, 80),
                'count': len(evs),
                'facts': True,
            })
    return incidents


def _wh_deadline_left(deadline):
    return deadline - time.monotonic()


def web_health_validate_config(cfg):
    """Acota valores inseguros sin borrar claves ajenas."""
    cfg = cfg if isinstance(cfg, dict) else {}
    bounds = {
        'web_health_http_timeout': (1, 20),
        'web_health_max_seconds': (0.05, 25),
        'web_health_concurrency': (1, 4),
        'web_health_max_log_bytes': (4096, 1048576),
        'web_health_http_batch': (1, 40),
        'web_health_http_fail_confirm': (1, 10),
        'web_health_http_recover_confirm': (1, 10),
        'web_health_php_warn_threshold': (1, 500),
        'web_health_http_500_threshold': (1, 200),
        'web_health_remind_seconds': (0, 86400),
        'web_health_retention_days': (1, 90),
        'web_health_group_seconds': (30, 3600),
        'web_health_update_grace_seconds': (60, 3600),
    }
    clean = dict(cfg)
    for key, pair in bounds.items():
        if key not in clean:
            continue
        try:
            val = float(clean[key])
        except (TypeError, ValueError):
            clean[key] = web_health_defaults().get(key)
            continue
        if val != val or val in (float('inf'), float('-inf')):
            clean[key] = web_health_defaults().get(key)
            continue
        lo, hi = pair
        if val < lo:
            val = lo
        if val > hi:
            val = hi
        clean[key] = int(val) if float(val).is_integer() else val
    if str(clean.get('web_health_min_severity') or 'medium') not in _WH_SEVERITY_RANK:
        clean['web_health_min_severity'] = 'medium'
    for key in ('web_health_exclude_domains', 'web_health_auth_ok_domains', 'web_health_ssrf_allow'):
        if key in clean and not isinstance(clean.get(key), list):
            clean[key] = []
    if 'web_health_extra_urls' in clean and not isinstance(clean.get('web_health_extra_urls'), dict):
        clean['web_health_extra_urls'] = {}
    if 'web_health_domain_containers' in clean and not isinstance(clean.get('web_health_domain_containers'), dict):
        clean['web_health_domain_containers'] = {}
    for flag in ('web_health_enabled', 'web_health_http_fallback', 'web_health_wordpress_enabled', 'web_health_ai_enabled'):
        if flag in clean and not isinstance(clean.get(flag), bool):
            clean[flag] = bool(clean.get(flag)) if str(clean.get(flag)).lower() in ('1', 'true', 'yes') else False
    return clean


def _wh_http_human(name, probe):
    probe = probe or {}
    status = probe.get('final_status') or probe.get('status')
    err = probe.get('error_class') or ''
    if probe.get('tls_error') or err == 'tls':
        detail = 'el certificado o la negociación TLS falló'
    elif err == 'timeout':
        detail = 'la comprobación agotó el tiempo de espera'
    elif err == 'dns':
        detail = 'no se pudo resolver el nombre'
    elif status in (500, 502, 503, 504):
        detail = 'el servidor devolvió HTTP {}'.format(status)
    elif status in (401, 403):
        detail = 'la respuesta fue HTTP {} y no está marcada como acceso esperado'.format(status)
    elif probe.get('app_error'):
        detail = 'la página devolvió un mensaje de error de la aplicación'
    else:
        detail = probe.get('error') or status or 'sin respuesta útil'
    return (
        'Desde este servidor, {} falló: {}. Esto no demuestra por sí solo '
        'indisponibilidad desde Internet.'.format(name, detail)
    )


def _wh_availability(samples, now, window):
    rows = [s for s in (samples or []) if isinstance(s, dict) and now - float(s.get('ts') or 0) <= window]
    total = sum(int(s.get('n') or 0) for s in rows)
    ok = sum(int(s.get('ok') or 0) for s in rows)
    if total <= 0:
        return None
    return round(100.0 * ok / float(total), 2)


def _wh_legacy_web_id(old, rec=None):
    old = str(old or '')
    if re.match(r'^web_[A-Za-z0-9_.-]+_[0-9a-f]{12}$', old):
        return None
    if not old.startswith('web_http_'):
        return None
    domain = (rec or {}).get('domain') or old[len('web_http_'):]
    if not domain:
        return None
    return web_health_incident_id((rec or {}).get('rule_id') or 'http_local', domain, '')


def _wh_endpoint_key(url):
    return hashlib.sha256(str(url or '').encode('utf-8', 'replace')).hexdigest()[:16]


def _wh_migrate_endpoints(wh):
    endpoints = wh.get('http_endpoints') if isinstance(wh.get('http_endpoints'), dict) else {}
    migrated = {}
    for key, val in list(endpoints.items()):
        stored = dict(val or {}) if isinstance(val, dict) else {}
        raw = stored.get('url') or key
        if re.match(r'^[0-9a-f]{16}$', str(key)) and '://' not in str(key):
            stored['url'] = sanitize_web_text(raw, 180)
            migrated[str(key)] = stored
            continue
        stored['url'] = sanitize_web_text(raw, 180)
        migrated[_wh_endpoint_key(key)] = stored
    wh['http_endpoints'] = migrated
    return wh


def _wh_resolve_web_alias(aliases, key):
    """Sigue un alias hash→hash y se detiene ante bucles o cadenas demasiado largas."""
    key = str(key or '')
    if not key or not isinstance(aliases, dict):
        return key
    seen = []
    cur = key
    for _ in range(16):
        if cur in seen:
            return key
        seen.append(cur)
        nxt = aliases.get(cur)
        if nxt is None or str(nxt) == '' or str(nxt) == cur:
            return cur
        cur = str(nxt)
    return key


def _wh_remap_id_bag(bag, aliases, merge_notify=False):
    """Reasigna claves ya presentes. No inventa ACK, mute ni alerta ausentes en el disco."""
    if not isinstance(bag, dict) or not isinstance(aliases, dict) or not aliases:
        return bag
    resolved = []
    for old, val in list(bag.items()):
        resolved.append((old, _wh_resolve_web_alias(aliases, old), val))
    out = {}
    for old, new, val in resolved:
        if new == old and new not in out:
            out[new] = val
    for old, new, val in resolved:
        if new == old:
            continue
        if new in out:
            if merge_notify and isinstance(val, dict) and isinstance(out.get(new), dict):
                if val.get('notified') and not out[new].get('notified'):
                    out[new]['notified'] = True
            continue
        out[new] = val
    return out


def _wh_apply_id_aliases(state):
    """Aplica alias ya guardados sobre ACK, mute, alertas e historial. Idempotente."""
    if not isinstance(state, dict):
        return
    wh = state.get('web_health')
    if not isinstance(wh, dict):
        return
    aliases = wh.get('id_aliases')
    if not isinstance(aliases, dict) or not aliases:
        return
    for bag_name in ('acks', 'mutes'):
        if isinstance(state.get(bag_name), dict):
            state[bag_name] = _wh_remap_id_bag(state.get(bag_name), aliases)
    if isinstance(state.get('alerts'), dict):
        state['alerts'] = _wh_remap_id_bag(state.get('alerts'), aliases, merge_notify=True)
    if isinstance(state.get('flap'), dict):
        state['flap'] = _wh_remap_id_bag(state.get('flap'), aliases)
    if isinstance(wh.get('incidents'), dict):
        incidents = _wh_remap_id_bag(wh.get('incidents'), aliases)
        for iid, rec in list(incidents.items()):
            if isinstance(rec, dict) and rec.get('id') != iid:
                rec = dict(rec)
                rec['legacy_id'] = rec.get('id') or rec.get('legacy_id')
                rec['id'] = iid
                incidents[iid] = rec
        wh['incidents'] = incidents
    history = []
    for rec in wh.get('history') or []:
        if isinstance(rec, dict) and rec.get('id'):
            new = _wh_resolve_web_alias(aliases, rec.get('id'))
            if new != rec.get('id'):
                rec = dict(rec)
                rec['legacy_id'] = rec.get('id')
                rec['id'] = new
        history.append(rec)
    if history or isinstance(wh.get('history'), list):
        wh['history'] = history
    for list_name in ('verified_recoveries', 'silent_clears'):
        items = wh.get(list_name)
        if not isinstance(items, list):
            continue
        moved = []
        for item in items:
            new = _wh_resolve_web_alias(aliases, item)
            if new not in moved:
                moved.append(new)
        wh[list_name] = moved


def _wh_rekey_web_id(state, old, new):
    """Mueve alerta, ACK, mute, recuperación e historial de un id web a otro."""
    if not old or not new or old == new:
        return
    alerts = state.get('alerts') if isinstance(state.get('alerts'), dict) else None
    if isinstance(alerts, dict) and old in alerts:
        if new not in alerts:
            alerts[new] = alerts.pop(old)
        else:
            prev = alerts.get(new) or {}
            moved = alerts.pop(old) or {}
            if moved.get('notified') and not prev.get('notified'):
                prev['notified'] = True
            alerts[new] = prev
    for bag_name in ('acks', 'mutes'):
        bag = state.get(bag_name)
        if isinstance(bag, dict) and old in bag and new not in bag:
            bag[new] = bag.pop(old)
        elif isinstance(bag, dict):
            bag.pop(old, None)
    wh = state.get('web_health') if isinstance(state.get('web_health'), dict) else {}
    verified = []
    for item in wh.get('verified_recoveries') or []:
        verified.append(new if item == old else item)
    wh['verified_recoveries'] = verified
    silent = []
    for item in wh.get('silent_clears') or []:
        silent.append(new if item == old else item)
    if silent:
        wh['silent_clears'] = silent
    history = []
    for rec in wh.get('history') or []:
        if isinstance(rec, dict) and rec.get('id') == old:
            rec = dict(rec)
            rec['legacy_id'] = old
            rec['id'] = new
        history.append(rec)
    wh['history'] = history
    aliases = dict(wh.get('id_aliases') or {})
    aliases[old] = new
    wh['id_aliases'] = aliases


def _wh_migrate_ids(state):
    """Migra claves web_http_* al identificador estable y conserva alertas/ACK/mutes."""
    if not isinstance(state, dict):
        return
    wh = state.get('web_health')
    if not isinstance(wh, dict):
        return
    store = wh.get('incidents') if isinstance(wh.get('incidents'), dict) else {}
    alerts = state.get('alerts') if isinstance(state.get('alerts'), dict) else {}
    mapping = {}
    for old, rec in list(store.items()):
        new = _wh_legacy_web_id(old, rec if isinstance(rec, dict) else None)
        if new and new != old:
            mapping[old] = new
    for bag_name in ('acks', 'mutes'):
        bag = state.get(bag_name) if isinstance(state.get(bag_name), dict) else {}
        for old in list(bag):
            new = _wh_legacy_web_id(old)
            if new and new != old:
                mapping.setdefault(old, new)
    for old in list(alerts):
        new = _wh_legacy_web_id(old, alerts.get(old) if isinstance(alerts.get(old), dict) else None)
        if new and new != old:
            mapping.setdefault(old, new)
    _wh_migrate_endpoints(wh)
    aliases = dict(wh.get('id_aliases') or {})
    if mapping:
        aliases.update(mapping)
    wh['id_aliases'] = aliases
    if not mapping:
        _wh_apply_id_aliases(state)
        wh['schema'] = 152
        return
    for old, new in mapping.items():
        rec = store.pop(old, None)
        if rec:
            rec = dict(rec)
            rec['id'] = new
            rec['legacy_id'] = old
            if new in store:
                prev = store[new]
                rec['count'] = max(int(prev.get('count') or 0), int(rec.get('count') or 0))
                rec['first_seen'] = min(float(prev.get('first_seen') or rec.get('first_seen') or 0), float(rec.get('first_seen') or prev.get('first_seen') or 0)) or rec.get('first_seen')
            store[new] = rec
        if old in alerts and new not in alerts:
            alerts[new] = alerts.pop(old)
        elif old in alerts:
            alerts.pop(old, None)
        for bag_name in ('acks', 'mutes'):
            bag = state.get(bag_name)
            if isinstance(bag, dict) and old in bag and new not in bag:
                bag[new] = bag.pop(old)
            elif isinstance(bag, dict):
                bag.pop(old, None)
    history = []
    for rec in wh.get('history') or []:
        if isinstance(rec, dict) and rec.get('id') in mapping:
            rec = dict(rec)
            rec['legacy_id'] = rec.get('id')
            rec['id'] = mapping[rec.get('id')]
        history.append(rec)
    wh['history'] = history
    wh['incidents'] = store
    state['alerts'] = alerts
    wh['id_aliases'] = aliases
    _wh_apply_id_aliases(state)
    wh['schema'] = 152


def web_health_admin_close(state, incident_id, reason, actor='admin'):
    """Cierre administrativo auditado. No afirma recuperación técnica."""
    wh = state.setdefault('web_health', {})
    store = wh.setdefault('incidents', {})
    rec = store.pop(incident_id, None)
    if not rec:
        return False
    rec = dict(rec)
    rec['status'] = 'cerrada_admin'
    rec['resolved_at'] = time.time()
    rec['recovery_check'] = 'cierre administrativo: {}'.format(sanitize_web_text(reason or 'sin motivo', 160))
    rec['closed_by'] = sanitize_web_text(actor or 'admin', 40)
    wh.setdefault('history', []).append(rec)
    wh.setdefault('admin_closes', []).append({
        'id': incident_id,
        'reason': sanitize_web_text(reason or '', 160),
        'actor': rec['closed_by'],
        'ts': rec['resolved_at'],
    })
    # Un cierre administrativo no es una recuperación técnica.
    verified = [x for x in (wh.get('verified_recoveries') or []) if x != incident_id]
    wh['verified_recoveries'] = verified
    silent = list(wh.get('silent_clears') or [])
    if incident_id not in silent:
        silent.append(incident_id)
    wh['silent_clears'] = silent
    return True


_WH_UPDATE_HTTP_CLASSES = ('timeout', 'http', 'http_502', 'http_503', 'http_504')
_WH_UPDATE_LOG_RULES = ('http_refused', 'upstream_timeout', 'http_502', 'http_503', 'http_504')


def _wh_container_name_ok(name):
    return bool(re.match(r'^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$', str(name or '')))


def _wh_parse_docker_time(value):
    text = str(value or '').strip()
    if not text or text.startswith('0001-'):
        return 0
    if text.endswith('Z'):
        text = text[:-1]
    if '.' in text:
        text = text.split('.', 1)[0]
    try:
        parsed = datetime.datetime.strptime(text[:19], '%Y-%m-%dT%H:%M:%S')
    except ValueError:
        return 0
    return calendar.timegm(parsed.timetuple())


def web_health_known_containers(timeout=8):
    if not shutil.which('docker'):
        return set()
    rc, output = command(['docker', 'ps', '-a', '--format', '{{.Names}}'], timeout)
    if rc != 0:
        return set()
    names = set()
    for line in (output or '').splitlines():
        name = line.strip()
        if _wh_container_name_ok(name):
            names.add(name)
    return names


def web_health_domain_container(domain, cfg, known_containers=None):
    """Contenedor ligado a un dominio. El mapa explícito gana al nombre del subdominio."""
    domain = str(domain or '').strip().lower()
    mapping = _wh_cfg_get(cfg, 'web_health_domain_containers') or {}
    if isinstance(mapping, dict):
        raw = mapping.get(domain)
        if raw is None:
            for key, value in mapping.items():
                if str(key).strip().lower() == domain:
                    raw = value
                    break
        if raw and _wh_container_name_ok(raw):
            return str(raw)
    label = domain.split('.')[0] if domain else ''
    if domain.count('.') < 2 or not _wh_container_name_ok(label):
        return ''
    if known_containers is not None and label not in known_containers:
        return ''
    return label


def web_health_inspect_container(name, timeout=8):
    if not _wh_container_name_ok(name) or not shutil.which('docker'):
        return None
    rc, output = command([
        'docker', 'inspect', '-f',
        '{{.Id}}|{{.State.Status}}|{{.State.StartedAt}}|{{.Created}}',
        name,
    ], timeout)
    if rc != 0:
        return {'name': name, 'present': False}
    parts = (output or '').strip().split('|')
    if len(parts) < 4:
        return {'name': name, 'present': False}
    return {
        'name': name,
        'present': True,
        'id': parts[0],
        'status': parts[1].strip().lower(),
        'started': _wh_parse_docker_time(parts[2]),
        'created': _wh_parse_docker_time(parts[3]),
    }


def web_health_container_in_grace(name, now, grace, inspector=None):
    inspector = inspector or web_health_inspect_container
    info = inspector(name)
    if not info or not info.get('present'):
        return False
    newest = max(float(info.get('started') or 0), float(info.get('created') or 0))
    if newest <= 0:
        return False
    age = float(now) - newest
    return -5 <= age <= float(grace)


def web_health_grace_domains(cfg, domains, now, inspector=None, deadline=None):
    if deadline is not None and _wh_deadline_left(deadline) < 0.2:
        return set()
    grace = float(_wh_cfg_get(cfg, 'web_health_update_grace_seconds') or 900)
    known = None
    mapping = _wh_cfg_get(cfg, 'web_health_domain_containers') or {}
    if not isinstance(mapping, dict) or not mapping:
        timeout = 2
        if deadline is not None:
            timeout = max(1, min(2, int(_wh_deadline_left(deadline))))
        known = web_health_known_containers(timeout=timeout)
    active = set()
    for domain in domains or []:
        if deadline is not None and _wh_deadline_left(deadline) < 0.15:
            break
        name = str(domain or '').strip().lower()
        container = web_health_domain_container(name, cfg, known)
        if not container:
            continue
        if inspector is None:
            timeout = 2
            if deadline is not None:
                timeout = max(1, min(2, int(_wh_deadline_left(deadline)) or 1))
            info_inspector = lambda c, timeout=timeout: web_health_inspect_container(c, timeout=timeout)
        else:
            info_inspector = inspector
        if web_health_container_in_grace(container, now, grace, inspector=info_inspector):
            active.add(name)
    return active


def _wh_update_like_sample(sample):
    sample = sample or {}
    if sample.get('ok'):
        return False
    err = str(sample.get('error_class') or '')
    status = sample.get('final_status') if sample.get('final_status') is not None else sample.get('status')
    if err in _WH_UPDATE_HTTP_CLASSES or status in (502, 503, 504):
        return True
    return False


def web_health_incident_domains(rec):
    rec = rec or {}
    rule = str(rec.get('rule_id') or '')
    if rule in ('multi_domain', 'global_stack'):
        names = rec.get('affected') or [x for x in str(rec.get('domain') or '').split(',') if x]
    else:
        names = [x for x in str(rec.get('domain') or '').split(',') if x]
    out = []
    for name in names:
        clean = str(name or '').strip().lower()
        if clean and clean != '_global' and clean not in out:
            out.append(clean)
    return out


def web_health_close_removed_domains(state, present_names, now):
    """Cierra incidencias cuyo dominio ya no existe. No las marca como recuperadas."""
    wh = state.setdefault('web_health', {})
    store = wh.setdefault('incidents', {})
    present = set(str(x).strip().lower() for x in (present_names or []) if str(x).strip())
    closes = list(wh.get('domain_closes') or [])
    closed = []
    for iid, rec in list(store.items()):
        if not isinstance(rec, dict):
            continue
        domains = web_health_incident_domains(rec)
        if not domains:
            continue
        remaining = [name for name in domains if name in present]
        gone = [name for name in domains if name not in present]
        if not gone:
            continue
        rule = str(rec.get('rule_id') or '')
        if remaining and rule == 'global_stack':
            rec['affected'] = remaining
            rec['domain'] = ','.join(remaining)
            store[iid] = rec
            continue
        if remaining and rule == 'multi_domain' and len(remaining) >= 2:
            rec['affected'] = remaining
            rec['domain'] = ','.join(remaining)
            store[iid] = rec
            continue
        if remaining and rule not in ('multi_domain', 'global_stack'):
            continue
        closed_rec = dict(rec)
        closed_rec['status'] = 'cerrada_dominio_eliminado'
        closed_rec['resolved_at'] = now
        closed_rec['close_kind'] = 'domain_removed'
        closed_rec['recovery_check'] = 'el dominio ya no está en el servidor: {}'.format(', '.join(gone))
        wh.setdefault('history', []).append(closed_rec)
        store.pop(iid, None)
        if iid not in closes:
            closes.append(iid)
        closed.append(iid)
    wh['incidents'] = store
    wh['domain_closes'] = closes
    for bag_name in ('http_fail', 'http_ok', 'http_domain'):
        bag = wh.get(bag_name)
        if isinstance(bag, dict):
            for name in list(bag):
                if str(name).strip().lower() not in present:
                    bag.pop(name, None)
    return closed


def _wh_open_incident_domains(wh):
    names = []
    store = (wh or {}).get('incidents') or {}
    if not isinstance(store, dict):
        return names
    for rec in store.values():
        for name in web_health_incident_domains(rec if isinstance(rec, dict) else {}):
            if name not in names:
                names.append(name)
    return names


def _wh_domain_paths_missing(domain):
    domain = str(domain or '').strip().lower()
    if not web_health_valid_domain(domain):
        return False
    return (
        not os.path.isdir('/var/www/vhosts/{}'.format(domain))
        and not os.path.isdir('/var/www/vhosts/system/{}'.format(domain))
    )


def run_web_health(cfg, state, problem, details, now=None, dry_run=False, force=None):
    now = now or time.time()
    details = details if details is not None else {}
    cfg = web_health_validate_config(cfg or {})
    wh = state.setdefault('web_health', {})
    if not isinstance(wh, dict):
        wh = {}
        state['web_health'] = wh
    wh.setdefault('verified_recoveries', [])
    _wh_migrate_ids(state)
    wh = state['web_health']
    if not web_health_enabled(cfg):
        details['web_health'] = 'desactivado'
        wh['suspended'] = True
        return {'enabled': False, 'incidents': list((wh.get('incidents') or {}).values())}
    wh['suspended'] = False

    started = time.monotonic()
    budget = float(_wh_cfg_get(cfg, 'web_health_max_seconds') or 12)
    if budget < 0.05:
        budget = 0.05
    deadline = started + budget
    force = force or {}

    domains = wh.get('domains') or []
    interval = float(_wh_cfg_get(cfg, 'web_health_discover_interval_seconds') or 3600)
    cached_names = set(
        str(d.get('name') or '').strip().lower()
        for d in domains if isinstance(d, dict) and d.get('name')
    )
    missing_open = [
        name for name in _wh_open_incident_domains(wh)
        if name not in cached_names or _wh_domain_paths_missing(name)
    ]
    discover_due = bool(force.get('discover')) or (
        now - float(wh.get('last_discover') or 0) >= interval
    ) or (not domains and not wh.get('discover_attempted')) or (
        bool(missing_open) and now - float(wh.get('last_discover') or 0) >= 120
    )
    if discover_due and _wh_deadline_left(deadline) > 0.2:
        wh['discover_attempted'] = True
        if not shutil.which('plesk') and not force.get('discover'):
            details['web_health_discover'] = 'Plesk no disponible'
            wh['last_discover'] = now
            wh['discover_complete'] = False
        else:
            box = {}

            def _discover_worker():
                try:
                    box['found'] = discover_plesk_web_domains(cfg)
                except Exception as exc:
                    box['exc'] = exc

            th = threading.Thread(target=_discover_worker)
            th.daemon = True
            th.start()
            th.join(max(0.05, _wh_deadline_left(deadline)))
            if th.is_alive():
                details['web_health_discover'] = 'descubrimiento recortado por tiempo'
                found = None
            elif box.get('exc'):
                found = [{'discovery_error': True, 'monitor': False, 'name': '', 'skip_reason': type(box.get('exc')).__name__}]
            else:
                found = box.get('found')
            if found is None:
                domains = wh.get('domains') or []
                wh['discover_complete'] = False
            elif found and found[0].get('discovery_error'):
                details['web_health_discover'] = found[0].get('skip_reason') or 'error'
                domains = wh.get('domains') or []
                wh['last_discover'] = now
                wh['discover_complete'] = False
            else:
                wh['domains'] = found
                domains = found
                wh['last_discover'] = now
                limit = 0
                try:
                    limit = int(_wh_cfg_get(cfg, 'web_health_max_domains') or 0)
                except (TypeError, ValueError):
                    limit = 0
                truncated = bool(limit > 0 and len(found) >= limit)
                wh['discover_complete'] = not truncated
                if truncated:
                    details['web_health_discover'] = 'lista recortada por max_domains'
    if wh.get('discover_complete'):
        present = [
            str(d.get('name') or '').strip().lower()
            for d in (wh.get('domains') or [])
            if isinstance(d, dict) and d.get('name')
        ]
        closed_removed = web_health_close_removed_domains(state, present, now)
        if closed_removed:
            details['web_health_removed'] = len(closed_removed)
        wh = state['web_health']
        domains = wh.get('domains') or domains
    exclude_now = set(str(x).strip().lower() for x in (_wh_cfg_get(cfg, 'web_health_exclude_domains') or []) if str(x).strip())
    monitored = []
    skipped = []
    for d in domains:
        if not isinstance(d, dict):
            continue
        name = str(d.get('name') or '').lower()
        if name in exclude_now or not d.get('monitor'):
            skipped.append(d)
        else:
            monitored.append(d)

    grace_domains = web_health_grace_domains(
        cfg, [d.get('name') for d in monitored], now, deadline=deadline
    )
    if grace_domains:
        details['web_health_update_grace'] = ','.join(sorted(grace_domains))

    rules = web_health_all_rules(cfg)
    events = []
    probe_events = []
    window = float(_wh_cfg_get(cfg, 'web_health_group_seconds') or 300)
    warn_th = int(_wh_cfg_get(cfg, 'web_health_php_warn_threshold') or 20)
    cursors = wh.setdefault('cursors', {})
    max_bytes = int(_wh_cfg_get(cfg, 'web_health_max_log_bytes') or 262144)
    baseline_done = bool(wh.get('baseline_done'))
    scan_logs = force.get('logs') or now - float(wh.get('last_logs') or 0) >= float(
        _wh_cfg_get(cfg, 'web_health_log_interval_seconds') or 60
    )
    backlog = False
    scanned_logs = False
    coverage = {}
    if scan_logs or any((cursors.get(p) or {}).get('backlog') for d in monitored for p in (d.get('logs') or [])):
        scanned_logs = True
        paths = []
        for dom in monitored:
            for path in dom.get('logs') or []:
                paths.append((dom.get('name'), path))
        for path in _wh_global_logs():
            paths.append(('_global', path))
        start_idx = int(wh.get('log_rr') or 0)
        if paths:
            paths = paths[start_idx:] + paths[:start_idx]
        processed = 0
        finished = True
        for domain, path in paths:
            cov = coverage.setdefault(domain, {'ok': True, 'missing': False, 'error': '', 'paths': {}})
            if _wh_deadline_left(deadline) <= 0.01:
                details['web_health_budget'] = 'logs recortados por tiempo'
                finished = False
                cov['ok'] = False
                cov['error'] = 'budget'
                break
            lines, new_c, was_base = web_health_read_incremental(
                path, cursors.get(path), max_bytes, baseline=not baseline_done
            )
            new_c = new_c or {}
            if new_c.get('error'):
                cov['ok'] = False
                cov['missing'] = new_c.get('error') == 'missing'
                cov['error'] = new_c.get('error')
                cov['paths'][path] = {'ok': False, 'error': new_c.get('error')}
                processed += 1
                continue
            if new_c:
                cursors[path] = _wh_persist_cursor(path, new_c)
                if new_c.get('backlog') or new_c.get('rotate_pending') or new_c.get('skip_nl'):
                    backlog = True
                    cov['ok'] = False
                    cov['error'] = cov.get('error') or 'backlog'
                if new_c.get('loss'):
                    cov['loss'] = True
                    gaps = wh.setdefault('coverage_gaps', {})
                    gaps[domain] = now + window
                cov['paths'][path] = {
                    'ok': not bool(new_c.get('backlog') or new_c.get('error')),
                    'pos': new_c.get('pos'),
                    'loss': bool(new_c.get('loss')),
                }
            processed += 1
            if was_base:
                continue
            for line in web_health_join_multiline(lines):
                probe = web_health_probe_from_line(line)
                if probe and domain and domain != '_global':
                    parsed_probe = _wh_parse_log_ts(line, None)
                    probe_events.append({
                        'ts': parsed_probe if parsed_probe is not None else now,
                        'domain': domain,
                        'ip': probe.get('ip') or '',
                        'kind': probe.get('kind') or '',
                        'status': probe.get('status'),
                    })
                hits = web_health_classify_event(line, rules, path)
                if not hits:
                    continue
                parsed = _wh_parse_log_ts(line, None)
                events.append({
                    'ts': parsed if parsed is not None else now,
                    'source_ts': parsed,
                    'ingested_at': now,
                    'domain': domain,
                    'line': sanitize_web_text(line, 240),
                    'rule_ids': [h['id'] for h in hits],
                    'rules': {h['id']: _wh_rule_public(h) for h in hits},
                    'rules_version': 158,
                    'component': sanitize_web_text(_wh_component_from_line(line), 80),
                    'source': path,
                })
        if paths:
            wh['log_rr'] = (start_idx + processed) % max(1, len(paths))
        if not baseline_done and finished and not backlog:
            wh['baseline_done'] = True
            details['web_health_baseline'] = 'línea base establecida; histórico no alertado'
        if finished and not backlog:
            wh['last_logs'] = now
        wh['log_backlog'] = bool(backlog or not finished)
        seq = int(wh.get('log_scan_seq') or 0) + 1
        wh['log_scan_seq'] = seq
        wh['log_scan'] = {
            'id': seq,
            'ts': now,
            'complete': bool(finished and not backlog),
            'domains': coverage,
        }

    buf = [e for e in (wh.get('event_buf') or []) if isinstance(e, dict)]
    for ev in events:
        buf.append(ev)
    grouped = {}
    for ev in buf:
        grouped.setdefault(str(ev.get('domain') or '_global'), []).append(ev)
    clean_buf = []
    dropped = 0
    per_domain_cap = max(500, warn_th)
    for domain, items in grouped.items():
        kept = []
        for ev in items:
            item = dict(ev)
            line = item.get('line') or ''
            # Conservar hechos ya clasificados. Solo reclasificar si no hay regla persistida.
            if not item.get('rule_ids'):
                hits = web_health_classify_event(line, rules, item.get('source') or '')
                if not hits:
                    continue
                item['rule_ids'] = [h['id'] for h in hits]
                item['rules'] = dict((h['id'], _wh_rule_public(h)) for h in hits)
            elif 'http_tls' in (item.get('rule_ids') or []):
                fresh_hits = web_health_classify_event(line, rules, item.get('source') or '')
                if not any(h.get('id') == 'http_tls' for h in fresh_hits):
                    item['rule_ids'] = [x for x in item.get('rule_ids') or [] if x != 'http_tls']
                    kept_rules = dict(item.get('rules') or {})
                    kept_rules.pop('http_tls', None)
                    item['rules'] = kept_rules
                    if not item['rule_ids']:
                        continue
            parsed = item.get('source_ts')
            if parsed is None:
                parsed = _wh_parse_log_ts(line, None)
            if parsed is not None:
                item['ts'] = parsed
                item['source_ts'] = parsed
            if not (-5 <= now - float(item.get('ts') or 0) <= window):
                continue
            kept.append(item)
        if len(kept) > per_domain_cap:
            dropped += len(kept) - per_domain_cap
            kept = kept[-per_domain_cap:]
            cov = coverage.setdefault(domain, {'ok': True})
            cov['ok'] = False
            cov['saturated'] = True
            gaps = wh.setdefault('coverage_gaps', {})
            gaps[domain] = now + window
        clean_buf.extend(kept)
    wh['event_buf'] = clean_buf
    wh['event_buf_dropped'] = dropped
    probe_buf = [p for p in (wh.get('probe_buf') or []) if isinstance(p, dict)]
    probe_buf.extend(probe_events)
    kept_probes = []
    for item in probe_buf:
        if not (-5 <= now - float(item.get('ts') or 0) <= window):
            continue
        kept_probes.append({
            'ts': item.get('ts'),
            'domain': item.get('domain') or '',
            'ip': sanitize_web_text(item.get('ip') or '', 64),
            'kind': item.get('kind') or '',
            'status': item.get('status'),
        })
    wh['probe_buf'] = kept_probes[-800:]

    # La ventana se reconstruye desde el buffer ya releído: un sello antiguo
    # con hora mal interpretada no debe seguir contando como aviso reciente.
    buckets = {}
    for ev in clean_buf:
        ids = ev.get('rule_ids') or []
        if 'php_warning' not in ids and 'php_null' not in ids:
            continue
        key = str(ev.get('domain') or '_global')
        buckets.setdefault(key, []).append(float(ev.get('ts') or now))
    bucket_cap = max(400, warn_th)
    for key in list(buckets):
        buckets[key] = buckets[key][-bucket_cap:]
    wh['warn_buckets'] = buckets
    wh['log_coverage'] = coverage
    wh['log_scanned'] = bool(scanned_logs)

    http_fresh = False
    fresh_http = {}
    scan_http = force.get('http') or now - float(wh.get('last_http') or 0) >= float(
        _wh_cfg_get(cfg, 'web_health_http_interval_seconds') or 300
    )
    timeout = float(_wh_cfg_get(cfg, 'web_health_http_timeout') or 8)
    patterns = _wh_cfg_get(cfg, 'web_health_error_page_patterns') or list(_WH_ERROR_PAGE_DEFAULTS)
    extra_urls = _wh_cfg_get(cfg, 'web_health_extra_urls') or {}
    allow = set(_wh_cfg_get(cfg, 'web_health_ssrf_allow') or [])
    auth_ok = set(str(x).lower() for x in (_wh_cfg_get(cfg, 'web_health_auth_ok_domains') or []))
    fallback = bool(_wh_cfg_get(cfg, 'web_health_http_fallback'))
    if scan_http and _wh_deadline_left(deadline) > 0.01:
        batch = int(_wh_cfg_get(cfg, 'web_health_http_batch') or 20)
        rr = int(wh.get('http_rr') or 0)
        ordered = monitored[rr:] + monitored[:rr] if monitored else []
        jobs = []
        expected_urls = {}
        for dom in ordered:
            name = dom.get('name')
            domain_jobs = [(name, 'https://{}/'.format(name))]
            extras = extra_urls.get(name) if isinstance(extra_urls, dict) else None
            if isinstance(extras, list):
                for url in extras[:5]:
                    if isinstance(url, str) and url.startswith(('http://', 'https://')):
                        domain_jobs.append((name, url))
            for alias in (dom.get('aliases') or [])[:3]:
                if web_health_valid_domain(alias):
                    domain_jobs.append((name, 'https://{}/'.format(alias)))
            if jobs and len(jobs) + len(domain_jobs) > batch:
                break
            jobs.extend(domain_jobs)
            expected_urls[name] = [u for _, u in domain_jobs]
            if len(jobs) >= batch:
                break
        workers = max(1, min(int(_wh_cfg_get(cfg, 'web_health_concurrency') or 4), 4))
        results = []
        pending = list(jobs)
        active = []

        def launch(job):
            box = {}

            def target():
                try:
                    probe = _wh_invoke_probe(job[1], timeout, patterns, deadline, allow)
                    if (
                        fallback and probe and not probe.get('ok')
                        and str(job[1]).startswith('https://')
                        and probe.get('error_class') in ('tls', 'http', 'timeout')
                        and _wh_deadline_left(deadline) > 0.05
                    ):
                        alt = 'http://' + job[1][len('https://'):]
                        probe_http = _wh_invoke_probe(alt, timeout, patterns, deadline, allow)
                        if probe_http:
                            probe = dict(probe)
                            probe['fallback_http'] = probe_http
                            probe['ok'] = False
                    box['res'] = (job[0], job[1], probe)
                except Exception as exc:
                    box['res'] = (job[0], job[1], {
                        'ok': False, 'error': type(exc).__name__, 'error_class': 'http',
                        'origin': 'servidor', 'sample_ts': time.time(),
                    })

            th = threading.Thread(target=target)
            th.daemon = True
            th.start()
            return th, box

        while (pending or active) and _wh_deadline_left(deadline) > 0.02:
            while pending and len(active) < workers and _wh_deadline_left(deadline) > 0.01:
                active.append(launch(pending.pop(0)))
            still = []
            for th, box in active:
                th.join(0.01)
                if th.is_alive():
                    still.append((th, box))
                elif box.get('res'):
                    results.append(box['res'])
            active = still
            if not pending and not active:
                break
            if active and _wh_deadline_left(deadline) <= 0.02:
                break
        # No esperar hilos que superaron el presupuesto.
        if pending or active:
            details['web_health_budget'] = 'sondas recortadas por tiempo'
        http_fresh = bool(results)
        fail_rounds = wh.setdefault('http_fail', {})
        ok_rounds = wh.setdefault('http_ok', {})
        domain_http = dict(wh.get('http_domain') or {})
        endpoints = wh.setdefault('http_endpoints', {})
        by_dom = {}
        for name, url, probe in results:
            by_dom.setdefault(name, []).append((url, probe))
            stored = dict(probe or {})
            stored['url'] = sanitize_web_text(url, 180)
            endpoints[_wh_endpoint_key(url)] = stored
        incomplete_domains = set()
        for name, pairs in by_dom.items():
            probes = []
            for url, probe in pairs:
                item = dict(probe or {})
                if item.get('protected') and str(name or '').lower() in auth_ok:
                    item['ok'] = True
                    item['auth_expected'] = True
                # Un fallback HTTP correcto no convierte un fallo TLS en OK.
                if item.get('tls_error') or item.get('error_class') == 'tls':
                    item['ok'] = False
                probes.append(item)
            wanted = expected_urls.get(name) or []
            got = set(url for url, _probe in pairs)
            complete = bool(wanted) and all(url in got for url in wanted)
            if not complete:
                incomplete_domains.add(name)
                details['web_health_partial'] = 'ronda HTTP incompleta'
            bad = [p for p in probes if not p.get('ok')]
            chosen = bad[0] if bad else (probes[0] if probes else {})
            sample = {
                'ok': bool(chosen.get('ok')) and complete and not bad,
                'status': chosen.get('status'),
                'final_status': chosen.get('final_status'),
                'total_ms': chosen.get('total_ms'),
                'error': chosen.get('error'),
                'protected': bool(chosen.get('protected')) and not bad,
                'origin': 'servidor',
                'sample_ts': chosen.get('sample_ts') or now,
                'urls': len(probes),
                'expected_urls': len(wanted),
                'complete': complete,
                'tls_error': chosen.get('tls_error'),
                'error_class': chosen.get('error_class'),
                'redirects': chosen.get('redirects') or [],
            }
            domain_http[name] = sample
            if complete:
                fresh_http[name] = sample
                if sample.get('ok'):
                    ok_rounds[name] = int(ok_rounds.get(name) or 0) + 1
                    fail_rounds[name] = 0
                elif name in grace_domains and _wh_update_like_sample(sample):
                    # Durante el arranque del contenedor no cuenta como ronda fallida.
                    pass
                else:
                    fail_rounds[name] = int(fail_rounds.get(name) or 0) + 1
                    ok_rounds[name] = 0
        wh['http_fail'] = fail_rounds
        wh['http_ok'] = ok_rounds
        wh['http_domain'] = domain_http
        wh['http_endpoints'] = endpoints
        if results:
            # Una ronda parcial no consume el intervalo: el resto se reintenta.
            if not incomplete_domains and not pending and not active:
                wh['last_http'] = now
            wh['http_rr'] = (rr + max(1, len(by_dom))) % max(1, len(monitored) or 1)
            samples = wh.setdefault('samples', [])
            samples.append({
                'ts': now,
                'ok': sum(1 for v in fresh_http.values() if v.get('ok')),
                'n': len(fresh_http),
            })
            wh['samples'] = samples[-2000:]

    incidents = web_health_correlate(
        wh.get('event_buf') or [], _wh_cfg_get(cfg, 'web_health_group_seconds') or 300, cfg
    )
    if grace_domains:
        kept_incidents = []
        for inc in incidents:
            domain = str(inc.get('domain') or '').strip().lower()
            rule = str(inc.get('rule_id') or '')
            if domain in grace_domains and rule in _WH_UPDATE_LOG_RULES:
                continue
            kept_incidents.append(inc)
        incidents = kept_incidents
    present = set(inc.get('id') for inc in incidents)
    for domain, stamps in (wh.get('warn_buckets') or {}).items():
        if len(stamps or []) < warn_th:
            continue
        iid = web_health_incident_id('php_warning', domain, '')
        if iid in present:
            continue
        incidents.append({
            'id': iid,
            'domain': domain,
            'rule_id': 'php_warning',
            'severity': 'medium',
            'title': 'PHP registró avisos repetidos',
            'what': 'Hay {} avisos PHP en la ventana de {} s. Un aviso aislado no demuestra caída.'.format(
                len(stamps), int(window)
            ),
            'impact': 'Impacto no confirmado salvo que coincida con errores HTTP.',
            'causes': ['Código o plugin que genera avisos repetidos.'],
            'actions': ['Agrupar y revisar el componente citado.'],
            'confidence': 'media',
            'evidence': [],
            'component': '',
            'count': len(stamps),
            'facts': True,
        })
    confirm = int(_wh_cfg_get(cfg, 'web_health_http_fail_confirm') or 2)
    monitored_names = set(d.get('name') for d in monitored)
    for name, probe in fresh_http.items():
        if name not in monitored_names:
            continue
        fails = int((wh.get('http_fail') or {}).get(name) or 0)
        if (
            probe and not probe.get('ok') and fails >= confirm
            and not (name in grace_domains and _wh_update_like_sample(probe))
        ):
            incidents.append({
                'id': web_health_incident_id('http_local', name, ''),
                'domain': name,
                'rule_id': 'http_local',
                'severity': 'high',
                'title': 'La web no responde correctamente en la comprobación desde el servidor',
                'what': _wh_http_human(name, probe),
                'impact': 'Si el fallo se confirma también desde fuera, los visitantes pueden no usar el sitio.',
                'causes': [
                    'Hecho: {} rondas fallidas consecutivas.'.format(fails),
                    'Hipótesis pendiente de contraste externo.',
                ],
                'actions': ['Revisar error_log', 'Contrastar desde un punto externo'],
                'confidence': 'media',
                'evidence': [sanitize_web_text(str(probe.get('error') or probe.get('status')), 120)],
                'count': fails,
                'facts': True,
            })
    failed_now = [
        name for name, probe in fresh_http.items()
        if probe and not probe.get('ok') and not probe.get('protected')
        and not (name in grace_domains and _wh_update_like_sample(probe))
    ]
    # Solo una ronda HTTP completa mueve el contador. Una ronda parcial no
    # confirma multi_domain ni borra un fallo anterior.
    http_round_complete = bool(
        scan_http and fresh_http and float(wh.get('last_http') or 0) == float(now)
    )
    if http_round_complete:
        if len(failed_now) >= 2:
            wh['multi_domain_fail'] = int(wh.get('multi_domain_fail') or 0) + 1
        else:
            wh['multi_domain_fail'] = 0
    if fresh_http:
        global_inc = web_health_global_incident(fresh_http, _wh_host_evidence(details))
        if global_inc:
            if global_inc.get('rule_id') == 'global_stack':
                incidents.append(global_inc)
            elif int(wh.get('multi_domain_fail') or 0) >= confirm:
                streak = int(wh.get('multi_domain_fail') or 0)
                global_inc = dict(global_inc)
                global_inc['count'] = streak
                global_inc['causes'] = [
                    'Hecho: {} dominios con fallo HTTP local.'.format(len(failed_now)),
                    'Hecho: {} rondas fallidas consecutivas.'.format(streak),
                    'Hipótesis pendiente: servicio común (web, PHP o base de datos).',
                ]
                incidents.append(global_inc)

    http_now = dict(wh.get('http_domain') or {})
    http_now.update(fresh_http)
    for inc in incidents:
        if inc.get('rule_id') != 'php_warning':
            continue
        sample = http_now.get(inc.get('domain')) or {}
        sample_age = now - float(sample.get('sample_ts') or 0)
        http_interval = float(_wh_cfg_get(cfg, 'web_health_http_interval_seconds') or 300)
        if sample.get('ok') and sample.get('sample_ts') and sample_age <= http_interval:
            what = inc.get('what') or ''
            if 'no es una caída' not in what:
                inc['what'] = what + ' La comprobación HTTP local responde bien: no es una caída de la web.'
        elif sample.get('sample_ts'):
            what = inc.get('what') or ''
            if 'muestra HTTP' not in what:
                inc['what'] = what + ' La última muestra HTTP tiene {} s; no se usa como prueba actual.'.format(int(max(0, sample_age)))
            inc['impact'] = 'Impacto no confirmado: no hay una comprobación HTTP actual y correcta.'
            inc['actions'] = [
                'Revisar el aviso repetido en el error_log del dominio.',
                'No afirmar que la web responde con una muestra antigua o fallida.',
            ]

    web_health_mark_attacks(incidents, wh, fresh_http, window, now)

    if _wh_cfg_get(cfg, 'web_health_wordpress_enabled') and _wh_deadline_left(deadline) > 1:
        due = force.get('wordpress') or now - float(wh.get('last_wp') or 0) >= float(
            _wh_cfg_get(cfg, 'web_health_wordpress_interval_seconds') or 86400
        )
        if due:
            audits = []
            for dom in monitored:
                if _wh_deadline_left(deadline) < 1:
                    break
                if dom.get('wordpress'):
                    audits.append(web_health_wordpress_audit(dom, timeout=min(8, max(2, int(_wh_deadline_left(deadline))))))
            wh['wordpress'] = audits
            wh['last_wp'] = now

    store = wh.setdefault('incidents', {})
    emit_problem = problem

    def problem(key, message, threshold=2):
        rec = store.get(key) if isinstance(store.get(key), dict) else {}
        domains = web_health_incident_domains(rec) or [
            str(rec.get('domain') or '').strip().lower()
        ]
        rule = str(rec.get('rule_id') or '')
        held = bool(domains) and all(name in grace_domains for name in domains if name)
        update_rule = rule in _WH_UPDATE_LOG_RULES or rule in ('http_local', 'multi_domain', 'global_stack')
        if held and update_rule:
            rec['status'] = 'espera_actualizacion'
            store[key] = rec
            return
        emit_problem(key, message, threshold)

    auth_ok_now = set(str(x).lower() for x in (_wh_cfg_get(cfg, 'web_health_auth_ok_domains') or []))
    for iid, rec in list(store.items()):
        domain = str(rec.get('domain') or '').lower()
        rule = str(rec.get('rule_id') or '')
        evidence = ' '.join(str(x) for x in (rec.get('evidence') or []))
        drop = False
        reason = ''
        if rule == 'http_local' and domain in auth_ok_now:
            sample = fresh_http.get(rec.get('domain')) or fresh_http.get(domain) or {}
            status = sample.get('final_status') if sample.get('final_status') is not None else sample.get('status')
            hard_fail = (
                status is None
                or status in (500, 502, 503, 504)
                or sample.get('tls_error')
                or sample.get('error_class') in (
                    'tls', 'timeout', 'dns', 'http', 'ssrf', 'budget',
                    'http_500', 'http_502', 'http_503', 'http_504',
                )
                or not sample.get('complete', False)
            )
            expected_auth = bool(sample) and status in (401, 403) and not hard_fail
            if expected_auth:
                drop = True
                reason = '403 esperado para este dominio'
        elif rule == 'ah01071' and 'primary script unknown' in evidence.lower() and 'php fatal' not in evidence.lower():
            drop = True
            reason = 'AH01071 por script inexistente, no es caída de PHP'
        elif rule == 'php_notice' and 'PHP Warning' in evidence:
            drop = True
            reason = 'el aviso era un Warning, no un Notice'
        if drop:
            web_health_admin_close(state, iid, reason, 'nova')
            store = wh.setdefault('incidents', {})
    active_ids = set()
    history = wh.setdefault('history', [])
    verified = list(wh.get('verified_recoveries') or [])
    open_alerts = state.get('alerts') or {}
    verified = [k for k in verified if k in open_alerts or k in store]
    recover_n = int(_wh_cfg_get(cfg, 'web_health_http_recover_confirm') or 2)
    fresh_rules = set()
    if events:
        for inc in incidents:
            if inc.get('rule_id') not in ('http_local', 'multi_domain', 'global_stack'):
                fresh_rules.add(inc.get('id'))
    corr_by_domain = {}
    for inc in incidents:
        if inc.get('rule_id') == 'corr_modsec_body':
            corr_by_domain[inc.get('domain')] = inc.get('id')
    corr_domains = set(corr_by_domain)
    for iid, rec in list(store.items()):
        if rec.get('rule_id') == 'modsec_body' and rec.get('domain') in corr_domains:
            new_id = corr_by_domain.get(rec.get('domain'))
            if new_id:
                _wh_rekey_web_id(state, iid, new_id)
            store.pop(iid, None)
    verified = list(wh.get('verified_recoveries') or [])
    verified = [k for k in verified if k in (state.get('alerts') or {}) or k in store]
    # Una muestra fresca fallida cancela la recuperación aunque aún no reabra por umbral.
    for name, sample in fresh_http.items():
        if not sample or sample.get('ok'):
            continue
        iid = web_health_incident_id('http_local', name, '')
        verified = [x for x in verified if x != iid]
        if iid not in store and iid in (state.get('alerts') or {}):
            restored = None
            for rec in reversed(history):
                if isinstance(rec, dict) and rec.get('id') == iid:
                    restored = dict(rec)
                    break
            restored = restored or {
                'id': iid, 'domain': name, 'rule_id': 'http_local',
                'title': 'La web no responde correctamente en la comprobación desde el servidor',
                'severity': 'high',
            }
            restored['status'] = 'activa'
            restored['ok_streak'] = 0
            restored.pop('resolved_at', None)
            store[iid] = restored
    # Un fallo o una muestra incompleta de un dominio afectado invalida la
    # recuperación pendiente de multi_domain y global_stack, aunque no se
    # alcance otra vez el umbral de apertura.
    if scan_http:
        alerts_now = state.get('alerts') if isinstance(state.get('alerts'), dict) else {}
        for key in list(verified):
            rec = store.get(key) if isinstance(store.get(key), dict) else None
            rule = str((rec or {}).get('rule_id') or '')
            if rule not in ('multi_domain', 'global_stack'):
                rec = None
                if key in ('web_multi_domain_down', 'web_global_stack') or key in alerts_now:
                    for item in reversed(history):
                        if isinstance(item, dict) and item.get('id') == key and item.get('rule_id') in ('multi_domain', 'global_stack'):
                            rec = item
                            break
                if rec is None and key == 'web_multi_domain_down':
                    rec = {'id': key, 'rule_id': 'multi_domain', 'domain': '', 'affected': []}
                elif rec is None and key == 'web_global_stack':
                    rec = {'id': key, 'rule_id': 'global_stack', 'domain': '', 'affected': []}
                if rec is None:
                    continue
            affected = rec.get('affected') or [x for x in str(rec.get('domain') or '').split(',') if x]
            if not affected:
                continue
            failed = False
            incomplete = False
            for name in affected:
                sample = fresh_http.get(name)
                if not sample or sample.get('complete', True) is False:
                    incomplete = True
                    continue
                if not sample.get('ok'):
                    failed = True
            if not failed and not incomplete:
                continue
            verified = [x for x in verified if x != key]
            restored = dict(store.get(key) or rec)
            restored['id'] = key
            restored['status'] = 'activa'
            restored['ok_streak'] = 0
            restored['affected'] = affected
            restored.pop('resolved_at', None)
            restored.pop('recovery_check', None)
            store[key] = restored
    for inc in incidents:
        iid = inc['id']
        active_ids.add(iid)
        if iid in verified:
            verified = [x for x in verified if x != iid]
        old = store.get(iid) or {}
        fresh = (not old) or (iid in fresh_rules) or (inc.get('rule_id') in ('http_local',) and (inc.get('domain') in fresh_http))
        added = int(inc.get('count') or 1) if fresh or not old else 0
        store[iid] = {
            'id': iid,
            'status': 'activa',
            'domain': inc.get('domain'),
            'severity': inc.get('severity'),
            'title': inc.get('title'),
            'what': inc.get('what'),
            'impact': inc.get('impact'),
            'causes': inc.get('causes'),
            'actions': inc.get('actions'),
            'confidence': inc.get('confidence'),
            'evidence': inc.get('evidence'),
            'component': inc.get('component'),
            'rule_id': inc.get('rule_id'),
            'attack': bool(inc.get('attack')),
            'attack_kind': inc.get('attack_kind') or '',
            'attack_ips': list(inc.get('attack_ips') or []),
            'affected': inc.get('affected') or ([x for x in str(inc.get('domain') or '').split(',') if x] if inc.get('rule_id') in ('global_stack', 'multi_domain') else old.get('affected')),
            'first_seen': old.get('first_seen') or now,
            'last_seen': now if fresh or not old else old.get('last_seen') or now,
            'count': int(inc.get('count') or 1),
            'ok_streak': 0,
        }
    for iid, rec in list(store.items()):
        if iid in active_ids:
            if _wh_min_severity_ok(cfg, rec.get('severity') or 'medium'):
                problem(iid, '{} | {} | {}'.format(
                    rec.get('title'), rec.get('domain') or '',
                    _WH_SEVERITY_ES.get(rec.get('severity'), ''),
                ), 1)
            continue
        domain = rec.get('domain') or ''
        rule = str(rec.get('rule_id') or '')
        # http_tls de _global nace del registro, no de una sonda HTTP de ese nombre.
        if rule == 'http_tls' and domain not in fresh_http:
            scan = wh.get('log_scan') or {}
            cov = (scan.get('domains') or {}).get(domain) or (wh.get('log_coverage') or {}).get(domain) or {}
            scan_ok = bool(
                wh.get('log_scanned')
                and scan.get('complete')
                and scan.get('ts') == now
                and cov
                and cov.get('ok')
                and not cov.get('missing')
                and not cov.get('loss')
                and not cov.get('saturated')
                and not wh.get('log_backlog')
            )
            still = any(
                (ev.get('domain') or '') == domain and 'http_tls' in (ev.get('rule_ids') or [])
                for ev in (wh.get('event_buf') or [])
            )
            if still:
                rec['ok_streak'] = 0
                rec['status'] = 'activa'
                if _wh_min_severity_ok(cfg, rec.get('severity') or 'medium'):
                    problem(iid, '{} | {} | {}'.format(rec.get('title'), domain, 'ALTO'), 1)
                store[iid] = rec
                continue
            if scan_ok:
                rec['ok_streak'] = int(rec.get('ok_streak') or 0) + 1
                if rec['ok_streak'] >= recover_n:
                    rec['status'] = 'resuelta'
                    rec['resolved_at'] = now
                    rec['recovery_check'] = 'sin fallo TLS en el registro tras {} lecturas completas'.format(recover_n)
                    history.append(rec)
                    if iid not in verified:
                        verified.append(iid)
                    store.pop(iid, None)
                    continue
                rec['status'] = 'recuperacion_en_observacion'
                if _wh_min_severity_ok(cfg, rec.get('severity') or 'medium'):
                    problem(iid, '{} | {} | en observación'.format(rec.get('title'), domain), 1)
                store[iid] = rec
                continue
            rec['status'] = 'sin_evidencia_nueva'
            if _wh_min_severity_ok(cfg, rec.get('severity') or 'medium'):
                problem(iid, '{} | {} | sin lectura completa'.format(rec.get('title'), domain), 1)
            store[iid] = rec
            continue
        if rule in ('http_local', 'multi_domain', 'global_stack') or rule.startswith('http'):
            sample = fresh_http.get(domain) if domain in fresh_http else None
            if rule in ('multi_domain', 'global_stack'):
                affected = rec.get('affected') or [x for x in str(domain).split(',') if x]
                if not affected or any(name not in fresh_http for name in affected):
                    rec['status'] = 'sin_evidencia_nueva'
                    if _wh_min_severity_ok(cfg, rec.get('severity') or 'medium'):
                        problem(iid, '{} | sigue abierta'.format(rec.get('title')), 1)
                    store[iid] = rec
                    continue
                still = [name for name in affected if not (fresh_http.get(name) or {}).get('ok')]
                if still:
                    rec['ok_streak'] = 0
                    if _wh_min_severity_ok(cfg, rec.get('severity') or 'medium'):
                        problem(iid, '{} | ALTO'.format(rec.get('title')), 1)
                    store[iid] = rec
                    continue
                sample = {'ok': True, 'sample_ts': now}
            if sample and sample.get('ok') and sample.get('complete', True):
                rec['ok_streak'] = int(rec.get('ok_streak') or 0) + 1
            elif sample and not sample.get('ok'):
                rec['ok_streak'] = 0
                rec['status'] = 'activa'
                if _wh_min_severity_ok(cfg, rec.get('severity') or 'medium'):
                    problem(iid, '{} | {} | {}'.format(rec.get('title'), domain, 'ALTO'), 1)
                store[iid] = rec
                continue
            else:
                rec['status'] = 'sin_evidencia_nueva'
                if _wh_min_severity_ok(cfg, rec.get('severity') or 'medium'):
                    problem(iid, '{} | {} | sigue abierta'.format(rec.get('title'), domain), 1)
                store[iid] = rec
                continue
            if rec['ok_streak'] >= recover_n:
                rec['status'] = 'resuelta'
                rec['resolved_at'] = now
                if rec.get('attack'):
                    rec['recovery_check'] = 'el ataque dejó de repetirse y la portada responde'
                else:
                    rec['recovery_check'] = 'sondas HTTP nuevas y completas: {}'.format(recover_n)
                history.append(rec)
                if iid not in verified:
                    verified.append(iid)
                store.pop(iid, None)
            else:
                rec['status'] = 'recuperacion_en_observacion'
                if _wh_min_severity_ok(cfg, rec.get('severity') or 'medium'):
                    problem(iid, '{} | {} | en observación'.format(rec.get('title'), domain), 1)
                store[iid] = rec
        elif rule == 'apache_internal':
            scan = wh.get('log_scan') or {}
            cov = (scan.get('domains') or {}).get(domain) or (wh.get('log_coverage') or {}).get(domain) or {}
            scan_ok = bool(
                wh.get('log_scanned')
                and scan.get('complete')
                and scan.get('ts') == now
                and cov
                and cov.get('ok')
                and not cov.get('missing')
                and not cov.get('loss')
                and not cov.get('saturated')
                and not wh.get('log_backlog')
            )
            still = any(
                (ev.get('domain') or '') == domain and 'apache_internal' in (ev.get('rule_ids') or [])
                for ev in (wh.get('event_buf') or [])
            )
            sample = fresh_http.get(domain) if domain in fresh_http else None
            if not sample:
                sample = (wh.get('http_domain') or {}).get(domain) or {}
                http_interval = float(_wh_cfg_get(cfg, 'web_health_http_interval_seconds') or 300)
                sample_age = now - float(sample.get('sample_ts') or 0)
                if not sample.get('sample_ts') or sample_age > http_interval:
                    sample = {}
            site_ok = bool(sample and sample.get('ok') and sample.get('complete', True))
            if still:
                rec['ok_streak'] = 0
                rec['status'] = 'activa'
                if _wh_min_severity_ok(cfg, rec.get('severity') or 'medium'):
                    problem(iid, '{} | {} | {}'.format(rec.get('title'), domain, 'MEDIO'), 1)
                store[iid] = rec
                continue
            if scan_ok and site_ok:
                rec['ok_streak'] = int(rec.get('ok_streak') or 0) + 1
                if rec['ok_streak'] >= recover_n:
                    rec['status'] = 'resuelta'
                    rec['resolved_at'] = now
                    rec['recovery_check'] = (
                        'sin ciclo interno de Apache y portada correcta tras {} lecturas'.format(recover_n)
                    )
                    history.append(rec)
                    if iid not in verified:
                        verified.append(iid)
                    store.pop(iid, None)
                    continue
                rec['status'] = 'recuperacion_en_observacion'
                if _wh_min_severity_ok(cfg, rec.get('severity') or 'medium'):
                    problem(iid, '{} | {} | en observación'.format(rec.get('title'), domain), 1)
                store[iid] = rec
                continue
            rec['status'] = 'sin_evidencia_nueva'
            if _wh_min_severity_ok(cfg, rec.get('severity') or 'medium'):
                problem(iid, '{} | {} | sin repetición observada'.format(rec.get('title'), domain), 1)
            store[iid] = rec
        elif rule == 'upstream_timeout':
            still = any(
                (ev.get('domain') or '') == domain and 'upstream_timeout' in (ev.get('rule_ids') or [])
                for ev in (wh.get('event_buf') or [])
            )
            sample = fresh_http.get(domain) if domain in fresh_http else None
            if not sample:
                sample = (wh.get('http_domain') or {}).get(domain) or {}
                http_interval = float(_wh_cfg_get(cfg, 'web_health_http_interval_seconds') or 300)
                sample_age = now - float(sample.get('sample_ts') or 0)
                if not sample.get('sample_ts') or sample_age > http_interval:
                    sample = {}
            site_ok = bool(sample and sample.get('ok') and sample.get('complete', True))
            if still:
                rec['ok_streak'] = 0
                rec['status'] = 'activa'
                if _wh_min_severity_ok(cfg, rec.get('severity') or 'medium'):
                    problem(iid, '{} | {} | {}'.format(rec.get('title'), domain, 'ALTO'), 1)
                store[iid] = rec
                continue
            if site_ok:
                rec['ok_streak'] = int(rec.get('ok_streak') or 0) + 1
                if rec['ok_streak'] >= recover_n:
                    rec['status'] = 'resuelta'
                    rec['resolved_at'] = now
                    rec['recovery_check'] = (
                        'sin nuevo timeout del proxy y portada correcta tras {} lecturas'.format(recover_n)
                    )
                    history.append(rec)
                    if iid not in verified:
                        verified.append(iid)
                    store.pop(iid, None)
                    continue
                rec['status'] = 'recuperacion_en_observacion'
                if _wh_min_severity_ok(cfg, rec.get('severity') or 'medium'):
                    problem(iid, '{} | {} | en observación'.format(rec.get('title'), domain), 1)
                store[iid] = rec
                continue
            rec['status'] = 'sin_evidencia_nueva'
            if _wh_min_severity_ok(cfg, rec.get('severity') or 'medium'):
                problem(iid, '{} | {} | sin repetición observada'.format(rec.get('title'), domain), 1)
            store[iid] = rec
        else:
            if rule == 'php_warning':
                scan = wh.get('log_scan') or {}
                cov = (scan.get('domains') or {}).get(domain) or (wh.get('log_coverage') or {}).get(domain) or {}
                scan_ok = bool(
                    wh.get('log_scanned')
                    and scan.get('complete')
                    and scan.get('ts') == now
                    and cov
                    and cov.get('ok')
                    and not cov.get('missing')
                    and not cov.get('loss')
                    and not cov.get('saturated')
                    and not wh.get('log_backlog')
                )
                recent = len((wh.get('warn_buckets') or {}).get(domain) or [])
                window_hits = sum(
                    1 for ev in (wh.get('event_buf') or [])
                    if (ev.get('domain') or '') == domain and 'php_warning' in (ev.get('rule_ids') or [])
                )
                seq = scan.get('id')
                gap_until = float((wh.get('coverage_gaps') or {}).get(domain) or 0)
                if now < gap_until:
                    scan_ok = False
                if scan_ok and recent < warn_th and window_hits < warn_th and rec.get('warn_scan_seq') != seq:
                    rec['ok_streak'] = int(rec.get('ok_streak') or 0) + 1
                    rec['warn_scan_seq'] = seq
                    if rec['ok_streak'] >= recover_n:
                        rec['status'] = 'resuelta'
                        rec['resolved_at'] = now
                        rec['recovery_check'] = (
                            'avisos PHP por debajo del umbral ({}) tras {} lecturas completas'.format(warn_th, recover_n)
                        )
                        history.append(rec)
                        if iid not in verified:
                            verified.append(iid)
                        store.pop(iid, None)
                        continue
                    rec['status'] = 'recuperacion_en_observacion'
                    if _wh_min_severity_ok(cfg, rec.get('severity') or 'medium'):
                        problem(iid, '{} | {} | en observación'.format(rec.get('title'), domain), 1)
                    store[iid] = rec
                    continue
                if not scan_ok:
                    rec['status'] = 'sin_evidencia_nueva'
                    if _wh_min_severity_ok(cfg, rec.get('severity') or 'medium'):
                        problem(iid, '{} | {} | sin lectura completa'.format(rec.get('title'), domain), 1)
                    store[iid] = rec
                    continue
            if rule != 'php_warning' and not str(rule).startswith('http') and rule not in (
                'multi_domain', 'global_stack'
            ):
                scan = wh.get('log_scan') or {}
                cov = (scan.get('domains') or {}).get(domain) or (wh.get('log_coverage') or {}).get(domain) or {}
                scan_ok = bool(
                    wh.get('log_scanned')
                    and scan.get('complete')
                    and scan.get('ts') == now
                    and cov
                    and cov.get('ok')
                    and not cov.get('missing')
                    and not cov.get('loss')
                    and not cov.get('saturated')
                    and not wh.get('log_backlog')
                )
                gap_until = float((wh.get('coverage_gaps') or {}).get(domain) or 0)
                if now < gap_until:
                    scan_ok = False
                still = any(
                    (ev.get('domain') or '') == domain and rule in (ev.get('rule_ids') or [])
                    for ev in (wh.get('event_buf') or [])
                )
                site_ok = True
                if domain and domain != '_global':
                    sample = fresh_http.get(domain) if domain in fresh_http else None
                    if not sample:
                        sample = (wh.get('http_domain') or {}).get(domain) or {}
                        http_interval = float(_wh_cfg_get(cfg, 'web_health_http_interval_seconds') or 300)
                        sample_age = now - float(sample.get('sample_ts') or 0)
                        if not sample.get('sample_ts') or sample_age > http_interval:
                            sample = {}
                    site_ok = bool(sample and sample.get('ok') and sample.get('complete', True))
                seq = scan.get('id')
                if still:
                    rec['ok_streak'] = 0
                    rec['status'] = 'activa'
                    if _wh_min_severity_ok(cfg, rec.get('severity') or 'medium'):
                        problem(iid, '{} | {} | {}'.format(
                            rec.get('title'), domain, _WH_SEVERITY_ES.get(rec.get('severity'), '')
                        ), 1)
                    store[iid] = rec
                    continue
                if scan_ok and site_ok and rec.get('recover_scan_seq') != seq:
                    rec['ok_streak'] = int(rec.get('ok_streak') or 0) + 1
                    rec['recover_scan_seq'] = seq
                    if rec['ok_streak'] >= recover_n:
                        rec['status'] = 'resuelta'
                        rec['resolved_at'] = now
                        rec['recovery_check'] = (
                            'el error de registro no se repitió tras {} lecturas completas'.format(recover_n)
                        )
                        history.append(rec)
                        if iid not in verified:
                            verified.append(iid)
                        store.pop(iid, None)
                        continue
                    rec['status'] = 'recuperacion_en_observacion'
                    if _wh_min_severity_ok(cfg, rec.get('severity') or 'medium'):
                        problem(iid, '{} | {} | en observación'.format(rec.get('title'), domain), 1)
                    store[iid] = rec
                    continue
            rec['status'] = 'sin_evidencia_nueva'
            if _wh_min_severity_ok(cfg, rec.get('severity') or 'medium'):
                problem(iid, '{} | {} | sin repetición observada'.format(rec.get('title'), domain), 1)
            store[iid] = rec

    keep = now - 86400 * int(_wh_cfg_get(cfg, 'web_health_retention_days') or 30)
    wh['history'] = [h for h in history if float(h.get('resolved_at') or now) >= keep][-200:]
    wh['verified_recoveries'] = verified
    wh['incidents'] = store
    wh['last_run'] = now
    wh['last_duration_ms'] = int((time.monotonic() - started) * 1000)
    details['web_health'] = '{} monitorizados / {} incidencias / {} omitidos'.format(
        len(monitored), len(store), len(skipped))
    details['web_health_domains'] = len(domains)
    details['web_health_incidents'] = len(store)
    details['web_health_skipped'] = len(skipped)
    details['web_health_origin'] = 'servidor'
    details['web_health_ms'] = wh['last_duration_ms']
    details['web_health_coverage'] = '{}/{}'.format(len(monitored), len(domains))
    details['web_health_unknown'] = len([d for d in skipped if (d.get('status') == 'unknown')])
    avail = _wh_availability(wh.get('samples'), now, 86400)
    if avail is not None:
        details['web_health_avail_24h'] = avail
    avail7 = _wh_availability(wh.get('samples'), now, 86400 * 7)
    if avail7 is not None:
        details['web_health_avail_7d'] = avail7
    avail30 = _wh_availability(wh.get('samples'), now, 86400 * 30)
    if avail30 is not None:
        details['web_health_avail_30d'] = avail30
    return {'enabled': True, 'incidents': list(store.values()), 'domains': domains}


def _wh_user_ok(user):
    user = str(user or '')
    if not user or user == 'root':
        return False
    if not re.match(r'^[a-z_][a-z0-9_.-]{0,31}$', user):
        return False
    try:
        import pwd
        pw = pwd.getpwnam(user)
    except Exception:
        return False
    return int(pw.pw_uid) != 0


def _wh_php_bin(domain_info):
    raw = str((domain_info or {}).get('php') or '')
    match = re.search(r'(\d+\.\d+)', raw)
    if match:
        cand = '/opt/plesk/php/{}/bin/php'.format(match.group(1))
        if os.path.isfile(cand) and os.access(cand, os.X_OK):
            return cand
    return None


def web_health_wordpress_audit(domain_info, timeout=20):
    """Auditoría de solo lectura. Nunca ejecuta WordPress como root."""
    result = {
        'domain': domain_info.get('name'),
        'detected': bool(domain_info.get('wordpress')),
        'toolkit': False,
        'wp_cli': False,
        'notes': [],
        'version': None,
        'plugins': [],
        'themes': [],
    }
    root = domain_info.get('www_root') or ''
    if not result['detected']:
        return result
    version_php = os.path.join(root, 'wp-includes', 'version.php')
    if os.path.isfile(version_php) and not os.path.islink(version_php):
        try:
            with open(version_php, 'r') as fh:
                text = fh.read(4000)
            match = re.search(r"\$wp_version\s*=\s*'([^']+)'", text)
            if match:
                result['version'] = match.group(1)
        except OSError:
            result['notes'].append('No se pudo leer version.php')
    if os.path.isfile(os.path.join(root, '.maintenance')):
        result['notes'].append('Existe .maintenance (posible modo mantenimiento)')
    cfg_path = os.path.join(root, 'wp-config.php')
    if os.path.isfile(cfg_path) and not os.path.islink(cfg_path):
        try:
            with open(cfg_path, 'r') as fh:
                cfg_txt = fh.read(8000)
            if re.search(r"WP_DEBUG'\s*,\s*true", cfg_txt, re.I):
                result['notes'].append('WP_DEBUG activo en wp-config.php')
        except OSError:
            pass
    plugins_dir = os.path.join(root, 'wp-content', 'plugins')
    if os.path.isdir(plugins_dir):
        try:
            result['plugins'] = sorted(
                name for name in os.listdir(plugins_dir)
                if os.path.isdir(os.path.join(plugins_dir, name)) and not name.startswith('.')
            )[:80]
        except OSError:
            result['notes'].append('No se pudieron listar plugins')
    if shutil.which('plesk'):
        rc, out = command(['plesk', 'ext', 'wp-toolkit', '--list'], min(8, timeout))
        if rc == 0:
            result['toolkit'] = True
    wp = _wh_find_wp_cli()
    user = domain_info.get('sys_user') or ''
    if not wp:
        result['notes'].append('WP-CLI no disponible; auditoría limitada a ficheros')
        return result
    if not _wh_user_ok(user):
        result['notes'].append('Sin usuario de alojamiento seguro; no se ejecuta WP-CLI como root')
        return result
    result['wp_cli'] = True
    php = _wh_php_bin(domain_info)
    prefix = ['sudo', '-u', user, '--']
    if php:
        prefix.extend([php, wp])
    else:
        prefix.append(wp)
    base = prefix + ['--skip-plugins', '--skip-themes', '--path=' + root]
    rc, out = command(base + ['core', 'version'], timeout)
    if rc == 0 and out.strip():
        result['version'] = out.strip().splitlines()[-1][:40]
    elif rc != 0:
        result['notes'].append('WP-CLI no devolvió la versión')
    rc, out = command(base + ['core', 'verify-checksums'], timeout)
    if rc == 0:
        result['notes'].append('Checksums del núcleo correctos')
    elif rc != 99:
        result['notes'].append('Checksums del núcleo: no verificados o con diferencias (no implica infección)')
    return result


def _wh_probe_labels(kinds):
    labels = []
    for kind in kinds:
        label = _WH_PROBE_LABELS.get(kind) or kind
        if label and label not in labels:
            labels.append(label)
    return labels


def web_health_mark_attacks(incidents, wh, fresh_http, window, now):
    """Si la incidencia nace de sondas conocidas, el aviso debe decir ATAQUE."""
    window = float(window or 300)
    probes = [p for p in (wh.get('probe_buf') or []) if isinstance(p, dict)]
    for inc in incidents or []:
        rule = str(inc.get('rule_id') or '')
        if rule not in ('http_500', 'http_502', 'http_503', 'apache_internal', 'ah01075'):
            continue
        domain = inc.get('domain') or ''
        related = [
            p for p in probes
            if (p.get('domain') or '') == domain and -5 <= now - float(p.get('ts') or 0) <= window
        ]
        evidence = ' '.join(str(x) for x in (inc.get('evidence') or []))
        kinds = []
        ips = []
        for line in inc.get('evidence') or []:
            parsed = web_health_probe_from_line(line)
            if parsed:
                kinds.append(parsed.get('kind'))
                if parsed.get('ip'):
                    ips.append(parsed.get('ip'))
            else:
                kind = web_health_probe_kind(line)
                if kind:
                    kinds.append(kind)
        client_ips = re.findall(r'\[client ([0-9a-fA-F\.:]+)', evidence)
        if rule == 'apache_internal' and client_ips:
            related_ip = [p for p in related if p.get('ip') in client_ips]
            if related_ip:
                related = related_ip
        for item in related:
            if item.get('kind'):
                kinds.append(item.get('kind'))
            if item.get('ip'):
                ips.append(item.get('ip'))
        kinds = [k for k in kinds if k]
        uniq_ips = []
        for ip in ips + client_ips:
            if ip and ip not in uniq_ips:
                uniq_ips.append(ip)
        probe_hits = len(related)
        evidence_hits = sum(1 for line in (inc.get('evidence') or []) if web_health_probe_from_line(line) or web_health_probe_kind(line))
        enough = False
        if rule.startswith('http_') and evidence_hits and evidence_hits >= len(inc.get('evidence') or []):
            enough = True
        elif probe_hits >= 3 and kinds:
            enough = True
        elif rule == 'apache_internal' and client_ips and probe_hits >= 1 and kinds:
            enough = True
        if not enough:
            continue
        labels = _wh_probe_labels(kinds)[:4]
        sample = (fresh_http or {}).get(domain) or {}
        site_ok = bool(sample.get('ok') and sample.get('complete', True))
        inc['attack'] = True
        inc['attack_kind'] = ', '.join(labels) or 'sondeo automatizado'
        inc['attack_ips'] = uniq_ips[:4]
        inc['title'] = 'ATAQUE: sondeo automatizado'
        inc['what'] = (
            'Esto es un ATAQUE automatizado, no un uso normal de la web. '
            'Se están probando rutas típicas de ataque: {}. Origen: {}.'
        ).format(
            inc['attack_kind'],
            ', '.join(inc['attack_ips']) or 'IP no identificada',
        )
        if site_ok:
            inc['severity'] = 'medium'
            inc['impact'] = (
                'La portada responde. El atacante provoca errores en rutas que un visitante normal no usa.'
            )
        elif sample:
            inc['impact'] = (
                'Además del ataque, la comprobación de la portada no está correcta. Hay que tratarlo también como posible caída.'
            )
        else:
            inc['impact'] = (
                'El aviso describe un ataque. La portada no tiene una comprobación HTTP nueva en este ciclo.'
            )
        inc['causes'] = [
            'Hecho: las peticiones coinciden con sondas habituales de ataque.',
            'Hecho: origen {}.'.format(', '.join(inc['attack_ips']) or 'no identificado'),
        ]
        inc['actions'] = [
            'No tratarlo como una avería de la portada si la portada responde.',
            'Dejar actuar el bloqueo automático si las sondas se repiten.',
            'Comprobar que ninguna ruta de sondeo exista de verdad en el sitio.',
        ]
        inc['confidence'] = 'alta'
    return incidents


def web_health_format_alert(incident, recovered=False):
    sev = incident.get('severity') or 'medium'
    icon = '🟢' if recovered else {'critical': '🚨', 'high': '🔴', 'medium': '🟡', 'info': '🔵'}.get(sev, '🟡')
    domain = sanitize_web_text(incident.get('domain') or '—', 120)
    attack = bool(incident.get('attack'))
    if recovered and incident.get('close_kind') == 'domain_removed':
        lines = [
            '⚪ <b>NOVA | DOMINIO ELIMINADO</b>',
            '<b>Servidor:</b> {}'.format(escape_html(HOST)),
            '<b>Dominio:</b> {}'.format(escape_html(domain)),
            '<b>Incidencia:</b> {}'.format(escape_html(incident.get('title') or incident.get('id'))),
            '<b>Cierre:</b> el dominio ya no está en el servidor. No es una recuperación de la web.',
            '<b>Comprobación:</b> {}'.format(escape_html(
                incident.get('recovery_check') or 'dominio ausente en el descubrimiento de Plesk'
            )),
        ]
        return fit_telegram_message('\n'.join(lines))
    if recovered:
        lines = [
            '{} <b>NOVA | {}</b>'.format(icon, 'ATAQUE FINALIZADO' if attack else 'SERVICIO RECUPERADO'),
            '<b>Servidor:</b> {}'.format(escape_html(HOST)),
            '<b>Dominio:</b> {}'.format(escape_html(domain)),
            '<b>Incidencia:</b> {}'.format(escape_html(incident.get('title') or incident.get('id'))),
            '<b>Ocurrencias:</b> {}'.format(int(incident.get('count') or 0)),
            '<b>Comprobación:</b> {}'.format(escape_html(
                incident.get('recovery_check') or 'sin comprobación verificada'
            )),
        ]
        if attack:
            lines.append('<b>Tipo:</b> ataque automatizado')
            if incident.get('attack_kind'):
                lines.append('<b>Sonda:</b> {}'.format(escape_html(incident.get('attack_kind'))))
            if incident.get('attack_ips'):
                lines.append('<b>Origen:</b> {}'.format(escape_html(', '.join(incident.get('attack_ips') or []))))
        return fit_telegram_message('\n'.join(lines))
    lines = [
        '{} <b>NOVA | {}</b>'.format(icon, 'ATAQUE' if attack else 'INCIDENCIA WEB'),
        '<b>Prioridad:</b> {}'.format(_WH_SEVERITY_ES.get(sev, sev)),
        '<b>Servidor:</b> {}'.format(escape_html(HOST)),
        '<b>Dominio:</b> {}'.format(escape_html(domain)),
        '<b>Servicio:</b> {}'.format(escape_html(incident.get('rule_id') or 'web')),
        '<b>Estado:</b> {}'.format(escape_html(incident.get('status') or 'incidencia activa')),
    ]
    if attack:
        lines.append('<b>Tipo:</b> ataque automatizado')
        if incident.get('attack_kind'):
            lines.append('<b>Sonda:</b> {}'.format(escape_html(incident.get('attack_kind'))))
        if incident.get('attack_ips'):
            lines.append('<b>Origen:</b> {}'.format(escape_html(', '.join(incident.get('attack_ips') or []))))
    lines.extend([
        '',
        '<b>¿QUÉ ESTÁ PASANDO?</b>',
        escape_html(incident.get('what') or incident.get('title') or ''),
        '',
        '<b>¿CÓMO AFECTA AL CLIENTE?</b>',
        escape_html(incident.get('impact') or 'Impacto potencial; no confirmado para todos los visitantes.'),
        '',
        '<b>POSIBLES CAUSAS</b>',
    ])
    for cause in (incident.get('causes') or [])[:5]:
        lines.append('• ' + escape_html(cause))
    lines.extend(['', '<b>¿QUÉ DEBO HACER?</b>'])
    for act in (incident.get('actions') or [])[:5]:
        lines.append('• ' + escape_html(act))
    lines.extend([
        '',
        '<b>INFORMACIÓN TÉCNICA</b>',
        'Regla: {}'.format(escape_html(incident.get('rule_id') or '')),
        'Componente: {}'.format(escape_html(sanitize_web_text(incident.get('component') or 'no identificado', 80))),
        'Ocurrencias: {}'.format(int(incident.get('count') or 1)),
        'ID: {}'.format(escape_html(incident.get('id') or '')),
        'Confianza: {}'.format(escape_html(incident.get('confidence') or 'media')),
        'Origen HTTP: comprobación desde este servidor (no desde Internet).',
    ])
    for ev in (incident.get('evidence') or [])[:3]:
        lines.append('Evidencia: {}'.format(escape_html(sanitize_web_text(ev, 160))))
    return fit_telegram_message('\n'.join(lines))


def web_health_report_lines(state):
    d = (state.get('report_details') or {})
    wh = state.get('web_health') or {}
    lines = []
    if not d.get('web_health') and not wh:
        return lines
    lines.append('')
    lines.append('🌐 <b>SALUD WEB</b>')
    lines.append('• <b>Estado:</b> {}'.format(escape_html(d.get('web_health', 'Sin datos'))))
    lines.append('• <b>Origen de las sondas HTTP:</b> este servidor (no Internet)')
    if d.get('web_health_coverage'):
        lines.append('• <b>Cobertura:</b> {}'.format(escape_html(d.get('web_health_coverage'))))
    if d.get('web_health_ms') is not None:
        lines.append('• <b>Duración del módulo:</b> {} ms'.format(int(d.get('web_health_ms') or 0)))
    if d.get('web_health_avail_24h') is not None:
        lines.append('• <b>Muestras locales OK 24h:</b> {}%'.format(d.get('web_health_avail_24h')))
    else:
        lines.append('• <b>Disponibilidad 24h:</b> sin muestras suficientes')
    for label, key in (('7d', 'web_health_avail_7d'), ('30d', 'web_health_avail_30d')):
        if d.get(key) is not None:
            lines.append('• <b>Muestras locales OK {}:</b> {}%'.format(label, d.get(key)))
    if d.get('web_health_discover'):
        lines.append('• <b>Descubrimiento:</b> {}'.format(escape_html(d.get('web_health_discover'))))
    incidents = wh.get('incidents') or {}
    if incidents:
        lines.append('• <b>Incidencias abiertas:</b> {}'.format(len(incidents)))
        for rec in list(incidents.values())[:8]:
            lines.append('  – {} [{}] {}'.format(
                escape_html(rec.get('domain') or ''),
                escape_html(_WH_SEVERITY_ES.get(rec.get('severity'), rec.get('severity'))),
                escape_html(_clip_text(rec.get('title'), 80)),
            ))
    skipped = [x for x in (wh.get('domains') or []) if isinstance(x, dict) and not x.get('monitor')]
    if skipped:
        lines.append('• <b>No monitorizados:</b> {}'.format(
            escape_html(', '.join('{} ({})'.format(x.get('name'), x.get('skip_reason') or 'omitido') for x in skipped[:6]))
        ))
    return lines


def web_health_cli(args):
    dry = bool(getattr(args, 'web_health_dry_run', False))
    write_cycle = (not dry) and bool(getattr(args, 'web_health', False) or dry)
    lock_fd = None
    if (getattr(args, 'web_health', False) or getattr(args, 'web_health_close', None)) and not dry:
        lock_path = '/run/obenus-nova.lock'
        try:
            lock_fd = os.open(lock_path, os.O_CREAT | os.O_RDWR, 0o600)
        except OSError:
            lock_fd = os.open(str(STATE_LOCK) + '.cycle', os.O_CREAT | os.O_RDWR, 0o600)
        fcntl.flock(lock_fd, fcntl.LOCK_EX)
    try:
        return _web_health_cli_body(args)
    finally:
        if lock_fd is not None:
            try:
                fcntl.flock(lock_fd, fcntl.LOCK_UN)
            except OSError:
                pass
            try:
                os.close(lock_fd)
            except OSError:
                pass


def _web_health_cli_body(args):
    cfg = read_json(CONFIG, {})
    state = read_json(STATE, {})
    problems = {}
    details = {}

    def problem(key, message, threshold=2):
        problems[key] = {'message': message, 'threshold': threshold}

    dry = bool(getattr(args, 'web_health_dry_run', False))
    if dry:
        try:
            state = json.loads(json.dumps(state))
        except (TypeError, ValueError):
            state = dict(state)

    if getattr(args, 'web_health_close', None):
        ok = web_health_admin_close(
            state, args.web_health_close, getattr(args, 'web_health_close_reason', '') or 'cierre administrativo',
        )
        if not ok:
            print('Incidencia no encontrada')
            return 2
        persist_state(state, include_s3=False)
        print('Cierre administrativo registrado; no se afirma recuperación técnica')
        return 0
    if getattr(args, 'web_health_rules', False):
        for rule in web_health_all_rules(cfg):
            print('{id} | {severity} | {category} | {title}'.format(**{
                'id': rule.get('id'), 'severity': rule.get('severity'),
                'category': rule.get('category'), 'title': rule.get('title'),
            }))
        return 0
    if getattr(args, 'web_health_discover', False):
        domains = discover_plesk_web_domains(cfg)
        for d in domains:
            print('{}\tmonitor={}\twp={}\t{}'.format(
                d.get('name'), d.get('monitor'), d.get('wordpress'), d.get('skip_reason') or ''))
        print('Total: {}'.format(len(domains)))
        return 0
    if getattr(args, 'web_health_status', False):
        wh = state.get('web_health') or {}
        print('Web Health | enabled={} | dominios={} | incidencias={} | baseline={}'.format(
            web_health_enabled(cfg),
            len(wh.get('domains') or []),
            len(wh.get('incidents') or {}),
            bool(wh.get('baseline_done')),
        ))
        return 0
    if getattr(args, 'web_health_incidents', False):
        for rec in ((state.get('web_health') or {}).get('incidents') or {}).values():
            print('{id}\t{severity}\t{domain}\t{title}'.format(
                id=rec.get('id'), severity=rec.get('severity'),
                domain=rec.get('domain'), title=rec.get('title')))
        return 0
    if getattr(args, 'web_health_history', False):
        for rec in ((state.get('web_health') or {}).get('history') or [])[-50:]:
            print('{id}\t{domain}\t{title}'.format(
                id=rec.get('id'), domain=rec.get('domain'), title=rec.get('title')))
        return 0
    domain = getattr(args, 'web_health_domain', None)
    if domain:
        if not web_health_valid_domain(domain):
            print('Dominio inválido')
            return 2
        wh = state.get('web_health') or {}
        info = next((d for d in (wh.get('domains') or []) if d.get('name') == domain.lower()), None)
        print(json.dumps({'domain': info, 'http': (wh.get('http_domain') or {}).get(domain.lower()),
                          'incidents': [v for v in (wh.get('incidents') or {}).values() if v.get('domain') == domain.lower()]},
                         ensure_ascii=False, indent=2))
        return 0
    if getattr(args, 'web_health_wordpress', False):
        domains = discover_plesk_web_domains(cfg)
        for d in domains:
            if d.get('wordpress') or (d.get('www_root') and os.path.isfile(os.path.join(d.get('www_root'), 'wp-config.php'))):
                print(json.dumps(web_health_wordpress_audit(d), ensure_ascii=False))
        return 0
    if getattr(args, 'web_health_test', False):
        ok, checks = web_health_selftest()
        for name, passed in checks:
            print('{} {}'.format('OK' if passed else 'FAIL', name))
        print('rules', len(web_health_all_rules(cfg)))
        print('plesk', bool(shutil.which('plesk')))
        print('enabled', web_health_enabled(cfg))
        print('ai', bool(cfg.get('web_health_ai_enabled')))
        print('selftest', 'OK' if ok else 'FAIL')
        return 0 if ok else 1
    if getattr(args, 'web_health_report', False):
        print('\n'.join(web_health_report_lines(state)) or 'Sin datos de salud web')
        return 0
    force = {'discover': True, 'logs': True, 'http': True}
    run_web_health(cfg, state, problem, details, dry_run=dry, force=force)
    print(details.get('web_health', 'sin datos'))
    for key, item in problems.items():
        print('INC {} {}'.format(key, item.get('message')))
    if dry:
        print('DRY-RUN: consultas reales de solo lectura; sin Telegram ni persistencia')
        return 0
    apply_alert_transitions(
        cfg, state, problems, time.time(), in_maintenance(cfg), include_s3=False, scope='web',
    )
    persist_state(state, include_s3=False, scope='web')
    return 0


def web_health_selftest():
    """Autotest offline. No abre red ni Telegram."""
    checks = []
    clean = sanitize_web_text(
        'https://example.test/wp-login.php?itsec-hb-token=demo_secret '
        'Authorization: Bearer abcsecret Cookie: a=1; b=bar',
        500,
    )
    checks.append(('secrets', all(x not in clean for x in ('demo_secret', 'abcsecret', 'b=bar'))))
    rules = web_health_all_rules({})
    hits = web_health_classify_event(
        '192.0.2.1 - - [19/Dec/2026:09:00:00 +0100] "GET /tls-guide?e=AH01075 HTTP/1.1" 200 16',
        rules, 'access_log',
    )
    checks.append(('access_log', hits == []))
    ix = web_health_incident_id('php_fatal', 'a' * 62 + '.example.com', '')
    iy = web_health_incident_id('php_fatal', 'a' * 62 + '.example.org', '')
    checks.append(('incident_id', ix != iy and ix.startswith('web_')))
    checks.append(('defaults_off', web_health_defaults().get('web_health_enabled') is False))
    checks.append(('json_secret', 'synthetic_secret' not in sanitize_web_text('{"password":"synthetic_secret"}')))
    checks.append(('loopback', _wh_ip_blocked('127.0.0.1', set()) is True))
    checks.append(('apache_ts', _wh_parse_log_ts(
        '[Sat Dec 19 08:08:22.008539 2026] [proxy_fcgi:error] AH01075: Error dispatching request', 123
    ) != 123))
    ok = all(v for _, v in checks)
    return ok, checks

def checks(cfg, state, include_s3=False):
    problems = {}
    info = []
    now = time.time()
    def problem(key, message, threshold=2):
        problems[key] = {'message': message, 'threshold': threshold}

    details = {}
    # Host: memory and filesystem
    try:
        mem = {}
        for line in Path('/proc/meminfo').read_text().splitlines():
            k, _, v = line.partition(':')
            mem[k] = int(v.strip().split()[0])
        total, avail = mem['MemTotal'], mem['MemAvailable']
        pct = 100.0 * (total - avail) / total
        info.append('RAM {:.0f}%'.format(pct))
        details['ram'] = '{:.1f}%'.format(pct)
        if pct >= cfg.get('memory_threshold', 90):
            problem('host_ram', 'RAM utilizada {:.1f}%'.format(pct), 3)
    except (OSError, ValueError, KeyError, ZeroDivisionError):
        info.append('RAM sin datos')
    # Filesystems: local mounts + inodes (skip virtual/ephemeral)
    disk_threshold = float(cfg.get('disk_threshold', 90))
    inode_threshold = float(cfg.get('inode_threshold', 90))
    skip_fs = {
        'tmpfs', 'devtmpfs', 'overlay', 'squashfs', 'proc', 'sysfs', 'cgroup', 'cgroup2',
        'devpts', 'securityfs', 'pstore', 'bpf', 'tracefs', 'debugfs', 'mqueue', 'hugetlbfs',
        'fusectl', 'configfs', 'rpc_pipefs', 'binfmt_misc', 'autofs', 'fuse.portal',
    }
    disk_rows = []
    seen_mounts = set()
    try:
        for line in Path('/proc/mounts').read_text().splitlines():
            parts = line.split()
            if len(parts) < 3:
                continue
            _dev, mount, fstype = parts[0], parts[1], parts[2]
            if fstype in skip_fs or mount in seen_mounts:
                continue
            if not mount.startswith('/'):
                continue
            if mount.startswith(('/run', '/sys', '/proc', '/dev')):
                continue
            if '/docker/' in mount or '/containerd/' in mount or '/kubelet/' in mount:
                continue
            seen_mounts.add(mount)
            try:
                usage = shutil.disk_usage(mount)
                pct = 100.0 * usage.used / usage.total if usage.total else 0.0
                st = os.statvfs(mount)
                ipct = 100.0 * (st.f_files - st.f_ffree) / st.f_files if st.f_files else 0.0
                label = mount if mount != '/' else '/'
                disk_rows.append((label, pct, ipct))
                key = 'disk_' + label.replace('/', '_').strip('_') or 'root'
                if mount == '/':
                    key = 'disk_root'
                    details['disk'] = '{:.1f}%'.format(pct)
                    info.append('Disco / {:.0f}%'.format(pct))
                if pct >= disk_threshold:
                    problem(key, 'Disco {} {:.1f}%'.format(label, pct), 2)
                if ipct >= inode_threshold:
                    problem('inode_' + key, 'Inodos {} {:.1f}%'.format(label, ipct), 2)
            except (OSError, ZeroDivisionError):
                continue
        if disk_rows:
            details['disks'] = ', '.join('{} {:.0f}%'.format(m, p) for m, p, _i in disk_rows[:6])
    except OSError:
        disk = shutil.disk_usage('/')
        pct = 100.0 * disk.used / disk.total
        info.append('Disco / {:.0f}%'.format(pct))
        details['disk'] = '{:.1f}%'.format(pct)
        if pct >= disk_threshold:
            problem('disk_root', 'Disco raíz {:.1f}%'.format(pct), 2)

    # Services: explicit list + enriched systemd failed units
    for service in cfg.get('services', []):
        rc, output = command(['systemctl', 'is-active', service], 5)
        if rc != 0 or output.strip() != 'active':
            problem('service_' + service, 'Servicio inactivo: ' + service)
    if not include_s3:
        try:
            run_systemd_failed_checks(cfg, problem, details)
        except (OSError, ValueError, TypeError, KeyError) as exc:
            note_source_error(state, details, 'systemd_failed', exc)
            details.setdefault('systemd_failed', 'No disponible')

    # Docker: discovery and memory, no fixed container names
    if shutil.which('docker'):
        rc, output = command(['docker', 'ps', '-a', '--format', '{{.Names}}|{{.State}}'], 15)
        if rc == 0:
            containers = []
            for line in output.splitlines():
                if '|' not in line:
                    continue
                name, status = line.split('|', 1)
                containers.append(name)
                st = status.strip().lower()
                if st == 'running':
                    continue
                if should_ignore_docker_name(name, cfg):
                    continue
                # One-shot / manual containers: RestartPolicy "no" is expected when exited
                policy = docker_restart_policy(name)
                if policy in ('no', '') and st in ('exited', 'created'):
                    continue
                grace = float(cfg.get('web_health_update_grace_seconds') or 900)
                if web_health_enabled(cfg) and web_health_container_in_grace(name, time.time(), grace):
                    details['docker_update_grace'] = name
                    continue
                problem('docker_state_' + name, 'Docker detenido: {} ({})'.format(name, status))
            info.append('Docker {} contenedores'.format(len(containers)))
            details['docker'] = '{} detectados'.format(len(containers))
            if containers:
                rc, output = command(['docker', 'ps', '--format', '{{.Names}}|{{.Status}}'], 15)
                if rc == 0:
                    healthy = sum(' (healthy)' in x for x in output.splitlines())
                    unhealthy = sum(' (unhealthy)' in x for x in output.splitlines())
                    details['docker_health'] = '{} correctos / {} unhealthy'.format(healthy, unhealthy)
                    for line in output.splitlines():
                        if ' (unhealthy)' in line:
                            name = line.split('|', 1)[0]
                            problem('docker_health_' + name, 'Docker unhealthy: ' + name)
                rc, output = command(['docker', 'stats', '--no-stream', '--format', '{{.Name}}|{{.MemPerc}}'], 25)
                if rc == 0:
                    checked = 0
                    elevated = 0
                    for line in output.splitlines():
                        if '|' not in line:
                            continue
                        name, raw = line.split('|', 1)
                        try:
                            pct = float(raw.strip().rstrip('%'))
                        except ValueError:
                            continue
                        checked += 1
                        if pct >= cfg.get('docker_memory_threshold', 85):
                            elevated += 1
                            problem('docker_memory_' + name, 'Docker memoria {} {:.1f}%'.format(name, pct), 3)
                    details['docker_memory'] = '{} revisados / {} elevados'.format(checked, elevated)
        else:
            problem('docker_unavailable', 'No se puede consultar Docker')

    # Outbound connectivity (optional)
    if cfg.get('connectivity_check_enabled', True) and not include_s3:
        url = str(cfg.get('connectivity_url') or 'https://1.1.1.1').strip()
        ok = False
        try:
            req = urllib.request.Request(url, headers={'User-Agent': 'obenus-nova'})
            with urllib.request.urlopen(req, timeout=5) as resp:
                resp.read(64)
                ok = True
        except Exception:
            try:
                socket.create_connection(('1.1.1.1', 443), timeout=4).close()
                ok = True
            except OSError:
                ok = False
        details['connectivity'] = 'OK' if ok else 'FALLA'
        if not ok:
            problem('host_connectivity', 'Sin salida a Internet (check {})'.format(url), 2)

    # SSL cache refreshed only every 6 hours; problems persist across minute runs
    cache = state.setdefault('ssl_cache', {})
    if state.get('ssl_cache_version') != VERSION:
        cache.clear()
        state['ssl_cache_version'] = VERSION
    if now - cache.get('time', 0) >= cfg.get('ssl_interval_seconds', 21600):
        domains = ssl_domains(cfg)
        if domains:
            with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:
                results = list(pool.map(lambda d: check_ssl(*d), domains))
            cache.update({'time': now, 'results': results})
        else:
            cache.update({'time': now, 'results': []})
    ssl_results = cache.get('results', [])
    for result in ssl_results:
        key = 'ssl_' + result['name']
        if result['error']:
            problem(key, 'SSL inválido {}: {}'.format(result['name'], result['error']))
        elif result['days'] < cfg.get('ssl_days_threshold', 15):
            problem(key, 'SSL caduca en {} días: {}'.format(result['days'], result['name']))
    info.append('SSL {} certificados'.format(len(ssl_results)))
    ssl_errors = sum(bool(x.get('error')) or (x.get('days') is not None and x['days'] < cfg.get('ssl_days_threshold', 15)) for x in ssl_results)
    details['ssl'] = '{} correctos / {} alertas ({} comprobados)'.format(len(ssl_results) - ssl_errors, ssl_errors, len(ssl_results))

    # Plesk backup: verify recent local metadata and PMM exit codes
    if Path('/var/lib/psa/dumps').is_dir():
        local = list(Path('/var/lib/psa/dumps').glob('backup_info_*.xml'))
        if not local:
            problem('plesk_backup_missing', 'Plesk: no hay metadatos de backup')
        else:
            latest = max(local, key=lambda p: p.stat().st_mtime)
            age = (now - latest.stat().st_mtime) / 3600
            info.append('Backup local {:.1f} h'.format(age))
            details['backup'] = 'Última copia hace {:.1f} horas'.format(age)
            if age > cfg.get('backup_max_age_hours', 36):
                problem('plesk_backup_age', 'Backup Plesk antiguo: {:.1f} horas'.format(age))
        logs = list(Path('/var/log/plesk/PMM').glob('backup-*/backup.log'))
        if logs:
            latest_log = max(logs, key=lambda p: p.stat().st_mtime)
            data = latest_log.read_text(errors='replace')
            exits = [int(x) for x in re.findall(r'pmm-ras finished\. Exit code:\s*(\d+)', data)]
            errors = re.findall(r'^\[[^]]+\]\s+(?:ERROR|CRITICAL|FATAL):', data, re.MULTILINE)
            if not exits or any(x != 0 for x in exits) or errors:
                problem('plesk_backup_result', 'Errores en último backup Plesk')
                details['pmm'] = 'Errores detectados'
            else:
                details['pmm'] = 'Correcto'

    # S3: only when explicitly enabled and scheduled in 6-hour job
    if include_s3 and cfg.get('s3_enabled', False):
        repo = cfg.get('s3_repository', 'ext://s3-backup/server/')
        pmm = next((p for p in ['/usr/local/psa/admin/bin/pmm-ras', '/opt/psa/admin/bin/pmm-ras'] if Path(p).is_file()), None)
        if not pmm:
            problem('s3_tool', 'S3: no se encuentra pmm-ras', 1)
        else:
            rc, _ = command([pmm, '--check-repository', '--dump-storage=' + repo], 90)
            if rc != 0:
                problem('s3_repository', 'S3: repositorio inaccesible (código {})'.format(rc), 1)
            rc, output = command([pmm, '--get-ftp-dump-list', '--dump-storage=' + repo, '--type=server', '--not-use-cache'], 120)
            if rc != 0:
                problem('s3_listing', 'S3: listado fallido (código {})'.format(rc), 1)
            else:
                remote = set(re.findall(r'backup_info_\d+(?:_\d+)?\.xml', output))
                local = list(Path('/var/lib/psa/dumps').glob('backup_info_*.xml'))
                if local:
                    latest = max(local, key=lambda p: p.stat().st_mtime)
                    grace = cfg.get('s3_upload_grace_seconds', 7200)
                    if time.time() - latest.stat().st_mtime > grace and latest.name not in remote:
                        problem('s3_latest', 'S3: última copia local no encontrada', 1)
                if not remote:
                    problem('s3_empty', 'S3: no se identifican copias', 1)
                info.append('S3 {} copias'.format(len(remote)))
    if not include_s3:
        run_http_checks(cfg, problem, details)
        run_file_backups(cfg, problem, details, state=state)
        run_checks_d(cfg, problem, details)
        advanced_host_checks(cfg, state, problem)
        try:
            run_tmp_dirs_checks(cfg, state, problem, details)
        except (OSError, ValueError, TypeError, KeyError) as exc:
            note_source_error(state, details, 'tmp_dirs', exc)
            details.setdefault('tmp_dirs', 'No disponible')
        try:
            run_private_tmp_checks(cfg, state, problem, details)
        except (OSError, ValueError, TypeError, KeyError) as exc:
            note_source_error(state, details, 'private_tmp', exc)
            details.setdefault('private_tmp', 'No disponible')
        try:
            run_temp_error_log_checks(cfg, state, problem, details)
        except (OSError, ValueError, TypeError, KeyError) as exc:
            note_source_error(state, details, 'temp_log_errors', exc)
            details.setdefault('temp_log_errors', 'No disponible')
        try:
            run_web_health(cfg, state, problem, details)
        except Exception as exc:
            note_source_error(state, details, 'web_health', exc)
            details.setdefault('web_health', 'No disponible')
            # Un fallo del módulo no equivale a recuperación.
            for iid, rec in ((state.get('web_health') or {}).get('incidents') or {}).items():
                problem(iid, '{} | {} | módulo no disponible'.format(
                    rec.get('title') or iid, rec.get('domain') or ''), 1)
        state['report_details'] = details
    return problems, info


def _record_flap(state, key, direction, now):
    flap = state.setdefault('flap', {})
    entry = flap.setdefault(key, {'events': [], 'digest_at': 0})
    events = [e for e in entry.get('events', []) if isinstance(e, list) and len(e) == 2 and now - e[0] <= 3600]
    events.append([now, direction])
    entry['events'] = events[-30:]
    flap[key] = entry
    return entry


def _flapping(entry, now, limit):
    events = entry.get('events') or []
    recent = [e for e in events if now - e[0] <= 3600]
    return len(recent) >= limit


def _notify(cfg, state, key, message, recovered, now, maintenance):
    """Send Telegram unless muted, acked, in maintenance, or flapping (digest)."""
    if is_muted(state, key, now):
        report_line('MUTE {} {}'.format(key, 'rec' if recovered else 'alert'))
        return False
    acks = state.get('acks') or {}
    if key in acks and not recovered:
        report_line('ACK skip ' + key)
        return False
    if maintenance and not recovered:
        report_line('MAINT skip ' + key)
        return False
    flap_limit = int(cfg.get('flap_threshold', 6))
    entry = _record_flap(state, key, 'down' if recovered else 'up', now)
    if _flapping(entry, now, flap_limit):
        if now - float(entry.get('digest_at') or 0) >= 3600:
            try:
                n = len([e for e in entry.get('events', []) if now - e[0] <= 3600])
                msg = event_message(
                    key,
                    'Flapping {}×/1h: {}'.format(n, message),
                    recovered=False,
                )
                telegram(cfg, msg, html_mode=True)
                entry['digest_at'] = now
                report_line('FLAP DIGEST ' + key)
                return True
            except Exception as exc:
                report_line('ERROR TELEGRAM flap {}: {}'.format(key, type(exc).__name__))
                return False
        report_line('FLAP suppress ' + key)
        return False
    try:
        if str(key).startswith('web_'):
            store = ((state.get('web_health') or {}).get('incidents') or {})
            hist = ((state.get('web_health') or {}).get('history') or [])
            inc = store.get(key)
            if recovered and not inc:
                inc = next((h for h in reversed(hist) if h.get('id') == key), None)
            if not inc:
                inc = {'id': key, 'title': message, 'what': message, 'domain': '', 'severity': 'high'}
            telegram(cfg, web_health_format_alert(inc, recovered=recovered), html_mode=True)
        else:
            telegram(cfg, event_message(key, message, recovered=recovered), html_mode=True)
        return True
    except Exception as exc:
        report_line('ERROR TELEGRAM {}: {}'.format(key, type(exc).__name__))
        return False


def apply_alert_transitions(cfg, state, problems, now, maintenance, include_s3=False, scope=None):
    """Advance per-key alert counters, deferred delivery, and recoveries for one cycle scope.

    Migration 1.1.2→1.1.3 — `notified=True` while muted/maint:
      1.1.2 marked muted alerts as notified=True (treated as already delivered). Those
      entries keep notified=True after upgrade; recovery still requires a real clear.
      New silences set deferred=True with notified=False. When mute/maint ends and the
      fault persists, the `not notified` → `_notify` path delivers (no separate elif).
      Alerts that never reached Telegram clear silently (no RECUPERADO).
    """
    previous = state.setdefault('alerts', {})
    keys = set(problems)
    php_recoverable = state.get('php_fpm_recoverable') or set()
    if not isinstance(php_recoverable, set):
        php_recoverable = set(php_recoverable or [])
    wh_state = state.get('web_health') if isinstance(state.get('web_health'), dict) else {}
    web_frozen = bool(wh_state.get('suspended')) or cfg.get('web_health_enabled') is False
    for key, item in list(previous.items()):
        if scope == 'web' and not str(key).startswith('web_'):
            continue
        if scope == 'host' and (str(key).startswith('web_') or str(key).startswith('s3_')):
            continue
        if key.startswith('s3_') != bool(include_s3):
            continue
        if key not in keys:
            # Web Health: no recuperar por ausencia de problem() ni por ciclos sin sonda.
            if key.startswith('web_'):
                if web_frozen:
                    previous[key] = item
                    continue
                wh_alerts = state.get('web_health') or {}
                silent = wh_alerts.get('silent_clears') or []
                if key in silent:
                    previous.pop(key, None)
                    wh_alerts['silent_clears'] = [x for x in silent if x != key]
                    report_line('CLEAR administrativo ' + key)
                    continue
                removed = wh_alerts.get('domain_closes') or []
                if key in removed:
                    if item.get('notified'):
                        if _notify(cfg, state, key, item.get('message') or key, True, now, maintenance):
                            report_line('CIERRE dominio eliminado ' + key)
                        else:
                            previous[key] = item
                            continue
                    else:
                        report_line('CLEAR dominio eliminado ' + key)
                    previous.pop(key, None)
                    wh_alerts['domain_closes'] = [x for x in removed if x != key]
                    continue
                verified = wh_alerts.get('verified_recoveries') or []
                if key not in verified:
                    previous[key] = item
                    continue
            # PHP-FPM: require a valid clear FastCGI sample before recovery ticks.
            if key.startswith('php_fpm_') and key not in php_recoverable:
                item['normal'] = 0
                previous[key] = item
                continue
            item['normal'] = item.get('normal', 0) + 1
            if key == 'host_swap_pressure':
                required = 5
            elif key.startswith('process_') or key.startswith('php_fpm_'):
                required = 3
            elif key in ('host_cpu_high', 'host_cpu_critical') or key.startswith('service_cpu_'):
                required = 3
            else:
                required = 2
            if item['normal'] < required:
                previous[key] = item
                continue
            if item.get('notified'):
                # Only recoveries for alerts that were actually delivered to Telegram.
                if _notify(cfg, state, key, item['message'], True, now, maintenance):
                    report_line('RECUPERACION ' + key)
                    if key == 'host_swap_pressure':
                        state['swap_cooldown_until'] = time.time() + 900
                else:
                    previous[key] = item
                    continue
            elif item.get('deferred'):
                # Resolved while muted/maint and never delivered → silent clear.
                report_line('CLEAR diferida (sin notificación) ' + key)
            previous.pop(key, None)
            if key.startswith('web_'):
                verified_now = list(((state.get('web_health') or {}).get('verified_recoveries') or []))
                if key in verified_now:
                    verified_now = [x for x in verified_now if x != key]
                    state.setdefault('web_health', {})['verified_recoveries'] = verified_now
    wh_silent = state.get('web_health')
    if isinstance(wh_silent, dict) and wh_silent.get('silent_clears'):
        wh_silent['silent_clears'] = [x for x in (wh_silent.get('silent_clears') or []) if x in previous]
    for key, data in problems.items():
        if scope == 'web' and not str(key).startswith('web_'):
            continue
        if scope == 'host' and (str(key).startswith('web_') or str(key).startswith('s3_')):
            continue
        if str(key).startswith('web_') and web_frozen:
            continue
        old = previous.get(key, {})
        item = {
            'message': data['message'],
            'count': old.get('count', 0) + 1,
            'notified': old.get('notified', False),
            'deferred': old.get('deferred', False),
            'normal': 0,
            'since': old.get('since') or datetime.datetime.now().isoformat(),
            'last_remind': old.get('last_remind') or 0,
        }
        if key == 'host_swap_pressure' and 'crítica' in data['message'].lower() and 'crítica' not in old.get('message', '').lower():
            item['notified'] = False
            item['deferred'] = False
            item['count'] = data['threshold']
        # Mute/maint end with persistent fault: not notified → _notify delivers here.
        if not item['notified'] and item['count'] >= data['threshold']:
            if _notify(cfg, state, key, item['message'], False, now, maintenance):
                item['notified'] = True
                item['deferred'] = False
                if old.get('deferred'):
                    report_line('ALERTA (fin silencio) ' + key)
                else:
                    report_line('ALERTA ' + key)
            elif is_muted(state, key, now) or maintenance:
                # Pending delivery — distinct from Telegram-delivered notified=True.
                item['deferred'] = True
                report_line('ALERTA (diferida mute/maint) ' + key)
        if (
            str(key).startswith('web_')
            and item.get('notified')
            and key in problems
        ):
            remind_raw = cfg.get('web_health_remind_seconds')
            remind = 3600.0 if remind_raw is None else float(remind_raw)
            last = float(item.get('last_remind') or 0)
            if remind > 0 and last and (now - last) >= remind:
                if _notify(cfg, state, key, item['message'], False, now, maintenance):
                    item['last_remind'] = now
                    report_line('RECORDATORIO ' + key)
            elif not last:
                item['last_remind'] = now
        previous[key] = item


def run_monitor(include_s3=False):
    cfg = read_json(CONFIG, {})
    state = read_json(STATE, {})
    prune_mutes(state)
    problems, info = checks(cfg, state, include_s3)
    now = time.time()
    maintenance = in_maintenance(cfg)
    if not include_s3:
        try:
            boot_id = Path('/proc/sys/kernel/random/boot_id').read_text().strip()
            previous_boot = state.get('boot_id')
            if previous_boot and previous_boot != boot_id:
                if not maintenance:
                    telegram(
                        cfg,
                        event_message(
                            'host_reboot',
                            'Reinicio detectado: {}'.format(local_now(cfg).strftime('%d/%m/%Y %H:%M')),
                        ),
                        html_mode=True,
                    )
                    report_line('REINICIO NOTIFICADO')
            state['boot_id'] = boot_id
        except Exception as exc:
            report_line('AVISO reinicio: ' + type(exc).__name__)

    # Process only this job's alert scope; S3 must not affect minute counters.
    problems = {k: v for k, v in problems.items() if k.startswith('s3_') == bool(include_s3)}
    apply_alert_transitions(cfg, state, problems, now, maintenance, include_s3=include_s3)

    now_local = local_now(cfg)
    previous = state.get('alerts') or {}
    today = now_local.date().isoformat()
    if (
        not include_s3
        and now_local.hour >= int(cfg.get('report_hour', 9))
        and state.get('report_day') != today
    ):
        only_problems = bool(cfg.get('report_only_problems', False))
        active = {k: v for k, v in previous.items() if v.get('notified') or v.get('deferred')}
        if only_problems and not active and not problems:
            if cfg.get('report_skip_if_ok', True):
                state['report_day'] = today
                report_line('INFORME DIARIO omitido (OK)')
            else:
                try:
                    telegram(
                        cfg,
                        '{} <b>NOVA | INFORME DIARIO — CORRECTO</b>\n🖥 <b>Servidor:</b> {}\n🗓 <b>Fecha:</b> {}'.format(
                            SEVERITY_ICONS[0], escape_html(HOST), now_local.strftime('%d/%m/%Y %H:%M')
                        ),
                        html_mode=True,
                    )
                    state['report_day'] = today
                    report_line('INFORME DIARIO corto')
                except Exception as exc:
                    report_line('ERROR TELEGRAM informe: ' + type(exc).__name__)
        else:
            msg = detailed_report(cfg, state, problems)
            try:
                telegram(cfg, msg, html_mode=True)
                state['report_day'] = today
                report_line('INFORME DIARIO')
            except Exception as exc:
                report_line('ERROR TELEGRAM informe: ' + type(exc).__name__)
    state['agent_version'] = VERSION
    state['last_run_s3' if include_s3 else 'last_run'] = datetime.datetime.now().isoformat()
    acks = state.get('acks') or {}
    state['alerts_snapshot'] = _rebuild_alerts_snapshot(previous, acks)
    persist_state(state, include_s3=include_s3)
    print('NOVA {} | {} | problemas {}'.format(HOST, 'S3' if include_s3 else 'general', len(problems)))
    return 0


UPDATES_PAYLOAD_SHA256 = '5f3a14abee95d7fc975ef026e67fe776ab765c7d25b6c98a3cd41b0d59331e9d'
UPDATES_PAYLOAD = (
    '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'
    'kWDj7v8CW0kRRQ=='
)

# NOVA provisions the external Obenus manager; it does not run an update loop.
UPDATES_ROOT = Path('/opt/obenus-infra/updates')
UPDATES_CONFIG = Path('/opt/obenus-infra/config/auto-updates.conf')
UPDATES_LINK = Path('/usr/local/sbin/obenus-updates')
UPDATES_CRON = Path('/etc/cron.d/obenus-auto-updates')
UPDATES_SETUP_LOCK = Path('/run/obenus-nova-updates-setup.lock')
INFRA_MONITORING = Path('/opt/obenus-infra/monitoring')
BACKUP_RUN = Path('/opt/obenus-infra/scripts/backup/backup-run.sh')
BACKUP_PRE_DIR = Path('/opt/obenus-infra/backups/pre-update')
UPDATES_APPS = (
    ('fleet', Path('/opt/fleetdm/compose.yaml'), {'fleet': 'fleetdm/fleet'}),
    ('rustdesk', Path('/opt/rustdesk/compose.yaml'),
     {'hbbs': 'rustdesk/rustdesk-server', 'hbbr': 'rustdesk/rustdesk-server'}),
    ('n8n', Path('/opt/n8n/compose.yaml'), {'n8n': 'docker.n8n.io/n8nio/n8n'}),
)


def read_config_strict():
    """Never turn an unreadable existing config into an empty/default config."""
    if not os.path.lexists(str(CONFIG)):
        return {}
    try:
        cfg = json.loads(CONFIG.read_text())
    except (OSError, ValueError) as exc:
        raise ValueError('nova.json ilegible o JSON inválido; no se modifica nada ({})'.format(
            type(exc).__name__))
    if not isinstance(cfg, dict):
        raise ValueError('nova.json debe contener un objeto JSON; no se modifica nada')
    return cfg


def updates_footprints():
    """Any existing installation, including a partial one, is verify-only."""
    paths = [UPDATES_ROOT, UPDATES_CONFIG, UPDATES_LINK, UPDATES_CRON,
             INFRA_MONITORING / 'run-auto-updates.sh',
             INFRA_MONITORING / 'check-updates.sh']
    return [p for p in paths if os.path.lexists(str(p))]


def verify_updates():
    """Read-only local inventory; no sourcing config, notifications or GitHub calls."""
    found = updates_footprints()
    print('Gestor updates: {} — solo verificación'.format(
        'existente (completo o parcial)' if found else 'no instalado'))
    paths = [UPDATES_ROOT / 'update-manager.sh', UPDATES_ROOT / 'lib/common.sh',
             UPDATES_ROOT / 'lib/versions.sh', UPDATES_ROOT / 'lib/auto-update.sh',
             UPDATES_ROOT / 'lib/update-fleet.sh', UPDATES_ROOT / 'lib/update-rustdesk.sh',
             UPDATES_ROOT / 'lib/update-n8n.sh', UPDATES_ROOT / 'lib/restore.sh',
             UPDATES_ROOT / 'lib/transaction.py', UPDATES_ROOT.parent / 'config/update-rollback.json',
             UPDATES_LINK, UPDATES_CONFIG, UPDATES_CRON,
             INFRA_MONITORING / 'run-auto-updates.sh',
             INFRA_MONITORING / 'check-updates.sh', BACKUP_RUN,
             Path('/etc/cron.d/obenus-infra-checks'), Path('/etc/cron.d/obenus-backups')]
    for path in paths:
        exists = os.path.lexists(str(path))
        suffix = ''
        if path == UPDATES_LINK and path.is_symlink():
            suffix = ' -> ' + os.readlink(str(path))
        print('{} {}{}'.format('PRESENTE' if exists else 'AUSENTE', path, suffix))
    if UPDATES_CONFIG.is_file():
        try:
            text = UPDATES_CONFIG.read_text()
            # Only show known non-secret settings, never source arbitrary shell.
            for key in ('ENABLED', 'DELAY_DAYS', 'APPS', 'DRY_RUN', 'NOTIFY_PENDING'):
                matches = re.findall(r'^\s*' + key + r'\s*=\s*([^\n#]*)', text, re.MULTILINE)
                print('{}={}'.format(key, matches[-1].strip() if matches else '(no definido)'))
        except OSError:
            print('AVISO: auto-updates.conf no legible')
    try:
        cfg = read_config_strict()
        if CONFIG.exists():
            print('nova.json: modo {:o} | S3 Plesk {} | mantenimiento {}'.format(
                stat.S_IMODE(CONFIG.stat().st_mode), bool(cfg.get('s3_enabled', False)),
                'configurado' if cfg.get('maintenance') else 'sin configurar'))
    except ValueError as exc:
        print('ERROR: ' + str(exc))
    if found and not (UPDATES_ROOT / 'lib/transaction.py').is_file():
        print('AVISO: no está el motor de rollback 1.3.0; actualizar NOVA no sustituye el gestor existente.')
    if found:
        print('No se repara ni sobrescribe el despliegue, incluso si faltan piezas.')
    return 0


def _updates_bundle():
    raw = zlib.decompress(base64.b64decode(UPDATES_PAYLOAD.encode('ascii')))
    if hashlib.sha256(raw).hexdigest() != UPDATES_PAYLOAD_SHA256:
        raise ValueError('Paquete integrado updates: SHA256 incorrecto')
    files = json.loads(raw.decode('utf-8'))
    allowed = {
        'update-manager.sh', 'lib/common.sh', 'lib/versions.sh', 'lib/auto-update.sh',
        'lib/update-fleet.sh', 'lib/update-rustdesk.sh', 'lib/update-n8n.sh', 'lib/restore.sh', 'lib/transaction.py',
    }
    if set(files) != allowed:
        raise ValueError('Contenido inesperado en paquete updates')
    return files


def updates_preflight():
    """Local read-only checks. Return apps, blockers; do not print compose/secrets."""
    errors = []
    apps = []
    try:
        cfg = read_config_strict()
    except ValueError as exc:
        return apps, [str(exc)]
    if not CONFIG.is_file() or not cfg.get('bot_token') or not cfg.get('chat_id'):
        errors.append('Falta nova.json local con bot_token/chat_id; NOVA no lo genera aquí')
    elif stat.S_IMODE(CONFIG.stat().st_mode) != 0o600:
        errors.append('nova.json debe tener modo 600; no se cambian sus permisos aquí')
    for path in (CONFIG, BACKUP_RUN):
        ok, reason = validate_path_to_root(path)
        if not ok:
            errors.append('Ruta local no segura: {} ({})'.format(path, reason))
    if not BACKUP_RUN.is_file() or not os.access(str(BACKUP_RUN), os.X_OK):
        errors.append('Falta backup-run.sh local ejecutable; no se desactiva el backup')
    for binary in ('bash', 'docker', 'curl', 'flock', 'python3', 'sha256sum', 'ss', 'age', 'age-keygen', 'tar', 'rclone'):
        if not shutil.which(binary):
            errors.append('Dependencia local ausente: ' + binary)
    if shutil.which('docker'):
        rc, _ = command(['docker', 'compose', 'version'], 15)
        if rc:
            errors.append('docker compose no disponible')
    # CRON_TZ must be supported; never change the host's timezone or cron service.
    cron_ok = False
    if shutil.which('crond'):
        rc, cron_version = command(['crond', '-V'], 5)
        cron_ok = rc == 0 and 'cronie' in cron_version.lower()
    if not cron_ok:
        errors.append('Se requiere cron con CRON_TZ (cronie/crond); verificar/adaptar antes')
    if not Path('/usr/share/zoneinfo/Europe/Madrid').is_file():
        errors.append('Faltan datos de zona Europe/Madrid')
    for app, compose, expected in UPDATES_APPS:
        if not os.path.lexists(str(compose)):
            continue
        ok, reason = validate_path_to_root(compose)
        if not ok:
            errors.append('{}: compose inseguro ({})'.format(app, reason))
            continue
        rc, output = command(['docker', 'compose', '-f', str(compose),
                              'config', '--format', 'json'], 30)
        if rc:
            errors.append('{}: no se puede validar compose (salida omitida por privacidad)'.format(app))
            continue
        try:
            services = json.loads(output)['services']
            for service, image_repo in expected.items():
                definition = services[service]
                image = definition.get('image', '')
                tag = image[len(image_repo) + 1:] if image.startswith(image_repo + ':') else ''
                if not re.match(r'^v?\d+\.\d+\.\d+$', tag):
                    raise ValueError('imagen/tag no soportado')
                # Bundled updater needs literal image tags, never rewrites variable templates.
                if image not in compose.read_text():
                    raise ValueError('tag interpolado; requiere adaptación explícita')
            if app == 'n8n' and services['n8n'].get('image', '').split(':')[-1].startswith('v'):
                raise ValueError('tag n8n no soportado')
            # Health endpoints required by the supplied manager layout.
            if app in ('fleet', 'n8n'):
                service = 'fleet' if app == 'fleet' else 'n8n'
                port = 18080 if app == 'fleet' else 18083
                ports = services[service].get('ports') or []
                if not any(isinstance(p, dict) and str(p.get('published')) == str(port)
                           and p.get('host_ip', '0.0.0.0') in ('127.0.0.1', '0.0.0.0', '')
                           for p in ports):
                    raise ValueError('endpoint de health local no coincide con plantilla')
        except (ValueError, KeyError, TypeError, OSError):
            errors.append('{}: layout/image/health no coincide con el gestor; adaptar sin regenerar compose'.format(app))
            continue
        apps.append(app)
    if not apps:
        errors.append('No hay aplicaciones compatibles detectadas; no se instala ni activa cron')
    if apps and not errors:
        engine = _updates_bundle()['lib/transaction.py']
        for app in apps:
            rc, _ = command([sys.executable, '-c', engine, '--preflight-setup', app], 180)
            if rc:
                errors.append('{}: recuperación no preparada; ejecutar --check-update-safety {}'.format(app, app))
    return apps, errors


def _backup_inventory():
    result = {}
    for path in BACKUP_PRE_DIR.glob('*.tar.age'):
        try:
            result[str(path)] = _file_identity(path.stat())
        except OSError:
            pass
    return result


def verify_new_backup(before):
    """Require a newly created/changed age archive and its exact SHA256, never old backup."""
    candidates = []
    for path in BACKUP_PRE_DIR.glob('*.tar.age'):
        try:
            if not path.is_symlink() and before.get(str(path)) != _file_identity(path.stat()):
                candidates.append(path)
        except OSError:
            pass
    if not candidates:
        raise ValueError('backup-run.sh no produjo un backup .tar.age nuevo')
    latest = max(candidates, key=lambda p: p.stat().st_mtime)
    ok, reason = validate_path_to_root(latest)
    if not ok:
        raise ValueError('Backup con ruta/permisos inseguros: ' + str(reason))
    with latest.open('rb') as fh:
        prefix = fh.read(64)
    if not (prefix.startswith(b'age-encryption.org/v1\n') or
            prefix.startswith(b'-----BEGIN AGE ENCRYPTED FILE-----')):
        raise ValueError('El backup nuevo no tiene cabecera age válida')
    manifest = Path(str(latest) + '.sha256')
    ok, reason = validate_path_to_root(manifest)
    if not ok:
        raise ValueError('Manifiesto SHA256 ausente/inseguro: ' + str(reason))
    expected = _parse_sha256_manifest(manifest)
    if not expected or _verify_file_sha256(latest, expected, {}) != 'ok':
        raise ValueError('SHA256 del backup nuevo no válido')
    return latest


def _create_updates_file(path, content, mode, created):
    # Root-controlled parent chain; exclusive create never replaces a file/symlink.
    ok, reason = validate_path_to_root(path.parent)
    if not ok:
        raise ValueError('Destino inseguro: {} ({})'.format(path.parent, reason))
    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, 'O_NOFOLLOW', 0)
    fd = os.open(str(path), flags, mode)
    created.append(path)
    with os.fdopen(fd, 'w', encoding='utf-8', newline='\n') as fh:
        fh.write(content)
        fh.flush()
        os.fsync(fh.fileno())


def setup_updates(apply=False):
    """Plan by default. Existing/partial deployments are never modified."""
    if updates_footprints():
        return verify_updates()
    apps, errors = updates_preflight()
    print('Plan: gestor externo Obenus; apps {}'.format(' '.join(apps) or '(ninguna)'))
    print('Cron nuevo: 04:30 Europe/Madrid; retardo 3 días; backup + health obligatorios')
    for error in errors:
        print('BLOQUEO: ' + error)
    if errors:
        return 2
    files = _updates_bundle()
    for name in sorted(files):
        print('CREAR: ' + str(UPDATES_ROOT / name))
    for path in (UPDATES_CONFIG, UPDATES_LINK, UPDATES_CRON,
                 INFRA_MONITORING / 'run-auto-updates.sh', INFRA_MONITORING / 'check-updates.sh'):
        print('CREAR: ' + str(path))
    if not apply:
        print('Solo plan: sin escrituras, backup, Telegram ni actualizaciones. Aplicar: --setup-updates --apply')
        return 0
    if os.geteuid() != 0:
        raise ValueError('Preparación del gestor requiere root')
    # Check backup before writing ANY manager/config/cron file. Secrets stay on host.
    print('Probando backup-run.sh pre-update (puede generar backup y avisos del sistema local)')
    before = _backup_inventory()
    rc, _ = command([str(BACKUP_RUN), 'pre-update'], 1800)
    if rc:
        raise ValueError('Backup de prueba falló; no se instala gestor ni cron (salida omitida)')
    backup = verify_new_backup(before)
    print('Backup nuevo verificado: ' + backup.name)
    if updates_footprints():
        print('Apareció un despliegue durante la comprobación; no se modifica')
        return verify_updates()
    # Serialize bootstrap without changing pre-existing deployment files.
    lock_fd = os.open(str(UPDATES_SETUP_LOCK), os.O_CREAT | os.O_RDWR, 0o600)
    created = []
    directories = []
    try:
        fcntl.flock(lock_fd, fcntl.LOCK_EX)
        if updates_footprints():
            return verify_updates()
        wanted_dirs = [UPDATES_ROOT, UPDATES_ROOT / 'lib', UPDATES_ROOT / 'history',
                       UPDATES_ROOT / 'logs', UPDATES_ROOT / 'state',
                       UPDATES_CONFIG.parent, INFRA_MONITORING]
        for path in wanted_dirs:
            missing = []
            cur = path
            while not cur.exists():
                if os.path.lexists(str(cur)):
                    raise ValueError('Destino inválido: ' + str(cur))
                missing.append(cur)
                cur = cur.parent
            ok, reason = validate_path_to_root(cur)
            if not ok:
                raise ValueError('Árbol destino inseguro: ' + str(reason))
            for directory in reversed(missing):
                directory.mkdir(mode=0o750)
                directories.append(directory)
        for name, content in sorted(files.items()):
            _create_updates_file(UPDATES_ROOT / name, content,
                                 0o750 if name == 'update-manager.sh' else 0o640, created)
        conf = ('# Creado por NOVA 1.3.0 SOLO para instalación nueva\n'
                'ENABLED=0\nDELAY_DAYS=3\nAPPS="{}"\nDRY_RUN=1\nNOTIFY_PENDING=1\n').format(' '.join(apps))
        _create_updates_file(UPDATES_CONFIG, conf, 0o640, created)
        for filename, option in (('run-auto-updates.sh', '--auto'), ('check-updates.sh', '--check')):
            wrapper = ('#!/bin/bash\nset -eu\n'
                       'mkdir -p /var/log/obenus-monitor\n'
                       '/usr/local/sbin/obenus-updates {} >> /var/log/obenus-monitor/auto-updates.log 2>&1\n').format(option)
            _create_updates_file(INFRA_MONITORING / filename, wrapper, 0o750, created)
        ok, reason = validate_path_to_root(UPDATES_LINK.parent)
        if not ok:
            raise ValueError('Directorio symlink inseguro: ' + str(reason))
        os.symlink(str(UPDATES_ROOT / 'update-manager.sh'), str(UPDATES_LINK))
        created.append(UPDATES_LINK)
        # Cron is the LAST file: incomplete installs never activate updates.
        cron = ('SHELL=/bin/bash\nPATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin\n'
                'CRON_TZ=Europe/Madrid\n'
                '30 4 * * * root /usr/bin/flock -n /run/obenus-auto-updates.lock '
                '/opt/obenus-infra/monitoring/run-auto-updates.sh\n')
        _create_updates_file(UPDATES_CRON, cron, 0o644, created)
    except BaseException:
        # Remove only this transaction's files, never an unrelated deployment.
        for path in reversed(created):
            try:
                path.unlink()
            except OSError:
                pass
        for path in reversed(directories):
            try:
                path.rmdir()
            except OSError:
                pass
        raise
    finally:
        fcntl.flock(lock_fd, fcntl.LOCK_UN)
        os.close(lock_fd)
    print('Gestor preparado y AUTO-UPDATE DESACTIVADO hasta prueba real de rollback por app.')
    print('En mantenimiento: obenus-updates --rollback-drill APP; después --enable-auto.')
    print('No se han actualizado aplicaciones ni modificado composes/nova.json.')
    return verify_updates()


def install(args):
    if os.geteuid() != 0:
        raise SystemExit('ERROR: instalación requiere root')
    source = Path(__file__).resolve()
    if not source.is_file():
        raise SystemExit('ERROR: instalador no es un archivo local')
    current_cfg = read_config_strict()
    if not CONFIG.exists() and LEGACY_CONFIG.exists():
        legacy = read_json(LEGACY_CONFIG, {})
        current_cfg = {k: legacy[k] for k in ('bot_token', 'chat_id') if k in legacy}
    supplied_token = os.environ.get('NOVA_TELEGRAM_TOKEN')
    supplied_chat = os.environ.get('NOVA_TELEGRAM_CHAT_ID')
    if supplied_token is not None or supplied_chat is not None:
        candidate = dict(current_cfg)
        if supplied_token is not None:
            candidate.setdefault('bot_token', supplied_token.strip())
        if supplied_chat is not None:
            candidate.setdefault('chat_id', supplied_chat.strip())
        try:
            validate_telegram(candidate, send_test=False)
        except ValueError as exc:
            raise SystemExit('ERROR: credenciales Telegram nuevas rechazadas: {}'.format(exc))
    else:
        candidate = current_cfg
    # Installation/update remains possible without credentials, but warns clearly.
    new_data = source.read_bytes()
    new_hash = hashlib.sha256(new_data).hexdigest()
    old_hash = hashlib.sha256(TARGET.read_bytes()).hexdigest() if TARGET.exists() else None
    print('Versión: {} | SHA256: {}'.format(VERSION, new_hash[:16]))
    if old_hash == new_hash:
        print('Agente: SIN CAMBIOS (SHA256 idéntico)')
    else:
        TARGET.parent.mkdir(parents=True, exist_ok=True)
        if TARGET.exists():
            stamp = datetime.datetime.now().strftime('%Y%m%d-%H%M%S')
            backup = TARGET.with_name(TARGET.name + '.bak-' + stamp)
            shutil.copy2(str(TARGET), str(backup))
            print('Copia anterior:', backup)
        fd, tmp = tempfile.mkstemp(prefix='.nova-', dir=str(TARGET.parent))
        try:
            os.fchmod(fd, 0o700)
            with os.fdopen(fd, 'wb') as f:
                f.write(new_data)
            rc, output = command([sys.executable, '-m', 'py_compile', tmp], 15)
            if rc != 0:
                raise RuntimeError('Error de sintaxis: ' + output[:200])
            os.replace(tmp, str(TARGET))
        finally:
            if os.path.exists(tmp):
                os.unlink(tmp)
        print('Agente:', 'ACTUALIZADO' if old_hash else 'INSTALADO')
    cfg = read_config_strict() if CONFIG.exists() else candidate
    if supplied_token is not None:
        cfg.setdefault('bot_token', candidate['bot_token'])
    if supplied_chat is not None:
        cfg.setdefault('chat_id', candidate['chat_id'])
    # Defaults ONLY via setdefault — never overwrite keys already present in nova.json.
    defaults = {
        'services': [],
        'ssl_domains': [],
        'plesk_ssl_autodiscovery': bool(shutil.which('plesk')),
        's3_enabled': False,
        's3_repository': 'ext://s3-backup/server/',
        'report_hour': 9,
        'ssl_interval_seconds': 21600,
        's3_upload_grace_seconds': 7200,
        'process_critical_pct': 65,
        'process_high_pct': 50,
        'process_growth_pct': 15,
        'process_ignore': ['rg'],  # only if key absent; admin lists are preserved
        'load_per_cpu_threshold': 2.0,  # setdefault only; keeps existing 1.5
        # CPU % real (/proc/stat deltas). Durations in seconds; cron minuto → ~5/3 min.
        'cpu_warn_pct': 80,
        'cpu_crit_pct': 95,
        'cpu_warn_seconds': 300,
        'cpu_crit_seconds': 180,
        'service_cpu_warn_pct': 60,
        'service_cpu_crit_pct': 85,
        'service_cpu_warn_seconds': 300,
        'service_cpu_crit_seconds': 180,
        # PHP-FPM (Plesk): None→auto si hay plesk; True/False fuerza. No modifica pools.
        'php_fpm_monitor_enabled': None,
        'php_fpm_active_ratio': 0.9,
        'php_fpm_saturate_seconds': 180,
        'php_fpm_min_active_unknown_max': 20,
        'php_fpm_report_pools': 8,
        'inode_threshold': 90,
        'systemd_failed_enabled': True,
        'systemd_ignore_units': [
            'cloud-init.service', 'cloud-init-local.service',
            'cloud-config.service', 'cloud-final.service',
            'snap.lxd.activate.service',
        ],
        'systemd_ignore_patterns': [
            'cloud-init', 'cloud-config', 'cloud-final', 'snap.', '.activate.service',
        ],
        'systemd_failed_critical_patterns': [
            'httpd', 'apache', 'nginx', 'dovecot', 'postfix', 'mariadb', 'mysql',
            'postgresql', 'sshd', 'ssh.service', 'firewalld', 'network',
        ],
        'private_tmp_enabled': True,
        'private_tmp_max_units': 50,
        'private_tmp_ignore_units': [],
        'private_tmp_ignore_patterns': [
            'cloud-init', 'cloud-config', 'cloud-final', 'snap.', '.activate.service',
        ],
        'private_tmp_repair_deny': [
            'sshd.service', 'ssh.service', 'dbus.service', 'dbus-broker.service',
            'NetworkManager.service', 'networking.service', 'network.service',
            'firewalld.service', 'nftables.service', 'iptables.service',
            'cron.service', 'crond.service',
        ],
        'private_tmp_repair_pause_seconds': 3,
        'tmp_dirs_check_enabled': True,
        'tmp_dirs_expected': {},
        'tmp_dirs_ignore': [],
        'temp_log_scan_enabled': True,
        'temp_log_units': [
            'httpd.service', 'apache2.service', 'nginx.service',
            'dovecot.service', 'php-fpm.service',
        ],
        'connectivity_check_enabled': True,
        'connectivity_url': 'https://1.1.1.1',
        'report_timezone': 'Europe/Madrid',
        'report_only_problems': False,
        'report_skip_if_ok': True,
        'flap_threshold': 6,
        'docker_ignore_name_patterns': ['-init', '_init-', 'migrate', 'oneshot'],
        'maintenance': {'enabled': False, 'timezone': 'Europe/Madrid', 'windows': []},
        'mutes': {},
        'http_checks': [],
        'file_backups': [],
        'checks_d_timeout': 20,
        'rclone_timeout': 45,
    }
    defaults.update(web_health_defaults())
    for key, value in defaults.items():
        cfg.setdefault(key, value)
    # Explicit CLI flags may enable features; they never wipe unrelated keys.
    if args.plesk_ssl:
        cfg['plesk_ssl_autodiscovery'] = True
    if args.s3:
        cfg['s3_enabled'] = True
    elif (not CONFIG.exists() and shutil.which('plesk') and
          's3-backup' in command(['plesk', 'bin', 'extension', '--list'], 15)[1]):
        cfg.setdefault('s3_enabled', True)
    write_json(CONFIG, cfg)
    LOG.parent.mkdir(parents=True, exist_ok=True)
    STATE.parent.mkdir(parents=True, exist_ok=True)
    cron_text = (
        'SHELL=/bin/sh\n'
        'PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin\n'
        '* * * * * root mkdir -p {logdir} {statedir} && '
        '/usr/bin/flock -n /run/obenus-nova.lock /usr/bin/python3 {agent} --run >> {log} 2>&1\n'
        '17 2,8,14,20 * * * root mkdir -p {logdir} {statedir} && '
        '/usr/bin/flock -n /run/obenus-nova-s3.lock /usr/bin/python3 {agent} --s3-run >> {log} 2>&1\n'
    ).format(logdir=LOG.parent, statedir=STATE.parent, agent=TARGET, log=LOG)
    if not CRON.exists() or CRON.read_text() != cron_text:
        CRON.write_text(cron_text)
    os.chmod(str(CRON), 0o644)
    print('Cron: instalado | Configuración: {}'.format(CONFIG))
    link_status, link_detail = ensure_nova_link(TARGET, NOVA_LINK)
    print('Comando nova: {} ({})'.format(link_status, link_detail))
    try:
        validate_telegram(cfg)
        print('Telegram: token VALIDADO')
    except ValueError as exc:
        print('AVISO: Telegram NO VALIDADO: {}'.format(exc))
        print('Ejecute: python3 {} --configure-telegram'.format(TARGET))
    print('Otros crons, monitores y gestor updates: conservados')

    return 0


def diagnose():
    cfg = read_json(CONFIG, {})
    state = read_json(STATE, {})
    hooks = 0
    if CHECKS_DIR.is_dir():
        hooks = sum(
            1 for p in CHECKS_DIR.iterdir()
            if p.is_file() and not p.name.startswith('.') and os.access(str(p), os.X_OK)
        )
    http_n = len(cfg.get('http_checks') or []) if isinstance(cfg.get('http_checks'), list) else 0
    fb_n = len(cfg.get('file_backups') or []) if isinstance(cfg.get('file_backups'), list) else 0
    print('NOVA {} | versión {}'.format(HOST, VERSION))
    print('Instalado: {} | Cron: {}'.format(TARGET.exists(), CRON.exists()))
    if TARGET.exists():
        try:
            st = TARGET.stat()
            sha = hashlib.sha256(TARGET.read_bytes()).hexdigest()[:16]
            print('Agente: {} | modo {:o} uid {} | SHA256 {}…'.format(
                TARGET, stat.S_IMODE(st.st_mode), st.st_uid, sha))
        except OSError as exc:
            print('Agente: error al leer ({})'.format(type(exc).__name__))
    # nova command / PATH
    which_nova = shutil.which('nova')
    if NOVA_LINK.is_symlink() or NOVA_LINK.exists():
        try:
            dest = os.readlink(str(NOVA_LINK)) if NOVA_LINK.is_symlink() else str(NOVA_LINK.resolve())
        except OSError:
            dest = '?'
        print('Symlink nova: {} -> {}'.format(NOVA_LINK, dest))
    else:
        print('Symlink nova: AUSENTE ({})'.format(NOVA_LINK))
    print('nova en PATH: {}'.format(which_nova or 'command not found'))
    # Legacy / duplicate crons
    legacy = []
    cron_dir = Path('/etc/cron.d')
    if cron_dir.is_dir():
        for p in cron_dir.iterdir():
            if is_legacy_cron_name(p.name):
                legacy.append(p.name)
    if legacy:
        print('AVISO crons legacy/duplicados: {}'.format(', '.join(legacy)))
    print('Docker: {} | Plesk: {}'.format(bool(shutil.which('docker')), bool(shutil.which('plesk'))))
    print('SSL autodiscovery: {} | S3 habilitado: {}'.format(
        bool(cfg.get('plesk_ssl_autodiscovery')), bool(cfg.get('s3_enabled'))))
    print('Hooks checks.d: {} | http_checks: {} | file_backups: {}'.format(hooks, http_n, fb_n))
    print('PrivateTmp: {} | tmp dirs: {} | temp logs: {} | systemd failed: {}'.format(
        'on' if cfg.get('private_tmp_enabled', True) else 'off',
        'on' if cfg.get('tmp_dirs_check_enabled', True) else 'off',
        'on' if cfg.get('temp_log_scan_enabled', True) else 'off',
        'on' if cfg.get('systemd_failed_enabled', True) else 'off',
    ))
    php_flag = cfg.get('php_fpm_monitor_enabled')
    php_label = 'auto' if php_flag is None else ('on' if php_flag else 'off')
    print('CPU warn/crit: {}%/{}% | PHP-FPM monitor: {}'.format(
        cfg.get('cpu_warn_pct', 80), cfg.get('cpu_crit_pct', 95), php_label))
    print('Web Health: {} | WP audit: {} | IA: {}'.format(
        'on' if web_health_enabled(cfg) else 'off',
        'on' if cfg.get('web_health_wordpress_enabled', False) else 'off',
        'on' if cfg.get('web_health_ai_enabled', False) else 'off',
    ))
    print('NOVA solo administra su propio cron; otros despliegues conservados')
    verify_updates()
    print('Última ejecución: {} | Último S3: {}'.format(
        state.get('last_run', 'nunca'), state.get('last_run_s3', 'nunca')))
    print('Alertas notificadas: {}'.format(sum(
        1 for x in state.get('alerts', {}).values() if x.get('notified'))))
    try:
        validate_telegram(cfg)
        print('Telegram: VALIDADO')
    except ValueError as exc:
        print('Telegram: ERROR ({})'.format(exc))
    return 0


def main():
    parser = argparse.ArgumentParser(
        description='Obenus NOVA universal: instalación idempotente y monitorización',
        epilog='checks.d: scripts ejecutables en /etc/obenus-monitor/checks.d/ '
               '(exit 0=OK; !=0=alerta; 1ª línea stdout=mensaje). '
               'Config sagrada: --install solo hace setdefault de claves nuevas.')

    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument('--check-update-safety', choices=['fleet', 'rustdesk', 'n8n'], help='Verificar perfil/layout local de rollback sin detener ni cambiar apps')
    group.add_argument('--verify-updates', action='store_true', help='Inventario local sin escrituras ni envíos')
    group.add_argument('--setup-updates', action='store_true', help='Plan del gestor externo; existentes solo se verifican')
    group.add_argument(
        '--repair-private-tmp',
        action='store_true',
        help='Reparar PrivateTmp roto: dry-run por defecto; con --apply reinicia unidades confirmadas una a una',
    )
    parser.add_argument(
        '--apply',
        action='store_true',
        help='Aplicar cambios: con --setup-updates o --repair-private-tmp (nunca en --run)',
    )
    group.add_argument('--install', action='store_true')
    group.add_argument('--run', action='store_true')
    group.add_argument('--s3-run', action='store_true')
    group.add_argument('--status', action='store_true')
    group.add_argument('--test-telegram', action='store_true')
    group.add_argument('--configure-telegram', action='store_true')
    group.add_argument('--diagnose', action='store_true')
    group.add_argument('--preview-report', action='store_true', help='Previsualizar informe sin enviar ni alterar el estado')
    group.add_argument('--web-health', action='store_true', help='Ejecutar ciclo Web Health')
    group.add_argument('--web-health-status', action='store_true', help='Estado del módulo Web Health')
    group.add_argument('--web-health-domain', metavar='DOMINIO', help='Diagnóstico de un dominio')
    group.add_argument('--web-health-incidents', action='store_true', help='Incidencias web activas')
    group.add_argument('--web-health-history', action='store_true', help='Histórico de incidencias web')
    group.add_argument('--web-health-discover', action='store_true', help='Descubrir dominios Plesk')
    group.add_argument('--web-health-wordpress', action='store_true', help='Auditoría WordPress de solo lectura')
    group.add_argument('--web-health-test', action='store_true', help='Comprobar el módulo Web Health')
    group.add_argument('--web-health-report', action='store_true', help='Informe de salud web')
    group.add_argument('--web-health-rules', action='store_true', help='Listar reglas de diagnóstico')
    group.add_argument('--web-health-dry-run', action='store_true', help='Web Health sin alertas ni persistencia')
    group.add_argument('--web-health-close', metavar='ID', help='Cierre administrativo auditado de una incidencia web')
    parser.add_argument('--web-health-close-reason', metavar='MOTIVO', default='', help='Motivo del cierre administrativo')
    parser.add_argument('--plesk-ssl', action='store_true', help='Activar descubrimiento SSL de Plesk')
    parser.add_argument('--s3', action='store_true', help='Activar monitor S3 de Plesk')
    args = parser.parse_args()
    if args.apply and not (args.setup_updates or args.repair_private_tmp):
        parser.error('--apply solo es válido con --setup-updates o --repair-private-tmp')
    if args.check_update_safety:
        engine = _updates_bundle()['lib/transaction.py']
        rc, output = command([sys.executable, '-c', engine, '--preflight-setup', args.check_update_safety], 180)
        print(output)
        return rc
    if args.verify_updates:
        return verify_updates()
    if args.setup_updates:
        return setup_updates(apply=args.apply)
    if args.repair_private_tmp:
        return repair_private_tmp(apply=args.apply)
    if args.install:
        return install(args)
    if args.configure_telegram:
        return configure_telegram()
    if args.diagnose:
        return diagnose()
    if args.preview_report:
        cfg = read_json(CONFIG, {})
        state = read_json(STATE, {})
        # Use saved state only — no hooks, SSH probes, FastCGI or other live checks.
        try:
            state_copy = json.loads(json.dumps(state))
        except (TypeError, ValueError):
            state_copy = dict(state)
        problems = {
            k: {'message': v.get('message', ''), 'threshold': 1}
            for k, v in (state_copy.get('alerts') or {}).items()
            if v.get('notified') or v.get('deferred')
        }
        print(detailed_report(cfg, state_copy, problems))
        return 0
    if args.status:
        state = read_json(STATE, {})
        cfg = read_json(CONFIG, {})
        print('NOVA {} | versión {} | configurado {} | último {} | S3 {} | alertas {}'.format(
            HOST, VERSION, bool(cfg.get('bot_token') and cfg.get('chat_id')),
            state.get('last_run', 'nunca'), state.get('last_run_s3', 'nunca'),
            sum(1 for x in state.get('alerts', {}).values() if x.get('notified'))))
        return 0
    if args.test_telegram:
        validate_telegram(read_json(CONFIG, {}), send_test=True)
        print('Telegram: OK')
        return 0
    if (args.web_health or args.web_health_status or args.web_health_domain
            or args.web_health_incidents or args.web_health_history
            or args.web_health_discover or args.web_health_wordpress
            or args.web_health_test or args.web_health_report
            or args.web_health_rules or args.web_health_dry_run
            or args.web_health_close):
        return web_health_cli(args)
    return run_monitor(include_s3=args.s3_run)


if __name__ == '__main__':
    try:
        sys.exit(main())
    except Exception as exc:
        if (
            '--check-update-safety' not in sys.argv
            and '--verify-updates' not in sys.argv
            and '--setup-updates' not in sys.argv
            and '--repair-private-tmp' not in sys.argv
            and '--install' not in sys.argv
        ):
            report_line('ERROR GENERAL: ' + type(exc).__name__ + ': ' + str(exc)[:180])
        print('ERROR: {}: {}'.format(type(exc).__name__, str(exc)[:180]), file=sys.stderr)
        sys.exit(1)
