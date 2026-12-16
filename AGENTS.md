# Guide for AI coding assistants (Codex, Claude Code, others)

Project Cruise is a low-poly browser driving game: Three.js + Rapier (`@dimforge/rapier3d-compat`) + Vite, plain JavaScript (ES modules). See `README.md` for setup, controls, architecture and tests.

## Commands
- `npm install`, `npm run dev` (http://localhost:5173), `npm run build`.
- Run the headless tests with `npm run test:physics`, `test:cars`, `test:damage`, `test:traffic`, `test:traffic-ai`, `test:pursuit`, `test:transition`. Run those that touch the code you changed before finishing.
- Browser tests (`test:smoke`, `test:garage`, `test:damage-browser`, `test:traffic-browser`) need `npm run dev` running plus Playwright.

## Rules for this project
- Vehicle physics is the top priority. Never fake movement with animation; motion comes from Rapier bodies or the documented "lite" route-following mode for distant traffic.
- Preserve working systems: traffic AI, damage, nitro, garage, cameras, performance optimisations. Extend them; do not rebuild them.
- Keep the code modular (one concern per file under `src/`), and keep per-frame work cheap: instanced rendering, no unnecessary physics bodies.
- Fix errors rather than hiding them; add or update a test when behaviour changes, and run the existing ones to check for regressions.
- Report performance honestly. Headless browsers use software rendering, so their FPS is not a real-GPU result; never claim real-GPU numbers without real GPU hardware.
- Do not commit `node_modules/`, `dist/`, `tests/tmp/`, secrets or personal data. The project needs no API keys.
