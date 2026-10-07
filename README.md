# Lucrum – web

Bazaar intelligence for Hypixel SkyBlock. The static site, served by Cloudflare at
<https://lucrum-web.lancus.workers.dev/> (a static-assets Worker, `web-deploy/wrangler.toml`).

This directory is the source of truth and is published as-is, no build step:

    cd web-deploy && npx wrangler deploy

(needs `CLOUDFLARE_ACCOUNT_ID` and an API token that can edit Workers). It uploads only what
changed and is live in seconds.

- **The old GitHub Pages site** (<https://lucrum-sb.github.io/>) is still mirrored by
  `.github/workflows/deploy-web.yml` when GitHub Actions runs (it stopped on 2026-10-07 – the
  account's Actions minutes), and the worker still allows it (`WEB_ORIGINS_EXTRA`). Retire it by
  making it redirect here, then remove the workflow.
- The site reads the worker at `https://lucrum.lancus.workers.dev` (`js/api.js`; override with
  `window.LUCRUM_WORKER_ORIGIN` for local dev). The worker's `WEB_ORIGIN` must be this site's
  origin or credentialed calls fail CORS, and logins land on the wrong site.
- Visual identity: `docs/BRAND.md`. Endpoint shapes: `docs/CONTRACTS.md`.
