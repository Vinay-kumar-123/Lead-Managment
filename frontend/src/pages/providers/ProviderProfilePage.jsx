import React, { useState, useEffect, useRef } from 'react';
import { useParams, Link } from 'react-router-dom';
import { usePageMeta } from '../../hooks/usePageMeta.js';
import { usePageSsr } from '../../context/SsrDataContext.jsx';
import Breadcrumb from '../../components/common/Breadcrumb.jsx';
import EmptyState from '../../components/common/EmptyState.jsx';
import Badge from '../../components/common/Badge.jsx';
import providerService from '../../services/providerService.js';
import { buildBreadcrumbSchema, buildLocalBusinessSchema } from '../../utils/seo.js';
import {
  MapPin,
  ShieldAlert,
  CheckCircle2,
  ArrowRight,
  UserX,
  Briefcase,
  Layers,
  ShieldCheck,
  Phone,
  AlertCircle,
  RotateCcw,
} from 'lucide-react';

export default function ProviderProfilePage() {
  const { slug } = useParams();
  const normalizedSlug = String(slug || '').toLowerCase();
  const { page: ssrPage, isMatched: ssrMatched } = usePageSsr(
    'provider_detail',
    (_data, page) => String(page.slug || '').toLowerCase() === normalizedSlug
  );
  const consumedSsrSlugRef = useRef(ssrMatched ? normalizedSlug : null);

  const [provider, setProvider] = useState(() =>
    ssrMatched && ssrPage.status === 'success' ? ssrPage.provider || null : null
  );
  const [status, setStatus] = useState(() => {
    if (!ssrMatched) return 'loading';
    if (ssrPage.status === 'not_found') return 'not_found';
    if (ssrPage.status === 'error') return 'error';
    return ssrPage.provider ? 'success' : 'not_found';
  }); // 'loading' | 'success' | 'not_found' | 'error'
  const [retryNonce, setRetryNonce] = useState(0);

  const isLoading = status === 'loading';
  const notFound = status === 'not_found';
  const hasLoadError = status === 'error';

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

    setProvider(null);
    setStatus('loading');

    providerService
      .getProviderBySlug(slug, { signal: controller.signal })
      .then((data) => {
        if (!isMounted) return;
        if (data) {
          setProvider(data);
          setStatus('success');
        } else {
          setStatus('error');
        }
      })
      .catch((err) => {
        if (!isMounted || err?.name === 'AbortError' || controller.signal.aborted) {
          return;
        }
        // Only treat confirmed HTTP 404 responses as missing/noindex; temporary failures remain retryable.
        if (err?.status === 404) {
          setStatus('not_found');
          return;
        }
        console.error('Error fetching provider profile:', err);
        setStatus('error');
      });

    return () => {
      isMounted = false;
      controller.abort();
    };
  }, [slug, normalizedSlug, retryNonce, ssrMatched, ssrPage]);

  const categoryDisplay = provider?.categoryName || provider?.category || 'Verified Service';
  const locationDisplay =
    provider?.location ||
    [provider?.city, provider?.state].filter(Boolean).join(', ') ||
    'India';

  const providerSchemas = provider
    ? [
        buildBreadcrumbSchema([
          { name: 'Providers', path: '/providers' },
          { name: provider.businessName, path: `/providers/${provider.slug}` },
        ]),
        buildLocalBusinessSchema(provider),
      ].filter(Boolean)
    : null;

  usePageMeta({
    title: provider
      ? provider.metaTitle || `${provider.businessName} — Dealsathi Partner Profile`
      : isLoading
      ? 'Loading Provider Profile — Dealsathi'
      : notFound
      ? 'Provider Not Found — Dealsathi'
      : 'Provider Profile Temporarily Unavailable — Dealsathi',
    description: provider
      ? provider.metaDescription ||
        provider.description ||
        `${provider.businessName} — Verified ${categoryDisplay} in ${locationDisplay} on Dealsathi.`
      : notFound
      ? 'The requested provider profile does not exist in the Dealsathi directory.'
      : 'Unable to load this provider profile right now. Please try again shortly.',
    canonical: provider ? `https://dealsathi.in/providers/${provider.slug}` : null,
    robots: notFound || provider?.isDevSample ? 'noindex, nofollow' : null,
    jsonLd: providerSchemas,
  });

  if (isLoading) {
    return (
      <div className="bg-background min-h-[70vh] flex flex-col items-center justify-center py-16 px-4">
        <div className="w-8 h-8 border-3 border-accent border-t-transparent rounded-full animate-spin mb-3" />
        <p className="text-xs text-text-muted">Loading verified provider profile...</p>
      </div>
    );
  }

  if (hasLoadError) {
    return (
      <div className="bg-background min-h-[70vh] flex items-center justify-center py-16 px-4">
        <EmptyState
          icon={AlertCircle}
          headingAs="h1"
          title="Unable to Load Provider Profile Right Now"
          description="Our directory service is taking longer than expected to respond. Please retry or browse other verified providers."
          actionLabel="View All Providers"
          actionHref="/providers"
          action={
            <button
              type="button"
              onClick={() => setRetryNonce((n) => n + 1)}
              className="btn-secondary text-sm py-2.5 px-5 inline-flex items-center gap-2"
            >
              <RotateCcw className="w-4 h-4" aria-hidden="true" />
              <span>Try Again</span>
            </button>
          }
        />
      </div>
    );
  }

  if (notFound || !provider) {
    return (
      <div className="bg-background min-h-[70vh] flex items-center justify-center py-16 px-4">
        <EmptyState
          icon={UserX}
          headingAs="h1"
          title="Provider Profile Not Found"
          description={`We couldn't find a service provider matching profile slug "${slug}".`}
          actionLabel="View All Providers"
          actionHref="/providers"
        />
      </div>
    );
  }

  // Safe initials generator for avatar placeholder
  const getInitials = (name) => {
    if (!name) return 'DS';
    return name
      .split(' ')
      .filter(Boolean)
      .slice(0, 2)
      .map((w) => w[0].toUpperCase())
      .join('');
  };

  const servicesList =
    (provider.servicesOffered && provider.servicesOffered.length > 0
      ? provider.servicesOffered
      : provider.services) || [];
  const isVerifiedProvider =
    provider.verificationStatus === 'verified' || provider.verificationStatus === 'VERIFIED';

  return (
    <div className="bg-background min-h-screen">
      {/* Top Banner & Breadcrumb */}
      <div className="bg-white border-b border-border/80">
        <div className="container-max py-3 px-4 sm:px-6 lg:px-8">
          <Breadcrumb
            items={[
              { label: 'Providers', href: '/providers' },
              { label: provider.businessName },
            ]}
          />
        </div>
      </div>

      {/* Header Profile Section */}
      <div className="bg-white border-b border-border/60 py-10 sm:py-14">
        <div className="container-max px-4 sm:px-6 lg:px-8">
          <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-8">
            <div className="flex items-start gap-5 sm:gap-6">
              {/* Profile Avatar */}
              <div
                className="w-16 h-16 sm:w-20 sm:h-20 rounded-2xl bg-primary text-white flex items-center justify-center font-extrabold text-xl sm:text-2xl flex-shrink-0 shadow-sm"
                aria-hidden="true"
              >
                {getInitials(provider.businessName)}
              </div>

              <div>
                <div className="flex flex-wrap items-center gap-2 mb-2">
                  <Badge variant="teal">{categoryDisplay}</Badge>

                  {provider.subcategory && (
                    <Badge variant="navy">{provider.subcategory}</Badge>
                  )}

                  {provider.isDevSample && (
                    <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-amber-50 text-amber-800 border border-amber-200">
                      <ShieldAlert className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Development Sample Profile</span>
                    </span>
                  )}

                  {isVerifiedProvider && (
                    <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-emerald-50 text-emerald-800 border border-emerald-200">
                      <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Manually Verified Partner</span>
                    </span>
                  )}
                </div>

                <h1 className="text-2xl sm:text-3xl lg:text-4xl font-extrabold text-primary tracking-tight leading-tight mb-2">
                  {provider.businessName}
                </h1>

                <p className="text-xs sm:text-sm text-text-muted flex items-center gap-1.5">
                  <MapPin className="w-4 h-4 text-accent flex-shrink-0" aria-hidden="true" />
                  <span>{locationDisplay}</span>
                </p>
              </div>
            </div>

            {/* Request Quote Action Box & Public Direct Call */}
            <div className="bg-slate-50/80 border border-border/80 rounded-2xl p-6 lg:w-88 flex-shrink-0 space-y-3">
              <div>
                <h2 className="text-base font-bold text-primary mb-1">
                  Connect with this Provider
                </h2>
                <p className="text-xs text-text-muted leading-relaxed">
                  Engage {provider.businessName} directly by phone or request a scoped project quote.
                </p>
              </div>

              {provider.contactNumber && (
                <div className="pt-2">
                  <span className="text-[10px] uppercase font-bold text-text-muted tracking-wider block mb-1">
                    Verified Public Contact
                  </span>
                  <a
                    href={`tel:${provider.contactNumber}`}
                    className="w-full py-2.5 px-4 bg-primary-50 hover:bg-primary-100 text-primary-800 border border-primary-200 rounded-xl text-sm font-bold flex items-center justify-center gap-2 transition-colors"
                  >
                    <Phone className="w-4 h-4 text-accent" />
                    <span>Call {provider.contactNumber}</span>
                  </a>
                </div>
              )}

              <Link
                to={`/get-quote?provider=${encodeURIComponent(provider.businessName)}&service=${encodeURIComponent(provider.mainService || provider.category || '')}`}
                className="btn-primary w-full py-2.5 px-5 text-xs sm:text-sm font-semibold flex items-center justify-center gap-2 shadow-xs text-center"
              >
                <span>Request Project Quote</span>
                <ArrowRight className="w-4 h-4" aria-hidden="true" />
              </Link>

              <p className="text-[11px] text-text-muted text-center flex items-center justify-center gap-1 pt-1">
                <ShieldCheck className="w-3.5 h-3.5 text-accent" aria-hidden="true" />
                Verified direct contracting
              </p>
            </div>
          </div>
        </div>
      </div>

      <div className="container-max py-10 sm:py-14 px-4 sm:px-6 lg:px-8">
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-8 sm:gap-10">
          {/* Main Column (2 cols) */}
          <div className="lg:col-span-2 space-y-10">
            {/* Development Notice if applicable */}
            {provider.isDevSample && (
              <div className="p-4 bg-amber-50/90 border border-amber-200/90 rounded-xl text-xs sm:text-sm text-amber-900 leading-relaxed flex items-start gap-3">
                <ShieldAlert className="w-5 h-5 text-amber-700 flex-shrink-0 mt-0.5" aria-hidden="true" />
                <div>
                  <strong>Notice regarding this profile:</strong> This record is a development placeholder demonstrating structure and verification workflow. In production, only genuine businesses with signed partnership agreements are published. Zero fake reviews or fabricated client feedback are permitted.
                </div>
              </div>
            )}

            {/* About / Business Description */}
            <section aria-labelledby="about-heading" className="bg-white p-6 sm:p-8 rounded-2xl border border-border/80 shadow-xs">
              <h2 id="about-heading" className="text-xl font-bold text-primary mb-4 flex items-center gap-2">
                <Briefcase className="w-5 h-5 text-accent" aria-hidden="true" />
                <span>About {provider.businessName}</span>
              </h2>
              <p className="text-text-muted text-sm sm:text-base leading-relaxed whitespace-pre-line">
                {provider.description}
              </p>
            </section>

            {/* Services Offered */}
            {servicesList.length > 0 && (
              <section aria-labelledby="services-offered-heading" className="bg-white p-6 sm:p-8 rounded-2xl border border-border/80 shadow-xs">
                <h2 id="services-offered-heading" className="text-xl font-bold text-primary mb-4 flex items-center gap-2">
                  <Layers className="w-5 h-5 text-accent" aria-hidden="true" />
                  <span>Specialized Services & Scope</span>
                </h2>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {servicesList.map((serviceName, idx) => (
                    <div
                      key={idx}
                      className="p-3.5 bg-slate-50/80 rounded-lg border border-border/60 text-xs sm:text-sm font-medium text-text-primary flex items-center gap-2.5"
                    >
                      <CheckCircle2 className="w-4 h-4 text-accent flex-shrink-0" aria-hidden="true" />
                      <span>{serviceName}</span>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {/* Approved Public Service Offerings */}
            {Array.isArray(provider.approvedServices) && provider.approvedServices.length > 0 && (
              <section
                aria-labelledby="approved-services-heading"
                className="bg-white p-6 sm:p-8 rounded-2xl border border-border/80 shadow-xs"
              >
                <h2
                  id="approved-services-heading"
                  className="text-xl font-bold text-primary mb-4 flex items-center gap-2"
                >
                  <Briefcase className="w-5 h-5 text-accent" aria-hidden="true" />
                  <span>Catalogued Service Packages</span>
                </h2>
                <div className="space-y-4">
                  {provider.approvedServices.map((svc, idx) => (
                    <div
                      key={svc._id || svc.slug || idx}
                      className="p-4 sm:p-5 rounded-xl border border-border/70 bg-slate-50/60"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2 mb-2">
                        <div>
                          <h3 className="text-base font-bold text-primary">{svc.title}</h3>
                          {(svc.category || svc.subcategory) && (
                            <p className="text-xs text-text-muted mt-0.5">
                              {[svc.category, svc.subcategory].filter(Boolean).join(' • ')}
                            </p>
                          )}
                        </div>
                        {svc.priceLabel && (
                          <span className="text-xs font-bold text-accent bg-accent-50 border border-accent-100 px-2.5 py-1 rounded">
                            {svc.priceLabel}
                          </span>
                        )}
                      </div>
                      {(svc.shortDescription || svc.description) && (
                        <p className="text-xs sm:text-sm text-text-muted leading-relaxed mb-3">
                          {svc.shortDescription || svc.description}
                        </p>
                      )}
                      {Array.isArray(svc.deliverables) && svc.deliverables.length > 0 && (
                        <ul className="flex flex-wrap gap-1.5 text-[11px] text-text-primary">
                          {svc.deliverables.slice(0, 6).map((item, dIdx) => (
                            <li
                              key={dIdx}
                              className="px-2 py-0.5 rounded bg-white border border-border/70"
                            >
                              {item}
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  ))}
                </div>
              </section>
            )}

            {/* Portfolio Section — only if genuine items exist */}
            {provider.portfolio && provider.portfolio.length > 0 ? (
              <section aria-labelledby="portfolio-heading" className="bg-white p-6 sm:p-8 rounded-2xl border border-border/80 shadow-xs">
                <h2 id="portfolio-heading" className="text-xl font-bold text-primary mb-4">
                  Verified Portfolio Works
                </h2>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  {provider.portfolio.map((item, idx) => (
                    <div key={idx} className="border border-border rounded-lg p-4">
                      <h3 className="font-semibold text-primary text-sm mb-1">{item.title}</h3>
                      <p className="text-xs text-text-muted">{item.description}</p>
                    </div>
                  ))}
                </div>
              </section>
            ) : null}
          </div>

          {/* Sidebar / Meta Details (1 col) */}
          <div className="space-y-6">
            {/* Service Areas Card */}
            <div className="bg-white p-6 rounded-2xl border border-border/80 shadow-xs">
              <h3 className="text-sm font-bold uppercase tracking-wider text-primary mb-3 flex items-center gap-1.5">
                <MapPin className="w-4 h-4 text-accent" aria-hidden="true" />
                <span>Service Coverage Areas</span>
              </h3>
              {provider.serviceAreas && provider.serviceAreas.length > 0 ? (
                <div className="flex flex-wrap gap-1.5">
                  {provider.serviceAreas.map((area, idx) => (
                    <span
                      key={idx}
                      className="text-xs font-medium bg-slate-100 text-text-primary px-2.5 py-1 rounded"
                    >
                      {area}
                    </span>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-text-muted">Direct citywide coverage.</p>
              )}
            </div>

            {/* Transparency & Quality Assurances */}
            <div className="bg-white p-6 rounded-2xl border border-border/80 shadow-xs space-y-4">
              <h3 className="text-sm font-bold uppercase tracking-wider text-primary flex items-center gap-1.5">
                <ShieldCheck className="w-4 h-4 text-accent" aria-hidden="true" />
                <span>Platform Safeguards</span>
              </h3>
              <ul className="space-y-3 text-xs text-text-muted">
                <li className="flex items-start gap-2">
                  <CheckCircle2 className="w-4 h-4 text-accent flex-shrink-0 mt-0.5" aria-hidden="true" />
                  <span>Requirement review by Dealsathi operations team</span>
                </li>
                <li className="flex items-start gap-2">
                  <CheckCircle2 className="w-4 h-4 text-accent flex-shrink-0 mt-0.5" aria-hidden="true" />
                  <span>No blind contact broadcasting</span>
                </li>
                <li className="flex items-start gap-2">
                  <CheckCircle2 className="w-4 h-4 text-accent flex-shrink-0 mt-0.5" aria-hidden="true" />
                  <span>Written commission agreements</span>
                </li>
              </ul>
            </div>

            {/* Back to Directory Link */}
            <div className="text-center">
              <Link
                to="/providers"
                className="text-xs font-semibold text-accent hover:underline inline-flex items-center gap-1"
              >
                <span>← Back to Providers Directory</span>
              </Link>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
