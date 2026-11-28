import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { HelmetProvider } from 'react-helmet-async';
import App from './App.jsx';
import { normalizeRouteKey } from './context/SsrDataContext.jsx';
import './styles/index.css';

const CLIENT_BUILD_ID =
  typeof __DEALSATHI_BUILD_ID__ !== 'undefined' ? __DEALSATHI_BUILD_ID__ : 'dev';

function readEmbeddedSsrData() {
  try {
    const scriptEl = document.getElementById('__DEALSATHI_SSR_DATA__');
    if (!scriptEl || !scriptEl.textContent) return null;
    const parsed = JSON.parse(scriptEl.textContent);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

const rootEl = document.getElementById('root');
const normalizedPathname = normalizeRouteKey(window.location.pathname, '');
const currentRouteKey = normalizeRouteKey(window.location.pathname, window.location.search);

const ssrRoute = rootEl.getAttribute('data-ssr-route');
const ssrBuild = rootEl.getAttribute('data-ssr-build');
const ssrMode = rootEl.getAttribute('data-ssr-mode');
const prerenderedRoute = rootEl.getAttribute('data-prerender-route');

const embeddedSsrData = readEmbeddedSsrData();
const isBuildCompatible =
  Boolean(ssrRoute && ssrRoute === currentRouteKey) &&
  Boolean(ssrBuild && ssrBuild === CLIENT_BUILD_ID) &&
  ssrMode !== 'csr-mismatch';

const initialSsrData =
  isBuildCompatible && embeddedSsrData && embeddedSsrData.route === currentRouteKey
    ? embeddedSsrData
    : null;

const hasStoredSession = (() => {
  try {
    return Boolean(
      localStorage.getItem('dealsathi_provider_token') ||
        localStorage.getItem('dealsathi_admin_token') ||
        localStorage.getItem('konnevia_admin_token')
    );
  } catch {
    return false;
  }
})();

const appTree = (
  <React.StrictMode>
    <HelmetProvider>
      <BrowserRouter>
        <App ssrData={initialSsrData} />
      </BrowserRouter>
    </HelmetProvider>
  </React.StrictMode>
);

const canHydrateSsr =
  Boolean(isBuildCompatible && rootEl.firstElementChild && !hasStoredSession);

const canHydratePrerender = Boolean(
  !ssrRoute &&
    prerenderedRoute &&
    prerenderedRoute === normalizedPathname &&
    rootEl.firstElementChild &&
    !hasStoredSession &&
    !window.location.search
);

if (canHydrateSsr || canHydratePrerender) {
  ReactDOM.hydrateRoot(rootEl, appTree);
} else {
  ReactDOM.createRoot(rootEl).render(appTree);
}
