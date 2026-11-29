import mongoose from 'mongoose';
import Blog from '../models/Blog.js';
import Provider from '../models/Provider.js';
import ProviderService from '../models/ProviderService.js';
import env from '../config/env.js';
import logger from '../utils/logger.js';
import categoryService from '../services/categoryService.js';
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

function sendSsrHtml(res, { statusCode = 200, html, cacheControl }) {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', cacheControl);
  return res.status(statusCode).send(html);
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

export const seoPageController = {
  /**
   * GET /blog
   */
  async renderBlogList(req, res, next) {
    const { routeKey } = parseRouteParts(req);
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

      const category = String(req.query.category || '').trim();
      const search = String(req.query.search || '').trim();
      const limit = 9;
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
        return sendSsrHtml(res, { statusCode: 404, html: rendered.html, cacheControl: 'no-store' });
      }

      const query = { status: 'published', isDeleted: { $ne: true } };
      if (category) {
        query.category = { $regex: new RegExp(`^${category.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') };
      }
      if (search) {
        const cleanSearch = search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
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
            .sort({ publishedAt: -1 })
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

      const isIndexable = !outOfRange && !category && !search && articles.length > 0;
      return sendSsrHtml(res, {
        statusCode: outOfRange ? 404 : 200,
        html: rendered.html,
        cacheControl: isIndexable ? INDEXABLE_CACHE_CONTROL : 'no-store',
      });
    } catch (err) {
      return handleSsrError(res, next, err, routeKey);
    }
  },

  /**
   * GET /blog/:slug
   */
  async renderBlogDetail(req, res, next) {
    const { routeKey } = parseRouteParts(req);
    const cleanSlug = String(req.params.slug || '').toLowerCase().trim();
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
        });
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
      });
    } catch (err) {
      return handleSsrError(res, next, err, routeKey);
    }
  },

  /**
   * GET /providers/:slug
   */
  async renderProviderDetail(req, res, next) {
    const { routeKey } = parseRouteParts(req);
    const cleanSlug = String(req.params.slug || '').toLowerCase().trim();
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
        });
      }

      const publicProvider = toPublicProviderDto(provider, { approvedServices });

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
    const { routeKey } = parseRouteParts(req);
    try {
      if (!ensureDbConnected(res, routeKey)) return;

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
        cacheControl: INDEXABLE_CACHE_CONTROL,
      });
    } catch (err) {
      return handleSsrError(res, next, err, routeKey);
    }
  },

  /**
   * GET /categories/:slug
   */
  async renderCategoryDetail(req, res, next) {
    const { routeKey } = parseRouteParts(req);
    const cleanSlug = String(req.params.slug || '').toLowerCase().trim();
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
        });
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
        cacheControl: INDEXABLE_CACHE_CONTROL,
      });
    } catch (err) {
      return handleSsrError(res, next, err, routeKey);
    }
  },

  /**
   * GET /services
   */
  async renderServicesList(req, res, next) {
    const { routeKey } = parseRouteParts(req);
    try {
      if (!ensureDbConnected(res, routeKey)) return;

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
        cacheControl: INDEXABLE_CACHE_CONTROL,
      });
    } catch (err) {
      return handleSsrError(res, next, err, routeKey);
    }
  },

  /**
   * GET /services/:slug
   */
  async renderServiceDetail(req, res, next) {
    const { routeKey } = parseRouteParts(req);
    const cleanSlug = String(req.params.slug || '').toLowerCase().trim();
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
        });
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
        cacheControl: INDEXABLE_CACHE_CONTROL,
      });
    } catch (err) {
      return handleSsrError(res, next, err, routeKey);
    }
  },
};

export default seoPageController;
