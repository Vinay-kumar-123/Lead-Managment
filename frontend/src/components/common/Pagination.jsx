import React from 'react';
import { Link } from 'react-router-dom';
import { ChevronLeft, ChevronRight } from 'lucide-react';

/**
 * Computes a clean numbered window with ellipsis markers:
 * e.g. [1, 'ellipsis-left', 4, 5, 6, 'ellipsis-right', 12]
 */
export function buildPaginationRange(currentPage, totalPages) {
  if (totalPages <= 1) return [];
  if (totalPages <= 7) {
    return Array.from({ length: totalPages }, (_, idx) => idx + 1);
  }

  const items = [1];
  const windowStart = Math.max(2, currentPage - 1);
  const windowEnd = Math.min(totalPages - 1, currentPage + 1);

  if (windowStart > 2) {
    items.push('ellipsis-left');
  } else if (windowStart === 2 && totalPages > 7) {
    // contiguous from 1
  }

  for (let p = windowStart; p <= windowEnd; p++) {
    items.push(p);
  }

  if (windowEnd < totalPages - 1) {
    items.push('ellipsis-right');
  }

  items.push(totalPages);
  return items;
}

export default function Pagination({
  currentPage = 1,
  totalPages = 1,
  totalRecords = 0,
  limit = 10,
  itemLabel = 'records',
  onPageChange,
  buildHref,
  isLoading = false,
  ariaLabel = 'Pagination',
  variant = 'public',
  showSinglePageSummary = false,
  className = '',
}) {
  const safeTotal = Math.max(0, Number(totalRecords) || 0);
  const safeLimit = Math.max(1, Number(limit) || 10);
  const safeTotalPages = Math.max(
    0,
    Number(totalPages) || (safeTotal > 0 ? Math.ceil(safeTotal / safeLimit) : 0)
  );
  const safeCurrent = Math.max(1, Number(currentPage) || 1);

  if (safeTotalPages <= 1) {
    if (showSinglePageSummary && safeTotal > 0) {
      const endRecord = Math.min(safeTotal, safeCurrent * safeLimit);
      const startRecord = Math.min(endRecord, (safeCurrent - 1) * safeLimit + 1);
      return (
        <div
          className={`flex items-center justify-between text-xs ${
            variant === 'admin' ? 'text-slate-500 px-4 py-3 border-t border-slate-100 bg-slate-50/60' : 'text-text-muted pt-4'
          } ${className}`}
        >
          <span>
            Showing <strong className={variant === 'admin' ? 'text-slate-800' : 'text-primary'}>{startRecord}–{endRecord}</strong> of{' '}
            <strong className={variant === 'admin' ? 'text-slate-800' : 'text-primary'}>{safeTotal}</strong> {itemLabel}
          </span>
        </div>
      );
    }
    return null;
  }

  const clampedCurrent = Math.min(safeCurrent, safeTotalPages);
  const startRecord = safeTotal > 0 ? (clampedCurrent - 1) * safeLimit + 1 : 0;
  const endRecord = safeTotal > 0 ? Math.min(clampedCurrent * safeLimit, safeTotal) : 0;
  const pageItems = buildPaginationRange(clampedCurrent, safeTotalPages);

  const hasPrev = clampedCurrent > 1;
  const hasNext = clampedCurrent < safeTotalPages;

  const isAdmin = variant === 'admin';
  const baseBtnClass = isAdmin
    ? 'inline-flex items-center justify-center min-w-[34px] h-8 px-2.5 rounded-lg text-xs font-semibold border transition-colors'
    : 'inline-flex items-center justify-center min-w-[36px] h-9 px-3 rounded-lg text-xs font-semibold border transition-colors';

  const inactiveBtnClass = isAdmin
    ? 'border-slate-200 bg-white text-slate-700 hover:bg-slate-100 hover:text-slate-900'
    : 'border-border bg-white text-primary hover:border-accent hover:text-accent';

  const activeBtnClass = isAdmin
    ? 'border-slate-900 bg-slate-900 text-white'
    : 'border-accent bg-accent text-white shadow-2xs';

  const disabledBtnClass = isAdmin
    ? 'border-slate-200 bg-slate-50 text-slate-300 cursor-not-allowed'
    : 'border-border/70 bg-slate-50 text-text-muted/40 cursor-not-allowed';

  const renderControl = ({ targetPage, disabled, isActive, ariaLabelProp, children, key }) => {
    const styleClass = `${baseBtnClass} ${
      disabled ? disabledBtnClass : isActive ? activeBtnClass : inactiveBtnClass
    } ${isLoading && !disabled ? 'opacity-70 pointer-events-none' : ''}`;

    if (disabled) {
      return (
        <span key={key} className={styleClass} aria-disabled="true" aria-label={ariaLabelProp}>
          {children}
        </span>
      );
    }

    if (typeof buildHref === 'function') {
      return (
        <Link
          key={key}
          to={buildHref(targetPage)}
          onClick={(e) => {
            if (isLoading) {
              e.preventDefault();
              return;
            }
            if (typeof onPageChange === 'function') {
              onPageChange(targetPage, e);
            }
          }}
          className={styleClass}
          aria-label={ariaLabelProp}
          aria-current={isActive ? 'page' : undefined}
        >
          {children}
        </Link>
      );
    }

    return (
      <button
        key={key}
        type="button"
        disabled={isLoading}
        onClick={() => onPageChange?.(targetPage)}
        className={`${styleClass} cursor-pointer`}
        aria-label={ariaLabelProp}
        aria-current={isActive ? 'page' : undefined}
      >
        {children}
      </button>
    );
  };

  return (
    <div
      className={`flex flex-col sm:flex-row items-center justify-between gap-3 ${
        isAdmin
          ? 'px-4 py-3.5 border-t border-slate-200 bg-slate-50/70'
          : 'pt-8 mt-2 border-t border-border/60'
      } ${className}`}
    >
      {/* Record range summary */}
      <div className={`text-xs ${isAdmin ? 'text-slate-500' : 'text-text-muted'}`}>
        {safeTotal > 0 ? (
          <span>
            Showing{' '}
            <strong className={isAdmin ? 'text-slate-900' : 'text-primary'}>
              {startRecord}–{endRecord}
            </strong>{' '}
            of{' '}
            <strong className={isAdmin ? 'text-slate-900' : 'text-primary'}>
              {safeTotal}
            </strong>{' '}
            {itemLabel}
          </span>
        ) : (
          <span>
            Page <strong className={isAdmin ? 'text-slate-900' : 'text-primary'}>{clampedCurrent}</strong> of{' '}
            <strong className={isAdmin ? 'text-slate-900' : 'text-primary'}>{safeTotalPages}</strong>
          </span>
        )}
      </div>

      {/* Navigation controls */}
      <nav aria-label={ariaLabel} className="flex items-center gap-1.5 flex-wrap justify-center">
        {renderControl({
          key: 'prev',
          targetPage: Math.max(1, clampedCurrent - 1),
          disabled: !hasPrev,
          isActive: false,
          ariaLabelProp: 'Previous page',
          children: (
            <span className="inline-flex items-center gap-1">
              <ChevronLeft className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Previous</span>
            </span>
          ),
        })}

        {/* Numbered pages (desktop/tablet) */}
        <div className="hidden sm:flex items-center gap-1">
          {pageItems.map((item) =>
            typeof item === 'string' ? (
              <span
                key={item}
                className={`px-1.5 text-xs select-none ${
                  isAdmin ? 'text-slate-400' : 'text-text-muted'
                }`}
                aria-hidden="true"
              >
                ...
              </span>
            ) : (
              renderControl({
                key: `page-${item}`,
                targetPage: item,
                disabled: false,
                isActive: item === clampedCurrent,
                ariaLabelProp: `Page ${item}`,
                children: item,
              })
            )
          )}
        </div>

        {/* Compact page readout on narrow mobile screens */}
        <span
          className={`sm:hidden text-xs font-semibold px-2 ${
            isAdmin ? 'text-slate-700' : 'text-primary'
          }`}
        >
          Page {clampedCurrent} of {safeTotalPages}
        </span>

        {renderControl({
          key: 'next',
          targetPage: Math.min(safeTotalPages, clampedCurrent + 1),
          disabled: !hasNext,
          isActive: false,
          ariaLabelProp: 'Next page',
          children: (
            <span className="inline-flex items-center gap-1">
              <span>Next</span>
              <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
            </span>
          ),
        })}
      </nav>
    </div>
  );
}
