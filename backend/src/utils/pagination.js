/**
 * Shared Server-Side Pagination Utilities
 *
 * Normalizes page & limit query parameters with safe bounds, builds uniform
 * pagination metadata, and sends backward-compatible paginated array envelopes
 * (`data: []`, `pagination: { ... }`).
 */

export function parsePaginationParams(
  query = {},
  { defaultLimit = 15, maxLimit = 100, maxPage = 100000 } = {}
) {
  const rawPage = parseInt(query?.page, 10);
  const page = Number.isFinite(rawPage) && rawPage >= 1
    ? Math.min(rawPage, maxPage)
    : 1;

  const rawLimit = parseInt(query?.limit, 10);
  const limit = Number.isFinite(rawLimit) && rawLimit >= 1
    ? Math.min(rawLimit, maxLimit)
    : defaultLimit;

  const skip = (page - 1) * limit;

  return { page, limit, skip };
}

export function buildPaginationMeta({ page = 1, limit = 15, totalRecords = 0 } = {}) {
  const safeTotal = Math.max(0, Number(totalRecords) || 0);
  const safeLimit = Math.max(1, Number(limit) || 15);
  const safePage = Math.max(1, Number(page) || 1);
  const totalPages = safeTotal === 0 ? 0 : Math.ceil(safeTotal / safeLimit);

  return {
    currentPage: safePage,
    page: safePage,
    limit: safeLimit,
    totalRecords: safeTotal,
    total: safeTotal,
    totalPages,
    pages: Math.max(1, totalPages),
    hasNextPage: totalPages > 0 && safePage < totalPages,
    hasPreviousPage: totalPages > 0 && safePage > 1,
  };
}

/**
 * Backward-compatible paginated response where `data` remains the record array
 * for existing callers, while top-level `pagination` carries metadata.
 */
export function sendPaginatedArrayResponse(
  res,
  items = [],
  pagination = {},
  message = 'Success',
  statusCode = 200
) {
  return res.status(statusCode).json({
    success: true,
    message,
    data: Array.isArray(items) ? items : [],
    pagination,
  });
}
