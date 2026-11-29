import React, { useState, useEffect, useRef } from 'react';
import { useParams, Link } from 'react-router-dom';
import { usePageMeta } from '../../hooks/usePageMeta.js';
import { useCategories } from '../../hooks/useCategories.js';
import { usePageSsr } from '../../context/SsrDataContext.jsx';
import Breadcrumb from '../../components/common/Breadcrumb.jsx';
import Badge from '../../components/common/Badge.jsx';
import EmptyState from '../../components/common/EmptyState.jsx';
import blogService from '../../services/blogService.js';
import { getServiceBySlug } from '../../data/services.js';
import { renderMarkdownContent } from '../../utils/markdown.js';
import { buildBreadcrumbSchema, resolveAbsoluteImageUrl } from '../../utils/seo.js';
import {
  Clock,
  Calendar,
  Share2,
  ArrowRight,
  BookOpen,
  User,
  ShieldCheck,
  FileQuestion,
  AlertCircle,
  RotateCcw,
  ArrowLeft,
} from 'lucide-react';

function matchCanonicalCategory(categories, rawCategoryName) {
  const clean = String(rawCategoryName || '').trim().toLowerCase();
  if (!clean || !Array.isArray(categories)) return null;
  const cleanRoot = clean.replace(/\s+services$/i, '').trim();
  return (
    categories.find((cat) => {
      const catName = String(cat?.name || '').trim().toLowerCase();
      const catRoot = catName.replace(/\s+services$/i, '').trim();
      return catName === clean || catRoot === cleanRoot;
    }) || null
  );
}

export default function BlogDetailPage() {
  const { slug } = useParams();
  const normalizedSlug = String(slug || '').toLowerCase();
  const { categories } = useCategories();

  const { page: ssrPage, isMatched: ssrMatched } = usePageSsr(
    'blog_detail',
    (_data, page) => String(page.slug || '').toLowerCase() === normalizedSlug
  );
  const consumedSsrSlugRef = useRef(ssrMatched ? normalizedSlug : null);

  const [article, setArticle] = useState(() =>
    ssrMatched && ssrPage.status === 'success' ? ssrPage.article || null : null
  );
  const [status, setStatus] = useState(() => {
    if (!ssrMatched) return 'loading';
    if (ssrPage.status === 'not_found') return 'not_found';
    if (ssrPage.status === 'error') return 'error';
    return ssrPage.article ? 'success' : 'not_found';
  }); // 'loading' | 'success' | 'not_found' | 'error'
  const [retryNonce, setRetryNonce] = useState(0);
  const [copied, setCopied] = useState(false);

  const isLoading = status === 'loading';
  const notFound = status === 'not_found';
  const hasLoadError = status === 'error';

  // Normalize any legacy KONNEVIA strings in stored database article metadata
  const normalizeBrandText = (str) => (str ? String(str).replace(/\bKONNEVIA\b/gi, 'Dealsathi') : str);

  // Dynamic meta tags & Article + BreadcrumbList JSON-LD Structured Data
  const matchedCategory = article ? matchCanonicalCategory(categories, article.category) : null;
  const articleCanonical = article ? `https://dealsathi.in/blog/${article.slug}` : null;
  const resolvedArticleImage = resolveAbsoluteImageUrl(article?.coverImage);
  const articleHeadline = article ? normalizeBrandText(article.title) : '';
  const breadcrumbSchemaItems = article
    ? [
        { name: 'Blog & Guides', path: '/blog' },
        ...(matchedCategory
          ? [{ name: matchedCategory.name, path: `/categories/${matchedCategory.slug}` }]
          : []),
        { name: articleHeadline, path: `/blog/${article.slug}` },
      ]
    : [];
  const articleJsonLd = article
    ? [
        {
          '@context': 'https://schema.org',
          '@type': 'Article',
          headline: articleHeadline,
          description: normalizeBrandText(article.metaDescription || article.excerpt),
          image: resolvedArticleImage,
          datePublished: article.publishedAt ? new Date(article.publishedAt).toISOString() : undefined,
          dateModified: article.updatedAt
            ? new Date(article.updatedAt).toISOString()
            : article.publishedAt
            ? new Date(article.publishedAt).toISOString()
            : undefined,
          mainEntityOfPage: {
            '@type': 'WebPage',
            '@id': articleCanonical,
          },
          author: {
            '@type': 'Person',
            name: normalizeBrandText(article.author?.name || 'Dealsathi Editorial Team'),
            jobTitle: article.author?.role || 'Editorial Specialist',
          },
          publisher: {
            '@type': 'Organization',
            name: 'Dealsathi',
            url: 'https://dealsathi.in',
            logo: {
              '@type': 'ImageObject',
              url: 'https://dealsathi.in/dealsathi-logo.png',
            },
          },
          articleSection: article.category,
          keywords: Array.isArray(article.tags) ? article.tags.join(', ') : undefined,
        },
        buildBreadcrumbSchema(breadcrumbSchemaItems),
      ]
    : null;

  usePageMeta({
    title: article
      ? normalizeBrandText(article.metaTitle || article.title)
      : notFound
      ? 'Article Not Found'
      : hasLoadError
      ? 'Editorial Guide Temporarily Unavailable'
      : 'Editorial Guide',
    description: article
      ? normalizeBrandText(article.metaDescription || article.excerpt)
      : notFound
      ? 'The requested editorial article could not be found.'
      : 'Editorial guide and service checklist on Dealsathi.',
    canonical: articleCanonical,
    robots: notFound ? 'noindex, nofollow' : null,
    ogType: article ? 'article' : 'website',
    ogImage: resolvedArticleImage,
    article: article,
    jsonLd: articleJsonLd,
  });

  useEffect(() => {
    if (
      retryNonce === 0 &&
      consumedSsrSlugRef.current === normalizedSlug &&
      ssrMatched &&
      ssrPage
    ) {
      return;
    }
    consumedSsrSlugRef.current = null;

    const controller = new AbortController();
    let isMounted = true;

    setArticle(null);
    setStatus('loading');

    blogService
      .getBlogBySlug(slug, { signal: controller.signal })
      .then((res) => {
        if (!isMounted) return;
        if (res?.success && res?.data) {
          setArticle(res.data);
          setStatus('success');
        } else {
          setStatus('error');
        }
      })
      .catch((err) => {
        if (!isMounted || err?.name === 'AbortError' || controller.signal.aborted) {
          return;
        }
        // Only treat confirmed HTTP 404 responses as missing/noindex; temporary network/5xx errors remain retryable.
        if (err?.status === 404) {
          setStatus('not_found');
          return;
        }
        console.error('Error fetching blog detail:', err);
        setStatus('error');
      });

    return () => {
      isMounted = false;
      controller.abort();
    };
  }, [slug, normalizedSlug, retryNonce, ssrMatched, ssrPage]);

  const handleShare = () => {
    if (navigator.clipboard) {
      navigator.clipboard.writeText(window.location.href);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  if (isLoading) {
    return (
      <div className="min-h-[70vh] flex flex-col items-center justify-center py-20 px-4 bg-background">
        <div className="w-8 h-8 border-3 border-accent border-t-transparent rounded-full animate-spin mb-3" />
        <p className="text-sm text-text-muted">Loading article content...</p>
      </div>
    );
  }

  if (hasLoadError) {
    return (
      <div className="min-h-[70vh] flex items-center justify-center py-16 px-4 bg-background">
        <EmptyState
          icon={AlertCircle}
          headingAs="h1"
          title="Unable to Load Article Right Now"
          description="Our editorial service is taking longer than expected to respond. Please retry or browse the guide archive."
          actionLabel="Browse All Guides"
          actionHref="/blog"
          action={
            <button
              type="button"
              onClick={() => setRetryNonce((n) => n + 1)}
              className="btn-secondary text-sm py-2.5 px-5 inline-flex items-center gap-2"
            >
              <RotateCcw className="w-4 h-4" aria-hidden="true" />
              <span>Retry Loading Article</span>
            </button>
          }
        />
      </div>
    );
  }

  if (notFound || !article) {
    return (
      <div className="min-h-[70vh] flex items-center justify-center py-16 px-4 bg-background">
        <EmptyState
          icon={FileQuestion}
          headingAs="h1"
          title="Article Not Found"
          description={`We couldn't locate an editorial article matching "${slug}". It may have been archived or moved.`}
          actionLabel="Browse All Guides"
          actionHref="/blog"
        />
      </div>
    );
  }

  // Related service lookup if mapped
  const linkedService = article.relatedServiceSlug
    ? getServiceBySlug(article.relatedServiceSlug)
    : null;

  const renderFormattedContent = (rawText) => renderMarkdownContent(rawText);

  const publishedDateObj = article.publishedAt ? new Date(article.publishedAt) : null;
  const publishedIso =
    publishedDateObj && !Number.isNaN(publishedDateObj.getTime())
      ? publishedDateObj.toISOString()
      : null;
  const publishedDisplay = publishedDateObj && !Number.isNaN(publishedDateObj.getTime())
    ? publishedDateObj.toLocaleDateString('en-US', {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
        timeZone: 'UTC',
      })
    : null;

  const visibleBreadcrumbs = [
    { label: 'Blog & Guides', href: '/blog' },
    ...(matchedCategory
      ? [{ label: matchedCategory.name, href: `/categories/${matchedCategory.slug}` }]
      : []),
    { label: articleHeadline },
  ];

  return (
    <div className="bg-background min-h-screen">
      {/* Top Banner & Breadcrumb */}
      <div className="bg-white border-b border-border/80">
        <div className="container-max py-3 px-4 sm:px-6 lg:px-8">
          <Breadcrumb items={visibleBreadcrumbs} />
        </div>
      </div>

      <div className="container-max py-10 sm:py-14 px-4 sm:px-6 lg:px-8">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-10">
          {/* Main Article Content Column (8 cols) */}
          <article className="lg:col-span-8 bg-white p-6 sm:p-10 rounded-2xl border border-border/80 shadow-xs">
            {/* Header info */}
            <div className="mb-6">
              <div className="flex flex-wrap items-center gap-2 mb-3">
                <Badge variant="teal">{article.category}</Badge>
                {article.isDevSample && (
                  <span className="text-[11px] font-semibold bg-amber-50 text-amber-800 border border-amber-200 px-2 py-0.5 rounded-full">
                    Editorial Sample
                  </span>
                )}
              </div>

              <h1 className="text-2xl sm:text-4xl font-extrabold text-primary tracking-tight leading-tight mb-4">
                {normalizeBrandText(article.title)}
              </h1>

              <p className="text-text-muted text-base sm:text-lg leading-relaxed mb-6 font-medium">
                {normalizeBrandText(article.excerpt)}
              </p>

              {/* Author & Meta bar */}
              <div className="flex flex-wrap items-center justify-between gap-4 py-4 border-y border-border/60 text-xs text-text-muted">
                <div className="flex items-center gap-3">
                  <div className="w-9 h-9 rounded-full bg-accent-50 text-accent font-bold flex items-center justify-center">
                    <User className="w-4 h-4" />
                  </div>
                  <div>
                    <span className="font-bold text-primary block">
                      {normalizeBrandText(article.author?.name || 'Dealsathi Editorial Staff')}
                    </span>
                    <span className="text-[11px]">{article.author?.role || 'Domain Contributor'}</span>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-4">
                  {publishedIso && publishedDisplay && (
                    <span className="flex items-center gap-1">
                      <Calendar className="w-3.5 h-3.5 text-accent" aria-hidden="true" />
                      <time dateTime={publishedIso}>{publishedDisplay}</time>
                    </span>
                  )}
                  <span className="flex items-center gap-1">
                    <Clock className="w-3.5 h-3.5 text-accent" />
                    {article.readingTimeMinutes || 5} min read
                  </span>
                  <button
                    type="button"
                    onClick={handleShare}
                    className="flex items-center gap-1 text-xs font-semibold text-primary hover:text-accent transition-colors py-1 px-2.5 rounded bg-slate-50 border border-border"
                  >
                    <Share2 className="w-3.5 h-3.5" />
                    <span>{copied ? 'Link Copied!' : 'Share'}</span>
                  </button>
                </div>
              </div>
            </div>

            {/* Article Content Body */}
            <div className="prose-content my-8">
              {renderFormattedContent(article.content)}
            </div>

            {/* Tags Footer */}
            {article.tags && article.tags.length > 0 && (
              <div className="pt-6 border-t border-border/60">
                <span className="text-xs font-bold uppercase tracking-wider text-text-muted block mb-2">
                  Related Topics
                </span>
                <div className="flex flex-wrap gap-2">
                  {article.tags.map((tag, idx) => (
                    <span
                      key={idx}
                      className="text-xs font-medium bg-slate-100 text-text-primary px-3 py-1 rounded-full"
                    >
                      #{tag}
                    </span>
                  ))}
                </div>
              </div>
            )}
          </article>

          {/* Sidebar Column (4 cols) */}
          <aside className="lg:col-span-4 space-y-8">
            {/* Linked Service or Canonical Category Callout Box */}
            {linkedService ? (
              <div className="bg-slate-50 border border-border/80 rounded-2xl p-6 shadow-xs">
                <span className="text-xs font-bold uppercase tracking-wider text-accent mb-1.5 block">
                  Hire Related Experts
                </span>
                <h3 className="text-lg font-bold text-primary mb-2">
                  Need {linkedService.name}?
                </h3>
                <p className="text-xs text-text-muted leading-relaxed mb-4">
                  Connect with verified {linkedService.name} specialists vetted by our operations desk.
                </p>
                <div className="space-y-2">
                  <Link
                    to={`/services/${linkedService.slug}`}
                    className="btn-secondary w-full py-2 px-4 text-xs font-semibold flex items-center justify-center gap-1 text-center"
                  >
                    <span>View {linkedService.name} Details</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </Link>
                  {matchedCategory && (
                    <Link
                      to={`/categories/${matchedCategory.slug}`}
                      className="block w-full py-2 px-4 text-xs font-semibold text-primary hover:text-accent text-center transition-colors"
                    >
                      Explore {matchedCategory.name}
                    </Link>
                  )}
                  <Link
                    to={`/get-quote?service=${encodeURIComponent(linkedService.name)}&category=${encodeURIComponent(linkedService.categorySlug)}`}
                    className="btn-primary w-full py-2 px-4 text-xs font-semibold flex items-center justify-center gap-1 text-center shadow-xs"
                  >
                    <span>Request Free Quotes</span>
                  </Link>
                </div>
              </div>
            ) : matchedCategory ? (
              <div className="bg-slate-50 border border-border/80 rounded-2xl p-6 shadow-xs">
                <span className="text-xs font-bold uppercase tracking-wider text-accent mb-1.5 block">
                  Explore Vertical
                </span>
                <h3 className="text-lg font-bold text-primary mb-2">
                  {matchedCategory.name}
                </h3>
                <p className="text-xs text-text-muted leading-relaxed mb-4">
                  Explore verified service specialists or request a tailored project quote under {matchedCategory.name}.
                </p>
                <div className="space-y-2">
                  <Link
                    to={`/categories/${matchedCategory.slug}`}
                    className="btn-secondary w-full py-2 px-4 text-xs font-semibold flex items-center justify-center gap-1 text-center"
                  >
                    <span>Explore {matchedCategory.name}</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </Link>
                  <Link
                    to={`/providers?category=${encodeURIComponent(matchedCategory.slug)}`}
                    className="block w-full py-2 px-4 text-xs font-semibold text-primary hover:text-accent text-center transition-colors"
                  >
                    Browse Verified Providers
                  </Link>
                  <Link
                    to={`/get-quote?category=${encodeURIComponent(matchedCategory.slug)}`}
                    className="btn-primary w-full py-2 px-4 text-xs font-semibold flex items-center justify-center gap-1 text-center shadow-xs"
                  >
                    <span>Request Free Quotes</span>
                  </Link>
                </div>
              </div>
            ) : null}

            {/* Related Articles in same category */}
            {article.relatedArticles && article.relatedArticles.length > 0 && (
              <div className="bg-white border border-border/80 rounded-2xl p-6 shadow-xs">
                <h3 className="text-sm font-bold uppercase tracking-wider text-primary mb-4 flex items-center gap-1.5">
                  <BookOpen className="w-4 h-4 text-accent" />
                  <span>More in {article.category}</span>
                </h3>
                <div className="space-y-4">
                  {article.relatedArticles.map((rel) => (
                    <div key={rel.slug} className="group pb-3 border-b border-border/40 last:border-none last:pb-0">
                      <h4 className="text-xs sm:text-sm font-bold text-primary group-hover:text-accent transition-colors leading-snug mb-1">
                        <Link to={`/blog/${rel.slug}`}>{rel.title}</Link>
                      </h4>
                      <div className="flex items-center gap-2 text-[11px] text-text-muted">
                        <Clock className="w-3 h-3 text-accent" />
                        <span>{rel.readingTimeMinutes || 5} min read</span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Back to Guides Link */}
            <div className="text-center">
              <Link
                to="/blog"
                className="text-xs font-semibold text-accent hover:underline inline-flex items-center gap-1.5"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Return to All Guides</span>
              </Link>
            </div>
          </aside>
        </div>
      </div>
    </div>
  );
}
