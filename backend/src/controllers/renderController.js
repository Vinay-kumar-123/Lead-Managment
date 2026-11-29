import mongoose from 'mongoose';
import Blog from '../models/Blog.js';
import env from '../config/env.js';
import logger from '../utils/logger.js';
import {
  escapeHtml,
  renderMarkdownToHtml,
  safeJsonForHtmlScript,
} from '../utils/markdownRenderer.js';

const SITE_NAME = 'Dealsathi';
const DEFAULT_TITLE = 'Dealsathi — Discover. Connect. Get Things Done.';
const DEFAULT_DESC = 'Pan-India service marketplace connecting customers with verified professionals across Home, Events, Business, Digital, and Education categories.';

// Common search crawler / social bot User-Agent substrings
const BOT_UA_REGEX = /googlebot|bingbot|yandexbot|duckduckbot|baiduspider|facebookexternalhit|twitterbot|rogerbot|linkedinbot|embedly|quora link preview|showyoubot|outbrain|pinterest\/0\.|pinterestbot|slackbot|vkshare|w3c_validator|whatsapp|flipboard|tumblr|bitlybot|skypeuripreview|nuzzel|discordbot|google-structured-data-testing-tool|petalbot/i;

function resolveAssetUrl(rawUrl, siteUrl) {
  const defaultImage = `${siteUrl}/dealsathi-logo.png`;
  const trimmed = String(rawUrl || '').trim();
  // Legacy placeholder or uploads paths, protocol-relative/backslash paths, and non-HTTP schemes fall back safely
  if (
    !trimmed ||
    /[\u0000-\u001F\u007F\\]/.test(trimmed) ||
    /^\/assets\/blog\//i.test(trimmed) ||
    /^\/uploads\//i.test(trimmed)
  ) {
    return defaultImage;
  }
  if (trimmed.startsWith('/')) {
    if (/^\/[/\\]/.test(trimmed)) {
      return defaultImage;
    }
    return `${siteUrl}${trimmed}`;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
  } catch {
    return defaultImage;
  }
  return defaultImage;
}

function normalizeBrandText(value) {
  return String(value ?? '').replace(/\bKONNEVIA\b/gi, SITE_NAME);
}

export const renderController = {
  /**
   * GET /render/blog/:slug
   * Delivers SEO-complete HTML specifically enriched for search engine crawlers and social share scrapers.
   * Fail-closed against DB disconnection/failure: never resurrects hardcoded sample articles.
   */
  async renderBlogPage(req, res, next) {
    try {
      const siteUrl = env.siteUrl;
      const { slug } = req.params;
      const cleanSlug = (slug || '').toLowerCase().trim();

      const isDbConnected = mongoose.connection.readyState === 1;
      let blog = null;
      let dbQueryFailed = false;

      if (isDbConnected) {
        try {
          blog = await Blog.findOne({ slug: cleanSlug, status: 'published', isDeleted: { $ne: true } })
            .select('-deletedAt -deletedBy -deleteReason -__v')
            .lean();
        } catch (dbErr) {
          dbQueryFailed = true;
          logger.error('Failed querying article for SSR render', { slug: cleanSlug, error: dbErr.message });
        }
      }

      if (!isDbConnected || dbQueryFailed) {
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('X-Robots-Tag', 'noindex, nofollow');
        return res.status(503).send(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Service Temporarily Unavailable — ${SITE_NAME}</title>
  <meta name="robots" content="noindex, nofollow">
</head>
<body style="font-family:sans-serif;padding:40px;text-align:center;">
  <h1>Editorial Service Temporarily Unavailable</h1>
  <p>We are unable to verify this article right now. Please try again shortly.</p>
</body>
</html>`);
      }

      if (!blog) {
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('X-Robots-Tag', 'noindex, nofollow');
        return res.status(404).send(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Article Not Found — ${SITE_NAME}</title>
  <meta name="robots" content="noindex, nofollow">
</head>
<body style="font-family:sans-serif;padding:40px;text-align:center;">
  <h1>Article Not Found</h1>
  <p>The requested editorial article "${escapeHtml(cleanSlug)}" was not found or is unpublished.</p>
  <a href="${siteUrl}/blog">Browse All Editorial Guides</a>
</body>
</html>`);
      }

      const articleTitle = normalizeBrandText(blog.title);
      const articleCategory = normalizeBrandText(blog.category);
      const articleExcerpt = normalizeBrandText(blog.excerpt);
      const rawTitle = blog.metaTitle || `${articleTitle} — ${SITE_NAME} Insights`;
      const pageTitle = normalizeBrandText(rawTitle);
      const pageDescription = normalizeBrandText(blog.metaDescription || articleExcerpt || DEFAULT_DESC);
      const canonicalUrl = `${siteUrl}/blog/${blog.slug}`;
      const coverImage = resolveAssetUrl(blog.coverImage, siteUrl);
      const logoUrl = `${siteUrl}/dealsathi-logo.png`;

      const authorName = normalizeBrandText(blog.author?.name || 'Dealsathi Editorial Staff');
      const authorRole = blog.author?.role || 'Domain Contributor';
      const publishedIso = blog.publishedAt ? new Date(blog.publishedAt).toISOString() : new Date().toISOString();
      const modifiedIso = blog.updatedAt ? new Date(blog.updatedAt).toISOString() : publishedIso;
      const articleTagMeta = Array.isArray(blog.tags)
        ? blog.tags
            .filter(Boolean)
            .map((tag) => `    <meta property="article:tag" content="${escapeHtml(tag)}" />`)
            .join('\n')
        : '';

      // Complete Schema.org JSON-LD Article definition
      const jsonLd = {
        '@context': 'https://schema.org',
        '@type': 'Article',
        headline: articleTitle,
        description: pageDescription,
        image: coverImage,
        datePublished: publishedIso,
        dateModified: modifiedIso,
        mainEntityOfPage: {
          '@type': 'WebPage',
          '@id': canonicalUrl,
        },
        author: {
          '@type': 'Person',
          name: authorName,
          jobTitle: authorRole,
        },
        publisher: {
          '@type': 'Organization',
          name: SITE_NAME,
          url: siteUrl,
          logo: {
            '@type': 'ImageObject',
            url: logoUrl,
          },
        },
        articleSection: articleCategory,
        keywords: Array.isArray(blog.tags) ? blog.tags.join(', ') : undefined,
      };

      // Full HTML Document containing complete <head> metadata and content body for crawlers
      const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${escapeHtml(pageTitle)}</title>
    <meta name="description" content="${escapeHtml(pageDescription)}" />
    <link rel="canonical" href="${canonicalUrl}" />
    
    <!-- Open Graph Metadata -->
    <meta property="og:type" content="article" />
    <meta property="og:title" content="${escapeHtml(pageTitle)}" />
    <meta property="og:description" content="${escapeHtml(pageDescription)}" />
    <meta property="og:url" content="${canonicalUrl}" />
    <meta property="og:image" content="${escapeHtml(coverImage)}" />
    <meta property="og:site_name" content="${SITE_NAME}" />
    <meta property="article:published_time" content="${publishedIso}" />
    <meta property="article:modified_time" content="${modifiedIso}" />
    <meta property="article:section" content="${escapeHtml(articleCategory)}" />
    <meta property="article:author" content="${escapeHtml(authorName)}" />
${articleTagMeta}

    <!-- Twitter Card Metadata -->
    <meta name="twitter:card" content="summary_large_image" />
    <meta name="twitter:title" content="${escapeHtml(pageTitle)}" />
    <meta name="twitter:description" content="${escapeHtml(pageDescription)}" />
    <meta name="twitter:image" content="${escapeHtml(coverImage)}" />

    <!-- Article JSON-LD Structured Data -->
    <script type="application/ld+json">
${safeJsonForHtmlScript(jsonLd)}
    </script>
    <style>
      body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; line-height: 1.6; color: #0f172a; max-width: 800px; margin: 0 auto; padding: 24px; }
      h1 { font-size: 2rem; color: #012A7A; margin-bottom: 0.5rem; }
      h2 { font-size: 1.4rem; color: #012A7A; margin-top: 1.75rem; margin-bottom: 0.5rem; }
      h3 { font-size: 1.15rem; color: #012A7A; margin-top: 1.25rem; margin-bottom: 0.5rem; }
      .meta { font-size: 0.875rem; color: #64748b; margin-bottom: 1.5rem; }
      .excerpt { font-size: 1.125rem; font-weight: 500; color: #334155; margin-bottom: 2rem; }
      .content p { margin: 0 0 1rem; }
      .content ul, .content ol { margin: 0 0 1rem; padding-left: 1.5rem; }
      .content li { margin-bottom: 0.4rem; }
      .content a { color: #FF6A03; font-weight: 500; text-decoration: none; }
      .content a:hover { text-decoration: underline; }
      .content blockquote { margin: 1.25rem 0; padding-left: 1rem; border-left: 4px solid #FF6A03; font-style: italic; color: #334155; }
      .content code { padding: 0.125rem 0.375rem; border-radius: 0.25rem; background: #f1f5f9; color: #012A7A; font-size: 0.85em; }
      .content hr { margin: 1.5rem 0; border: 0; border-top: 1px solid #e2e8f0; }
    </style>
  </head>
  <body>
    <article>
      <header>
        <span style="font-size: 0.75rem; text-transform: uppercase; font-weight: 700; color: #FF6A03;">${escapeHtml(articleCategory)}</span>
        <h1>${escapeHtml(articleTitle)}</h1>
        <div class="meta">
          <span>By ${escapeHtml(authorName)}</span> | 
          <time datetime="${publishedIso}">Published ${new Date(publishedIso).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' })}</time>
        </div>
        <p class="excerpt">${escapeHtml(articleExcerpt)}</p>
      </header>
      <div class="content">
${renderMarkdownToHtml(blog.content)}
      </div>
    </article>
  </body>
</html>`;

      res.header('Content-Type', 'text/html; charset=utf-8');
      res.header('Cache-Control', 'public, max-age=60, s-maxage=300, stale-while-revalidate=60');
      return res.status(200).send(html);
    } catch (err) {
      logger.error('Error rendering blog page for SEO', { error: err.message });
      next(err);
    }
  },

  /**
   * Detects whether incoming request User-Agent is a search bot or social preview crawler.
   */
  isCrawler(userAgent = '') {
    return BOT_UA_REGEX.test(userAgent);
  },
};

export default renderController;
