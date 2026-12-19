# Instalar skill: obenus-design

Esta carpeta es portable. Contiene `SKILL.md`, `INSTALL.md` y `reference/obenus-ui.css` (tokens + shell).

## Cursor

**Por proyecto** (recomendado):

```bash
mkdir -p .cursor/skills/obenus-design
cp SKILL.md .cursor/skills/obenus-design/
cp -r reference .cursor/skills/obenus-design/
```

**Global:**

```bash
mkdir -p ~/.cursor/skills/obenus-design
cp SKILL.md ~/.cursor/skills/obenus-design/
cp -r reference ~/.cursor/skills/obenus-design/
```

Reinicia el agente / abre un chat nuevo.

## Claude Code / Claude Projects

```bash
mkdir -p .claude/skills/obenus-design
cp SKILL.md .claude/skills/obenus-design/
cp -r reference .claude/skills/obenus-design/
```

Global usuario:

```bash
mkdir -p ~/.claude/skills/obenus-design
cp SKILL.md ~/.claude/skills/obenus-design/
cp -r reference ~/.claude/skills/obenus-design/
```

## Otros agentes

Copia `SKILL.md` (y `reference/` si aplica) a la carpeta de skills/rules del producto. El frontmatter YAML (`name`, `description`) debe ser visible para el router.

## Aplicar el diseño en código

1. Lee `SKILL.md` completo (día cálido, móvil, gráficas).
2. Copia `reference/obenus-ui.css` → p. ej. `src/styles/obenus-ui.css`.
3. ThemeProvider (`day`|`night` + `localStorage` `obenus-theme`) + AppShell (pin/hover + bottom Menú **solo abajo**).
4. Tipografía: Outfit + Inter.
5. Día: paneles peach `#fff1e6`, títulos oscuros; naranja solo en botones CTA.
6. Gráficas telemetría: CPU `#0284c7`, RAM `#059669`, Disco `#7c3aed` + leyenda — **nunca** naranja/ámbar en series normales.
