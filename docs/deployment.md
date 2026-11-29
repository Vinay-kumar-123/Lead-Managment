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

### Required Render Dashboard Redirects/Rewrites (Unified SSR & Real 404 Cutover):
Configure **Render Dashboard -> `dealsathi-frontend` -> Redirects/Rewrites** in exact order so static assets, marketing pages, SSR routes, CSR portals, and final 404 fallback work reliably:

1. **Homepage `/` and Static Assets (Serve Directly Before Catch-All):**
   - Root `/` must resolve to prerendered `dist/index.html` (`https://dealsathi.in/`).
   - Built static files and assets in `dist/` (`/assets/*`, `/dealsathi-logo.png`, `/favicon.png`, `/robots.txt`) must be served directly by Render Static Site and must **never** be intercepted by dynamic catch-all rules ahead of static file resolution.
2. **Dynamic XML Sitemap:**
   - `/sitemap.xml` -> `https://dealsathi-backend.onrender.com/sitemap.xml` (`Rewrite`)
3. **Diagnostic Status-Passthrough Probes (Separate Exact vs Wildcard Rules):**
   - `/seo-probe` -> `https://dealsathi-backend.onrender.com/seo-probe` (`Rewrite`)
   - `/seo-probe/*` -> `https://dealsathi-backend.onrender.com/seo-probe/:splat` (`Rewrite`)
4. **Unified Request-Time SSR Routes (Googlebot & Browser Parity):**
   - `/blog` -> `https://dealsathi-backend.onrender.com/blog` (`Rewrite`)
   - `/blog/*` -> `https://dealsathi-backend.onrender.com/blog/:splat` (`Rewrite`)
   - `/providers` -> `https://dealsathi-backend.onrender.com/providers` (`Rewrite`)
   - `/providers/*` -> `https://dealsathi-backend.onrender.com/providers/:splat` (`Rewrite`)
   - `/categories` -> `https://dealsathi-backend.onrender.com/categories` (`Rewrite`)
   - `/categories/*` -> `https://dealsathi-backend.onrender.com/categories/:splat` (`Rewrite`)
   - `/services` -> `https://dealsathi-backend.onrender.com/services` (`Rewrite`)
   - `/services/*` -> `https://dealsathi-backend.onrender.com/services/:splat` (`Rewrite`)
5. **Explicit Prerendered Static Marketing Pages & CSR Portal Fallbacks (Before Catch-All):**
   - `/` -> `/index.html` (`Rewrite` / direct index resolution), `/get-quote` -> `/get-quote/index.html`, `/become-a-partner` -> `/become-a-partner/index.html`, `/about` -> `/about/index.html`, `/contact` -> `/contact/index.html`, `/privacy-policy` -> `/privacy-policy/index.html`, `/terms` -> `/terms/index.html` (`Rewrite`)
   - `/admin` -> `/_spa.html` (`Rewrite`) and `/admin/*` -> `/_spa.html` (`Rewrite`)
   - `/provider` -> `/_spa.html` (`Rewrite`) and `/provider/*` -> `/_spa.html` (`Rewrite`)
6. **Final Unmatched Catch-All (`HTTP 404` HTML Fallback):**
   - `/*` -> `https://dealsathi-backend.onrender.com/:splat` (`Rewrite`, renders React `NotFoundPage` with actual HTTP `404`, `X-Robots-Tag: noindex, nofollow`, and `Cache-Control: no-store` instead of a soft-`404` `200`).

> **Mandatory Pre-Cutover Gate:** Before enabling the final `/* -> https://dealsathi-backend.onrender.com/:splat` catch-all (or full SSR cutover), you **must** verify live through `https://dealsathi.in` (including Cloudflare edge caching/proxy behavior) that `/seo-probe/status-301` preserves HTTP `301` (`Location: /seo-probe/status-200?from=probe-301`) and `/seo-probe/status-404` preserves HTTP `404` rather than being rewritten to `200`.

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
