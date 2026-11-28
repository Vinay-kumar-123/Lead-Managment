import { escapeHtml } from '../utils/markdownRenderer.js';

function applyProbeHeaders(res) {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.setHeader('X-Dealsathi-Probe', 'isolated-seo-probe-v1');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
}

function buildSafeRequestSummary(req) {
  return {
    method: req.method,
    path: req.path,
    originalUrl: req.originalUrl,
    query: req.query || {},
    host: req.headers.host || '',
    xForwardedHost: req.headers['x-forwarded-host'] || '',
    xForwardedProto: req.headers['x-forwarded-proto'] || '',
    protocol: req.protocol,
    userAgent: String(req.headers['user-agent'] || '').slice(0, 180),
  };
}

function renderProbeHtml({ status, title, message, summary }) {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(title)} — Dealsathi Isolated SEO Probe</title>
  <meta name="robots" content="noindex, nofollow" />
</head>
<body style="font-family:monospace;padding:32px;background:#f8fafc;color:#0f172a;">
  <h1>${escapeHtml(title)} (HTTP ${status})</h1>
  <p>${escapeHtml(message)}</p>
  <pre style="background:#ffffff;border:1px solid #cbd5e1;padding:16px;border-radius:6px;overflow:auto;">${escapeHtml(
    JSON.stringify(summary, null, 2)
  )}</pre>
</body>
</html>`;
}

export const seoProbeController = {
  /**
   * GET /seo-probe/*
   * Deterministic zero-DB, zero-PII endpoint set for verifying Render Static Site ->
   * Express Web Service rewrite status passthrough, query preservation, headers, and CSP.
   */
  handleProbe(req, res) {
    applyProbeHeaders(res);
    const subPath = String(req.path || '')
      .replace(/^\/seo-probe\/?/i, '')
      .replace(/^\/+/, '');
    const summary = buildSafeRequestSummary(req);

    if (subPath === 'status-200' || subPath === 'headers') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      return res.status(200).send(
        renderProbeHtml({
          status: 200,
          title: 'Render Rewrite Probe OK',
          message: 'Deterministic 200 status and forwarded request diagnostic summary.',
          summary,
        })
      );
    }

    if (subPath === 'inspect.json') {
      return res.status(200).json({
        ok: true,
        probe: 'isolated-seo-probe-v1',
        summary,
      });
    }

    if (subPath === 'status-301') {
      const requestedTarget = String(req.query.to || '').trim();
      const target = requestedTarget.startsWith('/seo-probe/')
        ? requestedTarget
        : '/seo-probe/status-200?from=probe-301';
      return res.redirect(301, target);
    }

    if (subPath === 'status-404') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      return res.status(404).send(
        renderProbeHtml({
          status: 404,
          title: 'Render Probe Not Found',
          message: 'Deterministic 404 status passthrough test response.',
          summary,
        })
      );
    }

    if (subPath === 'status-503') {
      res.setHeader('Retry-After', '60');
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      return res.status(503).send(
        renderProbeHtml({
          status: 503,
          title: 'Render Probe Service Unavailable',
          message: 'Deterministic 503 status passthrough test response.',
          summary,
        })
      );
    }

    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return res.status(404).send(
      renderProbeHtml({
        status: 404,
        title: 'Unknown SEO Probe Path',
        message: 'Supported probe paths: status-200, status-301, status-404, status-503, inspect.json',
        summary,
      })
    );
  },
};

export default seoProbeController;
