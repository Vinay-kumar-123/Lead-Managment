import { useState, useEffect, useCallback } from 'react';
import categoryService from '../services/categoryService.js';
import { useSsrData } from '../context/SsrDataContext.jsx';

/**
 * React hook providing the 5 canonical Dealsathi categories and their live active subcategories.
 * Initializes synchronously from SSR payload or cache/seed so there is zero layout shift
 * and zero hydration mismatch, then synchronizes with the backend API when needed.
 */
export function useCategories() {
  const ssr = useSsrData();
  const hasSsrCategories = Array.isArray(ssr?.categories) && ssr.categories.length > 0;

  const [categories, setCategories] = useState(() =>
    hasSsrCategories
      ? categoryService.primeCache(ssr.categories)
      : categoryService.getCachedCategories()
  );
  const [isLoading, setIsLoading] = useState(false);

  useEffect(() => {
    let isMounted = true;

    const unsubscribe = categoryService.subscribe((updated) => {
      if (isMounted && Array.isArray(updated)) {
        setCategories(updated);
      }
    });

    if (hasSsrCategories) {
      categoryService.primeCache(ssr.categories);
      return () => {
        isMounted = false;
        unsubscribe();
      };
    }

    setIsLoading(true);
    categoryService
      .getPublicCategories()
      .then((list) => {
        if (isMounted && Array.isArray(list)) {
          setCategories(list);
        }
      })
      .finally(() => {
        if (isMounted) {
          setIsLoading(false);
        }
      });

    return () => {
      isMounted = false;
      unsubscribe();
    };
  }, [hasSsrCategories, ssr]);

  const getCategoryBySlug = useCallback(
    (slug) => {
      const clean = String(slug || '').toLowerCase().trim();
      return categories.find((c) => c.slug === clean) || null;
    },
    [categories]
  );

  const refreshCategories = useCallback(async () => {
    setIsLoading(true);
    try {
      const list = await categoryService.getPublicCategories({ forceRefresh: true });
      setCategories(list);
      return list;
    } finally {
      setIsLoading(false);
    }
  }, []);

  return {
    categories,
    isLoading,
    getCategoryBySlug,
    refreshCategories,
  };
}

export default useCategories;
