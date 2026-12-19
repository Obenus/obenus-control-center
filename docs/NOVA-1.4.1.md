# NOVA 1.4.1

Artefacto: `obenus-nova-1.4.1.py`. Base: 1.4.0.

## Cambios

1. **Fix** `datetime.utcnow()` → `datetime.now(timezone.utc)` (cursor journal).
2. **Reparación PrivateTmp segura (explícita)**:
   - `nova --repair-private-tmp` → dry-run (lista unidades con tmp roto confirmado por escritura).
   - `nova --repair-private-tmp --apply` → reinicio **individual y secuencial** solo de esas unidades.
   - El cron / `--run` **nunca** repara.
   - Denylist por defecto: ssh, dbus, network, firewall, cron (`private_tmp_repair_deny`).
   - Pausa configurable entre reinicios (`private_tmp_repair_pause_seconds`, default 3).
   - Post-check con escritura de sonda; reporta OK/FALLO.

## Pruebas

```bash
python3 -m unittest tests.test_nova_141 tests.test_nova_140 -v
```

## Uso recomendado en un host afectado

```bash
nova --repair-private-tmp          # ver plan
nova --repair-private-tmp --apply  # aplicar
nova --run                         # ciclo monitor; alertas deberían ir cerrándose
```
