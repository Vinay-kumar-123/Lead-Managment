import mongoose from 'mongoose';
import Blog from '../models/Blog.js';
import Provider from '../models/Provider.js';
import ProviderService from '../models/ProviderService.js';
import env from '../config/env.js';
import logger from '../utils/logger.js';
import categoryService, { CANONICAL_MAIN_CATEGORIES } from '../services/categoryService.js';
import { searchPublicProviders } from '../services/providerSearchService.js';
import {
  PUBLIC_PROVIDER_PROJECTION,
  PUBLIC_PROVIDER_SERVICE_ALLOWED_FIELDS,
  applyPublicProjection,
  toPublicProviderDto,
} from '../utils/publicProviderDto.js';
import {
  evaluateProviderFilterRequest,
  buildProviderListingSeo,
} from '../utils/providerFilterUrl.js';
import seoRenderService, {
  normalizeRouteKey,
  SeoRenderUnavailableError,
} from '../services/seoRenderService.js';
import { SeoShellUnavailableError } from '../services/seoShellService.js';
import { escapeHtml } from '../utils/markdownRenderer.js';

function sendUnavailableHtml(res, message = 'Page temporarily unavailable. Please retry shortly.') {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  return res.status(503).send(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Service Temporarily Unavailable — Dealsathi</title>
  <meta name="robots" content="noindex, nofollow" />
</head>
<body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;padding:48px 20px;text-align:center;color:#0f172a;">
  <h1 style="color:#012A7A;margin-bottom:12px;">Temporarily Unavailable</h1>
  <p style="color:#475569;max-width:520px;margin:0 auto 24px;">${escapeHtml(message)}</p>
  <a href="/" style="color:#FF6A03;font-weight:600;text-decoration:none;">Return to Dealsathi Home</a>
</body>
</html>`);
}

function parseRouteParts(req) {
  const original = String(req.originalUrl || req.url || '/');
  const qIdx = original.indexOf('?');
  const pathname = qIdx === -1 ? original : original.slice(0, qIdx);
  const search = qIdx === -1 ? '' : original.slice(qIdx);
  return {
    pathname,
    search,
    routeKey: normalizeRouteKey(pathname, search),
  };
}

function sendSsrHtml(res, { statusCode = 200, html, cacheControl, xRobotsTag = null }) {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', cacheControl);
  if (xRobotsTag) {
    res.setHeader('X-Robots-Tag', xRobotsTag);
  }
  return res.status(statusCode).send(html);
}

function redirectToCanonicalPath(res, canonicalPath, search = '') {
  res.setHeader('Cache-Control', 'public, max-age=300');
  return res.redirect(301, `${canonicalPath}${search}`);
}

function handleSsrError(res, next, err, routeLabel) {
  if (
    err instanceof SeoShellUnavailableError ||
    err instanceof SeoRenderUnavailableError ||
    err?.statusCode === 503
  ) {
    logger.warn(`SSR unavailable on ${routeLabel}`, { error: err.message });
    return sendUnavailableHtml(res, 'We are refreshing this page. Please retry in a moment.');
  }
  logger.error(`Unexpected SSR failure on ${routeLabel}`, { error: err?.message });
  return next(err);
}

function ensureDbConnected(res, routeLabel) {
  if (mongoose.connection.readyState !== 1) {
    logger.warn(`SSR blocked because MongoDB is disconnected (${routeLabel})`);
    sendUnavailableHtml(res, 'Live directory data is temporarily unavailable. Please retry shortly.');
    return false;
  }
  return true;
}

async function loadPublicCategoriesOr503(res, routeLabel) {
  try {
    return await categoryService.getPublicCategories({ readOnly: true });
  } catch (dbErr) {
    logger.error(`SSR failed loading categories (${routeLabel})`, { error: dbErr.message });
    sendUnavailableHtml(res, 'Marketplace categories are temporarily unavailable. Please retry shortly.');
    return null;
  }
}

const INDEXABLE_CACHE_CONTROL = 'public, max-age=60, s-maxage=300, stale-while-revalidate=60';
const EXCLUDED_NOT_FOUND_PREFIXES = /^\/(?:api|uploads|assets|render|seo-probe|admin|provider)(?:\/|$)/i;
const EXCLUDED_NOT_FOUND_EXACT = new Set([
  '/health',
  '/sitemap.xml',
  '/robots.txt',
  '/favicon.ico',
]);
const EXCLUDED_NON_HTML_EXT =
  /\.(?:json|js|mjs|cjs|css|map|png|jpe?g|gif|webp|avif|svg|ico|woff2?|ttf|eot|pdf|xml|txt|zip)$/i;
const REACT_STATIC_ONLY_PATHS = new Set([
  '/',
  '/get-quote',
  '/become-a-partner',
  '/about',
  '/contact',
  '/privacy-policy',
  '/terms',
]);

/**
 * Determine whether an unmatched request is a browser/crawler HTML GET/HEAD navigation
 * rather than an API, portal, or static-asset request (which must retain JSON 404).
 */
export function shouldRenderHtmlNotFound(req) {
  if (!req || (req.method !== 'GET' && req.method !== 'HEAD')) {
    return false;
  }

  const { pathname } = parseRouteParts(req);
  const normalizedPath = normalizeRouteKey(pathname, '');

  if (EXCLUDED_NOT_FOUND_EXACT.has(normalizedPath.toLowerCase())) {
    return false;
  }
  if (EXCLUDED_NOT_FOUND_PREFIXES.test(normalizedPath)) {
    return false;
  }
  if (EXCLUDED_NON_HTML_EXT.test(normalizedPath)) {
    return false;
  }
  if (req.xhr) {
    return false;
  }

  const accept = String(req.headers?.accept || '').toLowerCase();
  const explicitNonHtml =
    /\b(?:application\/json|application\/problem\+json|text\/plain|application\/xml|text\/xml)\b/i.test(
      accept
    ) && !/\b(?:text\/html|application\/xhtml\+xml)\b/i.test(accept);
  if (explicitNonHtml) {
    return false;
  }

  return true;
}

export const seoPageController = {
  /**
   * GET /blog
   */
  async renderBlogList(req, res, next) {
    const { pathname, search, routeKey } = parseRouteParts(req);
    try {
      if (!ensureDbConnected(res, routeKey)) return;

      const rawPage = req.query.page !== undefined ? String(req.query.page).trim() : '';
      let page = 1;
      let isInvalidPage = false;
      if (rawPage !== '') {
        if (!/^\d+$/.test(rawPage)) {
          isInvalidPage = true;
        } else {
          page = parseInt(rawPage, 10);
          if (!Number.isSafeInteger(page) || page < 1 || page > 1000) {
            isInvalidPage = true;
          }
        }
      }

      const isExplicitPageOne = !isInvalidPage && rawPage !== '' && page === 1;
      if (pathname !== '/blog' || isExplicitPageOne) {
        let nextSearch = search;
        if (isExplicitPageOne && search) {
          const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
          params.delete('page');
          const nextQs = params.toString();
          nextSearch = nextQs ? `?${nextQs}` : '';
        }
        return redirectToCanonicalPath(res, '/blog', nextSearch);
      }

      const category = String(req.query.category || '').trim();
      const searchQuery = String(req.query.search || '').trim();
      const limit = 10;
      const categories = await loadPublicCategoriesOr503(res, routeKey);
      if (!categories) return;
      const year = new Date().getUTCFullYear();

      if (isInvalidPage) {
        const rendered = await seoRenderService.renderPage({
          routeKey,
          ssrData: {
            route: routeKey,
            year,
            categories,
            page: {
              type: 'blog_list',
              status: 'not_found',
              blogs: [],
              categories: [],
              pagination: { page: 1, limit, total: 0, pages: 1 },
            },
          },
        });
        return sendSsrHtml(res, {
          statusCode: 404,
          html: rendered.html,
          cacheControl: 'no-store',
          xRobotsTag: 'noindex, nofollow',
        });
      }

      const query = { status: 'published', isDeleted: { $ne: true } };
      if (category) {
        query.category = { $regex: new RegExp(`^${category.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') };
      }
      if (searchQuery) {
        const cleanSearch = searchQuery.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        query.$or = [
          { title: { $regex: cleanSearch, $options: 'i' } },
          { excerpt: { $regex: cleanSearch, $options: 'i' } },
          { tags: { $regex: cleanSearch, $options: 'i' } },
        ];
      }

      let articles = [];
      let total = 0;
      let blogCategories = [];
      try {
        [articles, total, blogCategories] = await Promise.all([
          Blog.find(query)
            .select('-content -deletedAt -deletedBy -deleteReason -__v')
            .sort({ publishedAt: -1, _id: -1 })
            .skip((page - 1) * limit)
            .limit(limit)
            .lean(),
          Blog.countDocuments(query),
          Blog.distinct('category', { status: 'published', isDeleted: { $ne: true } }),
        ]);
      } catch (dbErr) {
        logger.error('SSR blog list DB query failed', { routeKey, error: dbErr.message });
        return sendUnavailableHtml(res);
      }

      const pages = Math.ceil(total / limit) || 1;
      const outOfRange = page > 1 && page > pages;
      const status = outOfRange ? 'not_found' : 'success';

      const rendered = await seoRenderService.renderPage({
        routeKey,
        ssrData: {
          route: routeKey,
          year,
          categories,
          page: {
            type: 'blog_list',
            status,
            blogs: outOfRange ? [] : articles,
            categories: (blogCategories || []).filter(Boolean),
            pagination: { page, limit, total, pages },
          },
        },
      });

      const isIndexable = !outOfRange && !category && !searchQuery && articles.length > 0;
      return sendSsrHtml(res, {
        statusCode: outOfRange ? 404 : 200,
        html: rendered.html,
        cacheControl: isIndexable ? INDEXABLE_CACHE_CONTROL : 'no-store',
        xRobotsTag: outOfRange ? 'noindex, nofollow' : null,
      });
    } catch (err) {
      return handleSsrError(res, next, err, routeKey);
    }
  },

  /**
   * GET /blog/:slug
   */
  async renderBlogDetail(req, res, next) {
    const { pathname, search, routeKey } = parseRouteParts(req);
    const rawSlug = String(req.params.slug || '').trim();
    const cleanSlug = rawSlug.toLowerCase();
    try {
      if (!ensureDbConnected(res, routeKey)) return;

      let blog = null;
      try {
        blog = await Blog.findOne({
          slug: cleanSlug,
          status: 'published',
          isDeleted: { $ne: true },
        })
          .select('-deletedAt -deletedBy -deleteReason -__v')
          .lean();
      } catch (dbErr) {
        logger.error('SSR blog detail DB query failed', { slug: cleanSlug, error: dbErr.message });
        return sendUnavailableHtml(res);
      }

      const categories = await loadPublicCategoriesOr503(res, routeKey);
      if (!categories) return;
      const year = new Date().getUTCFullYear();

      if (!blog) {
        const rendered404 = await seoRenderService.renderPage({
          routeKey,
          ssrData: {
            route: routeKey,
            year,
            categories,
            page: {
              type: 'blog_detail',
              slug: cleanSlug,
              status: 'not_found',
              article: null,
            },
          },
        });
        return sendSsrHtml(res, {
          statusCode: 404,
          html: rendered404.html,
          cacheControl: 'no-store',
          xRobotsTag: 'noindex, nofollow',
        });
      }

      const canonicalBlogPath = `/blog/${blog.slug}`;
      if (pathname !== canonicalBlogPath) {
        return redirectToCanonicalPath(res, canonicalBlogPath, search);
      }

      let relatedArticles = [];
      try {
        relatedArticles = await Blog.find({
          category: blog.category,
          slug: { $ne: blog.slug },
          status: 'published',
          isDeleted: { $ne: true },
        })
          .select('title slug excerpt coverImage readingTimeMinutes publishedAt category')
          .limit(3)
          .lean();
      } catch {
        relatedArticles = [];
      }

      const rendered = await seoRenderService.renderPage({
        routeKey,
        ssrData: {
          route: routeKey,
          year,
          categories,
          page: {
            type: 'blog_detail',
            slug: blog.slug,
            status: 'success',
            article: { ...blog, relatedArticles },
          },
        },
      });

      return sendSsrHtml(res, {
        statusCode: 200,
        html: rendered.html,
        cacheControl: INDEXABLE_CACHE_CONTROL,
      });
    } catch (err) {
      return handleSsrError(res, next, err, routeKey);
    }
  },

  /**
   * GET /providers
   */
  async renderProvidersList(req, res, next) {
    const { routeKey } = parseRouteParts(req);
    try {
      if (!ensureDbConnected(res, routeKey)) return;

      const categories = await loadPublicCategoriesOr503(res, routeKey);
      if (!categories) return;
      const evaluation = evaluateProviderFilterRequest({
        originalUrl: req.originalUrl,
        query: req.query,
        categories,
        siteUrl: env.siteUrl,
      });

      if (evaluation.action === 'redirect') {
        res.setHeader('Cache-Control', 'public, max-age=300');
        return res.redirect(301, evaluation.location);
      }

      const year = new Date().getUTCFullYear();
      if (evaluation.action === 'not_found') {
        const rendered404 = await seoRenderService.renderPage({
          routeKey,
          ssrData: {
            route: routeKey,
            year,
            categories,
            page: {
              type: 'providers_list',
              status: 'not_found',
              providers: [],
              total: 0,
              totalPages: 1,
              meta: null,
              seo: {
                title: 'Listing Page Not Found — Dealsathi',
                description:
                  'The requested provider listing page or filter combination was not found on Dealsathi.',
                canonical: null,
                robots: 'noindex, nofollow',
              },
            },
          },
        });
        return sendSsrHtml(res, {
          statusCode: 404,
          html: rendered404.html,
          cacheControl: 'no-store',
          xRobotsTag: 'noindex, nofollow',
        });
      }

      let searchResult;
      try {
        searchResult = await searchPublicProviders({
          category: evaluation.filters.category,
          subcategory: evaluation.filters.subcategory,
          location: evaluation.filters.city,
          search: evaluation.filters.search,
          sort: evaluation.filters.sort,
          strictLocation: evaluation.filters.strictLocation,
          page: evaluation.filters.page,
          limit: 12,
        });
      } catch (dbErr) {
        logger.error('SSR providers search failed', { routeKey, error: dbErr.message });
        return sendUnavailableHtml(res);
      }

      const seo = buildProviderListingSeo({
        evaluation,
        totalCount: searchResult.total,
        totalPages: searchResult.totalPages,
        searchMeta: searchResult.meta,
      });

      const rendered = await seoRenderService.renderPage({
        routeKey,
        ssrData: {
          route: routeKey,
          year,
          categories,
          page: {
            type: 'providers_list',
            status: seo.isNotFound ? 'not_found' : 'success',
            providers: seo.isNotFound ? [] : searchResult.providers,
            total: seo.isNotFound ? 0 : searchResult.total,
            totalPages: searchResult.totalPages,
            meta: searchResult.meta,
            seo,
          },
        },
      });

      return sendSsrHtml(res, {
        statusCode: seo.statusCode,
        html: rendered.html,
        cacheControl: seo.indexable ? INDEXABLE_CACHE_CONTROL : 'no-store',
        xRobotsTag: seo.statusCode === 404 ? 'noindex, nofollow' : null,
      });
    } catch (err) {
      return handleSsrError(res, next, err, routeKey);
    }
  },

  /**
   * GET /providers/:slug
   */
  async renderProviderDetail(req, res, next) {
    const { pathname, search, routeKey } = parseRouteParts(req);
    const rawSlug = String(req.params.slug || '').trim();
    const cleanSlug = rawSlug.toLowerCase();
    try {
      if (!ensureDbConnected(res, routeKey)) return;

      let provider = null;
      let approvedServices = [];
      try {
        const query = Provider.findOne({
          slug: cleanSlug,
          isDeleted: { $ne: true },
          verificationStatus: 'VERIFIED',
          publicationStatus: 'PUBLISHED',
        });
        applyPublicProjection(query, PUBLIC_PROVIDER_PROJECTION);
        provider = await query.lean();

        if (provider && provider._id) {
          const svcQuery = ProviderService.find({
            providerId: provider._id,
            isDeleted: { $ne: true },
            isActive: true,
            approvalStatus: 'APPROVED',
            publicationStatus: 'PUBLISHED',
          })
            .sort({ createdAt: -1 })
            .limit(50);
          applyPublicProjection(svcQuery, PUBLIC_PROVIDER_SERVICE_ALLOWED_FIELDS.join(' '));
          approvedServices = await svcQuery.lean();
        }
      } catch (dbErr) {
        logger.error('SSR provider detail DB query failed', { slug: cleanSlug, error: dbErr.message });
        return sendUnavailableHtml(res);
      }

      const categories = await loadPublicCategoriesOr503(res, routeKey);
      if (!categories) return;
      const year = new Date().getUTCFullYear();

      if (!provider) {
        const rendered404 = await seoRenderService.renderPage({
          routeKey,
          ssrData: {
            route: routeKey,
            year,
            categories,
            page: {
              type: 'provider_detail',
              slug: cleanSlug,
              status: 'not_found',
              provider: null,
            },
          },
        });
        return sendSsrHtml(res, {
          statusCode: 404,
          html: rendered404.html,
          cacheControl: 'no-store',
          xRobotsTag: 'noindex, nofollow',
        });
      }

      const publicProvider = toPublicProviderDto(provider, { approvedServices });

      const canonicalProviderPath = `/providers/${publicProvider.slug}`;
      if (pathname !== canonicalProviderPath) {
        return redirectToCanonicalPath(res, canonicalProviderPath, search);
      }

      const rendered = await seoRenderService.renderPage({
        routeKey,
        ssrData: {
          route: routeKey,
          year,
          categories,
          page: {
            type: 'provider_detail',
            slug: publicProvider.slug,
            status: 'success',
            provider: publicProvider,
          },
        },
      });

      return sendSsrHtml(res, {
        statusCode: 200,
        html: rendered.html,
        cacheControl: publicProvider.isDevSample ? 'no-store' : INDEXABLE_CACHE_CONTROL,
      });
    } catch (err) {
      return handleSsrError(res, next, err, routeKey);
    }
  },

  /**
   * GET /categories
   */
  async renderCategoriesList(req, res, next) {
    const { pathname, search, routeKey } = parseRouteParts(req);
    try {
      if (!ensureDbConnected(res, routeKey)) return;

      if (pathname !== '/categories') {
        return redirectToCanonicalPath(res, '/categories', search);
      }

      const categories = await loadPublicCategoriesOr503(res, routeKey);
      if (!categories) return;
      const year = new Date().getUTCFullYear();

      const rendered = await seoRenderService.renderPage({
        routeKey,
        ssrData: {
          route: routeKey,
          year,
          categories,
          page: {
            type: 'categories_list',
            status: 'success',
          },
        },
      });

      return sendSsrHtml(res, {
        statusCode: 200,
        html: rendered.html,
        cacheControl: search ? 'no-store' : INDEXABLE_CACHE_CONTROL,
      });
    } catch (err) {
      return handleSsrError(res, next, err, routeKey);
    }
  },

  /**
   * GET /categories/:slug
   */
  async renderCategoryDetail(req, res, next) {
    const { pathname, search, routeKey } = parseRouteParts(req);
    const rawSlug = String(req.params.slug || '').trim();
    const cleanSlug = rawSlug.toLowerCase();
    try {
      if (!ensureDbConnected(res, routeKey)) return;

      const categories = await loadPublicCategoriesOr503(res, routeKey);
      if (!categories) return;
      const category = categories.find((c) => c.slug === cleanSlug) || null;
      const year = new Date().getUTCFullYear();

      if (!category) {
        const rendered404 = await seoRenderService.renderPage({
          routeKey,
          ssrData: {
            route: routeKey,
            year,
            categories,
            page: {
              type: 'category_detail',
              slug: cleanSlug,
              status: 'not_found',
              category: null,
              providers: [],
            },
          },
        });
        return sendSsrHtml(res, {
          statusCode: 404,
          html: rendered404.html,
          cacheControl: 'no-store',
          xRobotsTag: 'noindex, nofollow',
        });
      }

      const canonicalCategoryPath = `/categories/${category.slug}`;
      if (pathname !== canonicalCategoryPath) {
        return redirectToCanonicalPath(res, canonicalCategoryPath, search);
      }

      let rawProviders = [];
      try {
        const query = Provider.find({
          categorySlug: category.slug,
          isDeleted: { $ne: true },
          verificationStatus: 'VERIFIED',
          publicationStatus: 'PUBLISHED',
          isDevSample: { $ne: true },
        })
          .sort({ publishedAt: -1 })
          .limit(12);
        applyPublicProjection(query, PUBLIC_PROVIDER_PROJECTION);
        rawProviders = await query.lean();
      } catch (dbErr) {
        logger.error('SSR category providers query failed', { slug: cleanSlug, error: dbErr.message });
        return sendUnavailableHtml(res);
      }

      const publicProviders = rawProviders.map((p) => toPublicProviderDto(p)).filter(Boolean);

      const rendered = await seoRenderService.renderPage({
        routeKey,
        ssrData: {
          route: routeKey,
          year,
          categories,
          page: {
            type: 'category_detail',
            slug: category.slug,
            status: 'success',
            category,
            providers: publicProviders,
          },
        },
      });

      return sendSsrHtml(res, {
        statusCode: 200,
        html: rendered.html,
        cacheControl: search ? 'no-store' : INDEXABLE_CACHE_CONTROL,
      });
    } catch (err) {
      return handleSsrError(res, next, err, routeKey);
    }
  },

  /**
   * GET /services
   */
  async renderServicesList(req, res, next) {
    const { pathname, search, routeKey } = parseRouteParts(req);
    try {
      if (!ensureDbConnected(res, routeKey)) return;

      if (pathname !== '/services') {
        return redirectToCanonicalPath(res, '/services', search);
      }

      const categories = await loadPublicCategoriesOr503(res, routeKey);
      if (!categories) return;
      const services = seoRenderService.getCuratedServices();
      const year = new Date().getUTCFullYear();

      const rendered = await seoRenderService.renderPage({
        routeKey,
        ssrData: {
          route: routeKey,
          year,
          categories,
          page: {
            type: 'services_list',
            status: 'success',
            services,
          },
        },
      });

      return sendSsrHtml(res, {
        statusCode: 200,
        html: rendered.html,
        cacheControl: search ? 'no-store' : INDEXABLE_CACHE_CONTROL,
      });
    } catch (err) {
      return handleSsrError(res, next, err, routeKey);
    }
  },

  /**
   * GET /services/:slug
   */
  async renderServiceDetail(req, res, next) {
    const { pathname, search, routeKey } = parseRouteParts(req);
    const rawSlug = String(req.params.slug || '').trim();
    const cleanSlug = rawSlug.toLowerCase();
    try {
      if (!ensureDbConnected(res, routeKey)) return;

      const categories = await loadPublicCategoriesOr503(res, routeKey);
      if (!categories) return;
      const service = seoRenderService.getCuratedServiceBySlug(cleanSlug);
      const year = new Date().getUTCFullYear();

      if (!service) {
        const rendered404 = await seoRenderService.renderPage({
          routeKey,
          ssrData: {
            route: routeKey,
            year,
            categories,
            page: {
              type: 'service_detail',
              slug: cleanSlug,
              status: 'not_found',
              service: null,
              providers: [],
            },
          },
        });
        return sendSsrHtml(res, {
          statusCode: 404,
          html: rendered404.html,
          cacheControl: 'no-store',
          xRobotsTag: 'noindex, nofollow',
        });
      }

      const canonicalServicePath = `/services/${service.slug}`;
      if (pathname !== canonicalServicePath) {
        return redirectToCanonicalPath(res, canonicalServicePath, search);
      }

      let providers = [];
      try {
        const searchRes = await searchPublicProviders({
          category: service.categorySlug,
          search: service.name,
          limit: 6,
        });
        providers = (searchRes?.providers || []).filter((p) => !p.isDevSample);
      } catch (dbErr) {
        logger.error('SSR service detail providers search failed', {
          slug: cleanSlug,
          error: dbErr.message,
        });
        return sendUnavailableHtml(res);
      }

      const rendered = await seoRenderService.renderPage({
        routeKey,
        ssrData: {
          route: routeKey,
          year,
          categories,
          page: {
            type: 'service_detail',
            slug: service.slug,
            status: 'success',
            service,
            providers,
          },
        },
      });

      return sendSsrHtml(res, {
        statusCode: 200,
        html: rendered.html,
        cacheControl: search ? 'no-store' : INDEXABLE_CACHE_CONTROL,
      });
    } catch (err) {
      return handleSsrError(res, next, err, routeKey);
    }
  },

  /**
   * Unmatched non-API browser GET fallback -> SSR NotFoundPage with true HTTP 404.
   */
  async renderNotFound(req, res, next) {
    const { pathname, routeKey } = parseRouteParts(req);
    try {
      let categories = CANONICAL_MAIN_CATEGORIES;
      try {
        categories = await categoryService.getPublicCategories({ readOnly: true });
      } catch (dbErr) {
        logger.warn(`SSR 404 failed loading categories (${routeKey}); using canonical fallback`, {
          error: dbErr.message,
        });
      }

      const normalizedPath = normalizeRouteKey(pathname, '');
      let validUri = true;
      try {
        decodeURI(normalizedPath);
      } catch {
        validUri = false;
      }

      // Guard React frontend-only static routes hit directly on backend so they never emit 200-page canonicals on 404.
      const safeRouteKey =
        !validUri || REACT_STATIC_ONLY_PATHS.has(normalizedPath.toLowerCase()) ? '/404' : routeKey;

      const year = new Date().getUTCFullYear();
      const rendered = await seoRenderService.renderPage({
        routeKey: safeRouteKey,
        ssrData: {
          route: safeRouteKey,
          year,
          categories,
          page: {
            type: 'not_found',
            status: 'not_found',
          },
        },
      });

      return sendSsrHtml(res, {
        statusCode: 404,
        html: rendered.html,
        cacheControl: 'no-store',
        xRobotsTag: 'noindex, nofollow',
      });
    } catch (err) {
      return handleSsrError(res, next, err, routeKey);
    }
  },

  renderNotFoundIfBrowserHtml(req, res, next) {
    if (!shouldRenderHtmlNotFound(req)) {
      return next();
    }
    return seoPageController.renderNotFound(req, res, next);
  },
};

export default seoPageController;
