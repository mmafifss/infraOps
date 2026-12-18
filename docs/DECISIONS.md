# Architectural Decisions

1. **Workspace root**: Monorepo initialized directly at repo root (`package.json` + `pnpm-workspace.yaml`) rather than a nested subfolder.
2. **UI Language**: Bahasa Indonesia for UI labels/copy with English technical terms (no `react-i18next` overhead).
3. **Tailwind CSS**: Using Tailwind v4 (`@tailwindcss/vite`) with `@import "tailwindcss";` and dark-mode-first palette (`slate-950` surface).
