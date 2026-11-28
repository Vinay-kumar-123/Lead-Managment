import React from 'react';
import { renderToString } from 'react-dom/server';
import { StaticRouter } from 'react-router-dom';
import { HelmetProvider } from 'react-helmet-async';
import App from './App.jsx';
import { SeoCollectorContext } from './hooks/usePageMeta.js';
export { siteConfig, resolveAbsoluteImageUrl } from './utils/seo.js';
export {
  services as curatedServicesCatalog,
  getServiceBySlug as getCuratedServiceBySlug,
} from './data/services.js';

export const SSR_BUILD_ID =
  typeof __DEALSATHI_BUILD_ID__ !== 'undefined' ? __DEALSATHI_BUILD_ID__ : 'dev';

/**
 * Synchronous request-time SSR entry compiled with Vite `ssr: { noExternal: true }`
 * into `backend/ssr/entry-ssr.cjs`. All public routes are eager (no public `<Suspense>`),
 * guaranteeing clean HTML without React streaming placeholders (`<!--$?-->`, `$RC`, `hidden id="S:"`).
 */
export function renderSsrRoute(routeUrl, ssrData = null) {
  const seoCollector = { meta: null };
  const helmetContext = {};

  const appTree = (
    <React.StrictMode>
      <HelmetProvider context={helmetContext}>
        <SeoCollectorContext.Provider value={seoCollector}>
          <StaticRouter location={routeUrl}>
            <App ssrData={ssrData} />
          </StaticRouter>
        </SeoCollectorContext.Provider>
      </HelmetProvider>
    </React.StrictMode>
  );

  const html = renderToString(appTree);

  return {
    html,
    meta: seoCollector.meta,
    buildId: SSR_BUILD_ID,
  };
}
