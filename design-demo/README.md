# Obenus Hub — Design Demo

Maqueta visual del design system Obenus (día cálido / noche, sky + CTA naranja en día, glass sidebar, móvil).

## Cómo verla

1. OCC levantado (`docker compose up -d --build app`).
2. Abre **`/design-demo`** (ruta pública, sin login).

### Controles

- **Día / Noche** — `obenus-theme` en localStorage.
- **Pin sidebar** — anclado = expandido; desanclado = rail + hover.
- **Móvil** — barra inferior con destinos + **Menú** (hamburguesa solo abajo; abre drawer).

### Gráficas (mock)

Series normales: **azul / verde / violeta** (CPU / RAM / Disco). No usar naranja/ámbar en series (reservado a alertas).

## Producción OCC

- CSS: `src/styles/obenus-ui.css` + remaps día en `src/app/globals.css`
- Shell: `src/components/shell/AppShell.tsx`
- Tema: `src/components/providers/ThemeProvider.tsx`
- Charts: `src/components/metrics/TelemetryCharts.tsx`

## Skill portable

- Instalada: `.cursor/skills/obenus-design/` y `.claude/skills/obenus-design/`
- ZIP: `skills-dist/obenus-design-skill.zip` (incluye `INSTALL.md` + `reference/obenus-ui.css`)
