# Dealsathi Deployment Guide

This guide documents the active production deployment architecture for **Dealsathi** across **Render Static Site** (`dealsathi-frontend`) and **Render Web Service** (`dealsathi-backend`).

> **Important:** `frontend/vercel.json` and Netlify-style `frontend/public/_redirects` header/conditional rules are **not** executed by Render Static Site. All live edge routing on `https://dealsathi.in` is controlled in **Render Dashboard -> `dealsathi-frontend` -> Redirects/Rewrites**.

---

## 1. Frontend Deployment (Render Static Site — `dealsathi-frontend`)

The frontend builds:
1. Production Vite SPA assets + prerendered static HTML under `frontend/dist/`
2. Neutral hydration template `frontend/dist/_spa.html` stamped with deterministic `x-dealsathi-build` signature
3. Backend SSR React bundle at `backend/ssr/entry-ssr.cjs` + `backend/ssr/ssr-manifest.json`

### Render Static Site Settings (`frontend/`):
- **Root Directory**: `frontend`
- **Build Command**: `npm install && npm run build`
- **Publish Directory**: `dist`
- **Canonical Production Domain**: `https://dealsathi.in`

### Final Render Dashboard Redirects/Rewrites Table (Unified SSR & Real 404 Cutover):
Configure **Render Dashboard -> `dealsathi-frontend` -> Redirects/Rewrites** in **exact top-to-bottom order** (first match wins). Render serves existing physical files under `frontend/dist/` before evaluating rules, and uses `*` (NOT Netlify's `:splat`, which Render forwards literally) in both `Source` and `Destination` to capture and substitute wildcard path segments (`https://render.com/docs/redirects-rewrites`).

| Order | Source | Destination | Action | Reason | Collision / Security Risk |
| ---: | --- | --- | --- | --- | --- |
| 1 | `/sitemap.xml` | `https://dealsathi-backend.onrender.com/sitemap.xml` | `Rewrite` | Dynamic XML sitemap from MongoDB (`status: published`, verified providers) | Keep zero `frontend/public/sitemap.xml` static file (`dist/sitemap.xml` must not exist). |
| 2 | `/seo-probe` | `https://dealsathi-backend.onrender.com/seo-probe` | `Rewrite` | Preserve exact diagnostic base endpoint through cutover verification | Zero DB / zero PII / `noindex, nofollow`. |
| 3 | `/seo-probe/*` | `https://dealsathi-backend.onrender.com/seo-probe/*` | `Rewrite` | Diagnostic wildcard + status/header/query forwarding probe | Keep existing explicit `/seo-probe/*` rules during cutover verification, then retire optionally. Uses `*` (never `:splat`). |
| 4 | `/admin` | `/_spa.html` | `Rewrite` | Customer/owner Admin SPA entry (CSR only) | **MUST precede `/*`**; prevents private `/admin` routes from reaching public SSR or backend catch-all 404. |
| 5 | `/admin/*` | `/_spa.html` | `Rewrite` | Admin dashboard deep links (`/admin/login`, `/admin/providers`, etc.) | **MUST precede `/*`**; isolates Admin portal completely from backend SSR. |
| 6 | `/provider` | `/_spa.html` | `Rewrite` | Authenticated Provider Portal root (CSR only) | **Exact `/provider`** before `/*`; does not match plural `/providers`. |
| 7 | `/provider/*` | `/_spa.html` | `Rewrite` | Provider dashboard deep links (`/provider/dashboard`) | **MUST precede `/*`**; keeps `/provider/*` strictly distinct from public `/providers/*`. |
| 8 | `/get-quote` | `/get-quote/index.html` | `Rewrite` | Customer quote submission flow (static prerendered + CSR hydration) | Must precede `/*` so extensionless `/get-quote` is not sent to backend 404. |
| 9 | `/become-a-partner` | `/become-a-partner/index.html` | `Rewrite` | Provider onboarding & Google Sign-In flow (static prerendered) | Must precede `/*`; preserves registration & auth params (`?step=...`). |
| 10 | `/about` | `/about/index.html` | `Rewrite` | Static marketing page | Must precede `/*` so extensionless path serves `200` from CDN. |
| 11 | `/contact` | `/contact/index.html` | `Rewrite` | Static marketing page | Must precede `/*` so extensionless path serves `200` from CDN. |
| 12 | `/privacy-policy` | `/privacy-policy/index.html` | `Rewrite` | Static legal page | Must precede `/*` so extensionless path serves `200` from CDN. |
| 13 | `/terms` | `/terms/index.html` | `Rewrite` | Static legal page | Must precede `/*` so extensionless path serves `200` from CDN. |
| 14 | `/blog` | `https://dealsathi-backend.onrender.com/blog` | `Rewrite` | Request-time Blog archive SSR + pagination (`?page=2`) | Replaces old `/blog -> /blog/index.html` static rule; preserve query params. |
| 15 | `/blog/*` | `https://dealsathi-backend.onrender.com/blog/*` | `Rewrite` | Request-time Blog article SSR + real `404` on invalid slugs | No static slug files exist in `dist/blog/*`. Uses Render `*` wildcard. |
| 16 | `/providers` | `https://dealsathi-backend.onrender.com/providers` | `Rewrite` | Request-time Provider directory SSR (`?category=`, `?city=`, `noindex` search) | Replaces old `/providers -> /providers/index.html` rule. Backend/frontend canonicalization uses alphabetical parameter order (`category`, `city`, `page`, `subcategory`) matching Render CDN query forwarding (`0` redirect loops). |
| 17 | `/providers/*` | `https://dealsathi-backend.onrender.com/providers/*` | `Rewrite` | Request-time Provider profile SSR + real `404` on invalid/unverified slugs | Zero PII exposure enforced by `publicProviderDto.js`. Uses Render `*` wildcard. |
| 18 | `/categories` | `https://dealsathi-backend.onrender.com/categories` | `Rewrite` | Request-time Category index SSR | Replaces old `/categories -> /categories/index.html` rule. |
| 19 | `/categories/*` | `https://dealsathi-backend.onrender.com/categories/*` | `Rewrite` | Request-time Category detail SSR + real `404` on unknown category slugs | Replaces the 5 individual static category rules cleanly using `*`. |
| 20 | `/services` | `https://dealsathi-backend.onrender.com/services` | `Rewrite` | Request-time Service directory SSR | Replaces temporary `/services -> /services/index.html` rule. |
| 21 | `/services/*` | `https://dealsathi-backend.onrender.com/services/*` | `Rewrite` | Request-time Curated Service SSR + real `404` on unknown service slugs | Replaces the 4 individual static service rules cleanly using `*`. |
| 22 | `/*` | `https://dealsathi-backend.onrender.com/*` | `Rewrite` | Final catch-all delivering real HTTP `404` HTML + `X-Robots-Tag: noindex, nofollow` | **MUST be last** (`/` resolves via `dist/index.html`; `/assets/*`, `/_spa.html`, `/robots.txt` resolve as files). Keep `/* -> /_spa.html` temporarily during staged smoke check before flipping Rule #22. Uses Render `*` wildcard. |

### Safe Wildcard Pre-Cutover Diagnostic:
Before enabling SSR wildcard rules (`#15`, `#17`, `#19`, `#21`) or Rule `#22` (`/*`), temporarily test ONLY `/seo-probe/* -> https://dealsathi-backend.onrender.com/seo-probe/*` (`Rewrite`) ahead of `/* -> /_spa.html` and verify on `https://dealsathi.in`:
- `https://dealsathi.in/seo-probe/wildcard-single?foo=bar` -> HTTP `404`, `x-dealsathi-probe: isolated-seo-probe-v1`, summary `"path": "/seo-probe/wildcard-single"` (NOT literal `/*` or `/:splat`).
- `https://dealsathi.in/seo-probe/wildcard-multi/nested-check?category=home-construction&city=Bengaluru` -> HTTP `404`, `x-dealsathi-probe: isolated-seo-probe-v1`, summary `"path": "/seo-probe/wildcard-multi/nested-check"` and matching `query`.

### Static File Collision Audit & Two-Step Safe Cutover Sequence:
Render Static Site serves physical files in `frontend/dist/` **before** evaluating Redirects/Rewrites:
- **No physical collision (`dist/` has no `:slug` HTML):** `/blog/:slug`, `/providers/:slug`, unknown `/categories/:slug`, unknown `/services/:slug`, and unknown top-level paths have no static HTML files in `dist/`.
- **Static File Collision Cleanup (Phase 2 Completed):**
  - Previously, `13` public SSR routes (`/blog`, `/providers`, `/categories`, 5 `/categories/*`, `/services`, 4 `/services/*`) were prerendered into `frontend/dist/<route>/index.html`, causing trailing-slash requests (`/blog/`, `/categories/`, etc.) to resolve to static HTML before Render Rewrites ran.
  - Those `13` routes have now been removed from `PRERENDER_ROUTES` in `frontend/scripts/prerender.mjs`, retaining only the `7` static marketing routes (`/`, `/get-quote`, `/become-a-partner`, `/about`, `/contact`, `/privacy-policy`, `/terms`) plus neutral `/_spa.html` and static assets. Both extensionless and trailing-slash public SSR requests now route cleanly to backend SSR (`301` canonicalization).

> **Mandatory Pre-Cutover Gate:** Before flipping Rule `#22` (`/* -> https://dealsathi-backend.onrender.com/*`), verify through `https://dealsathi.in` that `/seo-probe/*` substitutes paths without literal `:splat` or `*`, `/seo-probe/status-301` preserves HTTP `301` (`Location: /seo-probe/status-200?from=probe-301`), and `/seo-probe/status-404` preserves HTTP `404`.

### Instant Rollback Procedure:
1. If any unknown top-level route or customer route misbehaves after enabling Rule `#22`, immediately revert Rule `#22` from `https://dealsathi-backend.onrender.com/*` back to `/_spa.html` (`Rewrite`).
2. If dynamic backend SSR is degraded, restore the explicit static file rewrites (`/.../index.html`) for `/categories*`, `/services*`, `/providers`, and `/blog` while `dist/<route>/index.html` artifacts remain present (before Step 2 cleanup) or redeploy commit `03d0875`.

---

## 2. Backend Deployment (Render Web Service — `dealsathi-backend`)

The backend serves the public API (`/api/v1/*`), XML sitemap (`/sitemap.xml`), unified React SSR routes (`/blog`, `/blog/:slug`, `/providers`, `/providers/:slug`, `/categories`, `/categories/:slug`, `/services`, `/services/:slug`), legacy `/render/blog/:slug` endpoint, and SSR HTML HTTP `404` fallback.

### Render Web Service Settings (`backend/`):
- **Root Directory**: `backend`
- **Environment**: `Node`
- **Build Command**: `npm install`
- **Start Command**: `npm start`
- **Health Check Path**: `/health`
- **Note on SSR Artifacts**: Because `dealsathi-backend` builds inside `backend/`, committed `backend/ssr/entry-ssr.cjs` and `backend/ssr/ssr-manifest.json` MUST stay synchronized with `frontend/dist/_spa.html` Build ID on the same Git commit.

### Required Environment Variables (Render Dashboard):
- `NODE_ENV`: `production`
- `SITE_URL`: `https://dealsathi.in`
- `MONGODB_URI`: MongoDB Atlas connection string
- `CORS_ORIGIN`: `https://dealsathi.in`
- `JWT_SECRET` / `ADMIN_*` / optional Google Sheets & Cloudinary credentials

---

## 3. Post-Deployment Verification

1. **Verify Backend Health & Build Parity**:
   ```bash
   curl -I https://dealsathi-backend.onrender.com/health
   # Expected: 200 OK
   ```
   Confirm `x-dealsathi-build` in `https://dealsathi.in/_spa.html` matches `data-ssr-build` on SSR endpoints (`https://dealsathi-backend.onrender.com/blog`, `/categories`, `/services`).
2. **Verify Published Blog SSR & 404 Status Passthrough**:
   - Published `/blog/<slug>` returns `200`, self-referencing `https://dealsathi.in/blog/<slug>` canonical, Article JSON-LD, OG/Twitter tags, and rendered `<article>` Markdown.
   - Unknown/draft/archived `/blog/<missing>` and unknown top-level paths return HTTP `404`, `Cache-Control: no-store`, and `noindex, nofollow`.
