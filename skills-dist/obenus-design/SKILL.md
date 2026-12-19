---
name: obenus-design
description: >-
  Apply the Obenus Hub design system (day/night, sky accent, soft-orange day
  surfaces, glass sidebar, mobile bottom nav + drawer, chart series colors,
  motion) to new or existing Obenus web apps. Use when building UI, redesigning
  dashboards, or the user mentions Obenus design, design-demo, glass sidebar,
  AppShell, or modo día/noche.
---

# Obenus Design System

Reusable visual language for Obenus web apps (Control Center and siblings). Prefer this over generic AI dashboard looks.

## Core principles

1. **Hybrid theme C**: Day = warm off-white + soft peach panels. Night = `#050508` + sky aurora + glass.
2. **Accent = sky** (`#38bdf8` / `#0ea5e9`) for nav/active. In **day**, solid CTAs may use **soft orange** (`#f97316` / `#ea580c`) — only on buttons/links, never on charts or metric bars.
3. **Typography**: Outfit (display/headings) + Inter (UI).
4. **Motion with purpose**: staggered cards, hover lift, theme crossfade, pulse on alerts. Respect `prefers-reduced-motion`.
5. **Same icons collapsed and expanded**: rail and full sidebar share identical Lucide icons inside `.dd-nav-ico`.
6. **Mobile first**: every screen works on narrow viewports.

## Shell / navigation

### Desktop
- **Glass sidebar** with **pin**: pinned = expanded; unpinned = narrow rail (hover expands).
- **Same nav tree** in both modes; pin/unpin must **not** change `openCats`.
- Pin invisible in collapsed rail but keeps layout slot.
- **Same icon X/Y**: fixed head height, fixed category-row height, labels fade only.
- Active: filled circular icon chip + soft sky wash.

### Mobile
- **Fixed bottom bar**: 3–4 primary destinations + **Menú** (hamburger).
- Hamburger **only in the bottom bar** — never also in the top header.
- Bottom **Menú** opens a full drawer (same categories/icons as desktop).
- Main content has bottom padding so it is not hidden behind the bar.

## Tokens

```css
--dd-sky: #38bdf8;
--dd-sky-strong: #0ea5e9;
--dd-ok: #34d399;
--dd-warn: #fbbf24;   /* alerts / warn CTAs only — NOT chart series */
--dd-danger: #f87171;
/* day (warm) */
--dd-bg: #f7f3ee;
--dd-bg-elev: #ffffff;
--dd-bg-soft: #fff1e6;   /* peach panels, inputs, nested wells */
--dd-ink: #1c1917;
--dd-muted: #78716c;
--dd-border: rgba(120, 53, 15, 0.12);
/* night */
--dd-bg: #050508;
--dd-bg-elev: rgba(255,255,255,.04);
--dd-ink: #f1f5f9;
--dd-muted: #94a3b8;
```

Persist: `obenus-theme` (`day`|`night`), `obenus-sidebar-pinned`, `obenus-sidebar-cats`.

### Day readability rules
- Card titles / `text-white` on light surfaces → dark ink (`#1c1917`), never leave white labels on peach/white.
- Soft panels (`bg-black/20`, `bg-slate-950/50`, action rows, inputs) → `#fff1e6` / `#fff7ed`.
- Soft chips (sky/indigo/amber translucent buttons) → peach fill + terracotta ink (`#9a3412`).
- Solid CTAs in day → orange fill + **white** label; scope remaps to `button`/`a` only.
- **Do not** remap global `.bg-sky-500` to orange — that paints metric bars and looks like alerts.

## Charts & telemetry (critical)

Normal series must **never** use orange/amber/red — those read as errors.

| Series | Hex | Notes |
|--------|-----|--------|
| CPU | `#0284c7` | blue |
| RAM / Memoria | `#059669` | green |
| Disco | `#7c3aed` | violet |

- Always show a small legend (colored dots + labels).
- Reserve amber/rose only for real alert states (e.g. metric bar ≥75% / ≥90%).
- Prefer hex/`style` for bar fills so day CTA remaps cannot override them.
- Reference: `src/components/metrics/TelemetryCharts.tsx` (`CHART_COLORS`), `MetricBar.tsx`.

## OCC production wiring

| Piece | Path |
|-------|------|
| Tokens + shell CSS | `src/styles/obenus-ui.css` |
| Day remaps for legacy Tailwind | `src/app/globals.css` |
| Theme provider | `src/components/providers/ThemeProvider.tsx` |
| App shell | `src/components/shell/AppShell.tsx` |
| Root layout | `src/app/layout.tsx` |
| Dashboard layout | `src/app/(dashboard)/layout.tsx` |
| Charts | `src/components/metrics/TelemetryCharts.tsx` |
| Live catalogue | `/design-demo` |

When applying to **another** app: copy `obenus-ui.css` + ThemeProvider + AppShell patterns; do not couple production UI to `/design-demo`.

## Patterns to ship

| Pattern | Notes |
|--------|--------|
| KPI cards | Big number + tone via `.dd-card` / `.glass-card` |
| Attention card | High-contrast block for alerts needing action |
| Version rows | Instalada / Disponible / Estado (NOVA docker apps) |
| Empty state | Centered icon + short copy + primary CTA |
| Login | `.dd-card.dd-card-static`, theme toggle; day primary may be orange |
| Tables | Soft border, muted uppercase headers |
| Telemetry charts | Blue / green / violet series + legend |

## Do / Don't

**Do**
- Plan mobile + desktop together; hamburger only bottom
- Day: peach soft surfaces + dark titles; orange only on CTAs
- Chart series: blue / green / violet
- Keep category groups short and collapsible
- Show installed vs available versions where apps are managed

**Don't**
- Purple-on-white default AI look
- Orange/amber lines on normal telemetry charts
- Remap all `.bg-sky-*` to orange in day mode
- Duplicate hamburger (header + bottom)
- Different icons for collapsed vs expanded
- White titles on light day surfaces

## Checklist before shipping UI

- [ ] Day and night both readable (titles dark in day)
- [ ] Soft panels peach in day; CTAs orange with white label
- [ ] Charts: blue/green/violet + legend; no orange series
- [ ] Metric bars not turned orange by global CSS remaps
- [ ] Sidebar collapse keeps same icons
- [ ] Mobile: bottom bar Menú only (no header hamburger)
- [ ] Motion does not block usability; reduced-motion OK
- [ ] No hardcoded secrets in demo or UI copy
