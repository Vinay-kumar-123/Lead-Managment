import React, { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ShieldCheck } from 'lucide-react';
import { usePageMeta } from '../../hooks/usePageMeta.js';
import { useCategories } from '../../hooks/useCategories.js';
import { usePageSsr } from '../../context/SsrDataContext.jsx';
import Breadcrumb from '../../components/common/Breadcrumb.jsx';
import ServiceCard from '../../components/marketplace/ServiceCard.jsx';
import { services as seedServices } from '../../data/services.js';
import {
  buildBreadcrumbSchema,
  buildCanonical,
  buildCollectionPageSchema,
} from '../../utils/seo.js';

export default function ServicesPage() {
  const { page: ssrPage } = usePageSsr('services_list');
  const { categories } = useCategories();
  const [selectedCategory, setSelectedCategory] = useState('all');

  const servicesList = useMemo(() => {
    if (Array.isArray(ssrPage?.services) && ssrPage.services.length > 0) {
      return ssrPage.services;
    }
    return seedServices;
  }, [ssrPage]);

  const filteredServices = useMemo(() => {
    if (selectedCategory === 'all') return servicesList;
    return servicesList.filter((svc) => svc.categorySlug === selectedCategory);
  }, [servicesList, selectedCategory]);

  const canonicalUrl = buildCanonical('/services');
  const description =
    'Explore curated Pan-India services across interior design, home renovation, wedding planning, CA consulting, digital marketing, and coaching on Dealsathi.';

  usePageMeta({
    title: 'Curated Marketplace Services — Dealsathi',
    description,
    canonical: canonicalUrl,
    jsonLd: [
      buildBreadcrumbSchema([{ name: 'Services', path: '/services' }]),
      buildCollectionPageSchema({
        name: 'Dealsathi Service Directory',
        description,
        url: canonicalUrl,
        items: servicesList.map((svc) => ({
          name: svc.name,
          url: buildCanonical(`/services/${svc.slug}`),
        })),
      }),
    ],
  });

  return (
    <div className="bg-background min-h-screen">
      <div className="bg-white border-b border-border/80">
        <div className="container-max py-3 px-4 sm:px-6 lg:px-8">
          <Breadcrumb items={[{ label: 'Services' }]} />
        </div>
      </div>

      <div className="container-max py-10 sm:py-14 px-4 sm:px-6 lg:px-8">
        <div className="max-w-3xl mb-8 sm:mb-10">
          <span className="text-xs font-bold uppercase tracking-wider text-accent mb-2 block">
            Service Directory
          </span>
          <h1 className="text-3xl sm:text-4xl font-extrabold text-primary tracking-tight leading-tight mb-4">
            Curated Marketplace Services
          </h1>
          <p className="text-text-muted text-base sm:text-lg leading-relaxed">
            Compare structured scopes, city availability, and FAQs across high-demand categories before requesting quotes or browsing vetted providers.
          </p>
        </div>

        <div className="flex flex-wrap gap-2 mb-8" role="group" aria-label="Filter services by category">
          <button
            type="button"
            onClick={() => setSelectedCategory('all')}
            className={`px-3.5 py-2 rounded-md text-xs font-semibold transition-colors ${
              selectedCategory === 'all'
                ? 'bg-primary text-white shadow-sm'
                : 'bg-white text-text-muted border border-border hover:bg-surface-muted'
            }`}
          >
            All Services ({servicesList.length})
          </button>
          {categories.map((cat) => (
            <button
              key={cat.slug}
              type="button"
              onClick={() => setSelectedCategory(cat.slug)}
              className={`px-3.5 py-2 rounded-md text-xs font-semibold transition-colors ${
                selectedCategory === cat.slug
                  ? 'bg-primary text-white shadow-sm'
                  : 'bg-white text-text-muted border border-border hover:bg-surface-muted'
              }`}
            >
              {cat.name}
            </button>
          ))}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6 sm:gap-8 mb-14">
          {filteredServices.map((service) => (
            <div key={service.slug} className="h-full">
              <ServiceCard service={service} />
            </div>
          ))}
        </div>

        <div className="bg-white rounded-xl border border-border/80 p-6 sm:p-8 flex flex-col md:flex-row items-center justify-between gap-6 shadow-sm">
          <div className="flex items-start gap-4">
            <div className="w-12 h-12 rounded-lg bg-accent-50 text-accent flex items-center justify-center flex-shrink-0 border border-accent-100">
              <ShieldCheck className="w-6 h-6" aria-hidden="true" />
            </div>
            <div>
              <h2 className="text-lg font-bold text-primary mb-1">
                Need a direct introduction to verified specialists?
              </h2>
              <p className="text-sm text-text-muted max-w-xl leading-relaxed">
                Share your requirements once or browse active provider profiles filtered by city and category.
              </p>
            </div>
          </div>
          <div className="flex flex-wrap gap-3 flex-shrink-0">
            <Link to="/providers" className="btn-secondary py-2.5 px-5 text-sm font-semibold">
              Browse Providers
            </Link>
            <Link to="/get-quote" className="btn-primary py-2.5 px-5 text-sm font-semibold">
              Request Quote
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}
