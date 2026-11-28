import React, { createContext, useContext } from 'react';

const SsrDataContext = createContext(null);

export function normalizeRouteKey(pathname = '/', search = '') {
  const rawPath = String(pathname || '/');
  const cleanPath = rawPath.length > 1 ? rawPath.replace(/\/+$/, '') : rawPath;
  const rawSearch = String(search || '');
  const cleanSearch =
    rawSearch && rawSearch !== '?' ? (rawSearch.startsWith('?') ? rawSearch : `?${rawSearch}`) : '';
  return `${cleanPath || '/'}${cleanSearch}`;
}

export function SsrDataProvider({ value = null, children }) {
  return <SsrDataContext.Provider value={value || null}>{children}</SsrDataContext.Provider>;
}

export function useSsrData() {
  return useContext(SsrDataContext);
}

export function usePageSsr(expectedType, matchFn) {
  const ssr = useSsrData();
  const page = ssr?.page;
  const isMatched = Boolean(
    page &&
      page.type === expectedType &&
      (typeof matchFn !== 'function' || matchFn(ssr, page))
  );
  return {
    ssr,
    page: isMatched ? page : null,
    isMatched,
  };
}
