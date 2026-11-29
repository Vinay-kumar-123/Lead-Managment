import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useSearchParams } from 'react-router-dom';
import AdminLayout from '../../components/admin/AdminLayout.jsx';
import Pagination from '../../components/common/Pagination.jsx';
import api from '../../services/api.js';
import {
  Activity,
  ShieldCheck,
  Clock,
  User,
  Filter,
  CheckCircle2,
  XCircle,
  FileText,
  Building2,
  Lock,
} from 'lucide-react';

const ADMIN_LOGS_PAGE_SIZE = 20;

export default function AdminActivityLogsPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const currentPage = Math.max(1, parseInt(searchParams.get('page'), 10) || 1);

  const [logs, setLogs] = useState([]);
  const [pagination, setPagination] = useState({
    currentPage: 1,
    limit: ADMIN_LOGS_PAGE_SIZE,
    totalRecords: 0,
    totalPages: 0,
  });
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState('');
  const abortControllerRef = useRef(null);

  const fetchLogs = useCallback(() => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
    }
    const controller = new AbortController();
    abortControllerRef.current = controller;

    setIsLoading(true);
    setError('');
    const query = new URLSearchParams({
      page: String(currentPage),
      limit: String(ADMIN_LOGS_PAGE_SIZE),
    });

    api
      .get(`/admin/activity-logs?${query.toString()}`, { signal: controller.signal })
      .then((res) => {
        if (controller.signal.aborted) return;
        if (res.success && Array.isArray(res.data)) {
          const meta = res.pagination || {
            currentPage,
            limit: ADMIN_LOGS_PAGE_SIZE,
            totalRecords: res.data.length,
            totalPages: res.data.length > 0 ? 1 : 0,
          };
          if (meta.totalPages > 0 && currentPage > meta.totalPages) {
            const next = new URLSearchParams(searchParams);
            next.set('page', String(meta.totalPages));
            setSearchParams(next, { replace: true });
            return;
          }
          if (meta.totalPages === 0 && currentPage > 1) {
            const next = new URLSearchParams(searchParams);
            next.delete('page');
            setSearchParams(next, { replace: true });
            return;
          }
          setLogs(res.data);
          setPagination(meta);
        } else {
          setLogs([]);
        }
      })
      .catch((err) => {
        if (err?.name === 'AbortError' || controller.signal.aborted) return;
        setError(err.message || 'Error fetching activity logs');
      })
      .finally(() => {
        if (!controller.signal.aborted) setIsLoading(false);
      });
  }, [currentPage, searchParams, setSearchParams]);

  useEffect(() => {
    fetchLogs();
    return () => {
      if (abortControllerRef.current) abortControllerRef.current.abort();
    };
  }, [currentPage]);

  const handlePageChange = (targetPage) => {
    const next = new URLSearchParams(searchParams);
    if (targetPage <= 1) {
      next.delete('page');
    } else {
      next.set('page', String(targetPage));
    }
    setSearchParams(next);
  };

  const getActionBadge = (action) => {
    if (action.includes('PERMANENTLY_DELETED')) {
      return 'bg-rose-100 text-rose-900 border-rose-300';
    }
    if (action.includes('SOFT_DELETED') || action.includes('ANONYMIZED')) {
      return 'bg-amber-100 text-amber-900 border-amber-200';
    }
    if (action.includes('RESTORED') || action.includes('REASSIGNED')) {
      return 'bg-teal-100 text-teal-800 border-teal-200';
    }
    if (action.includes('APPROVED') || action.includes('SUCCESS') || action === 'LOGIN') {
      return 'bg-emerald-100 text-emerald-800 border-emerald-200';
    }
    if (action.includes('REJECTED') || action.includes('FAILED')) {
      return 'bg-rose-100 text-rose-800 border-rose-200';
    }
    if (action.includes('ROTATED') || action.includes('BOOTSTRAP')) {
      return 'bg-indigo-100 text-indigo-800 border-indigo-200';
    }
    return 'bg-slate-100 text-slate-800 border-slate-200';
  };

  return (
    <AdminLayout
      title="System Activity & Audit Logs"
      subtitle="Immutable trail of administrative operations, security audits, and state transitions"
    >
      <div className="mb-5 p-4 rounded-2xl bg-slate-900 text-slate-100 text-xs flex items-center gap-3 border border-slate-800">
        <Lock className="w-4 h-4 text-amber-400 shrink-0" />
        <span>
          <strong>Immutable Audit Trail:</strong> Activity logs are append-only security records. Deletion is intentionally restricted across all admin roles to preserve administrative accountability.
        </span>
      </div>

      <div className="bg-white rounded-2xl border border-slate-200 shadow-2xs overflow-hidden">
        {error && (
          <div className="p-4 m-4 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-medium">
            {error}
          </div>
        )}

        {isLoading ? (
          <div className="p-16 text-center">
            <div className="w-8 h-8 border-3 border-[#FF6A03] border-t-transparent rounded-full animate-spin mx-auto mb-3" />
            <p className="text-xs text-slate-500">Loading audit records from database...</p>
          </div>
        ) : logs.length === 0 ? (
          <div className="p-16 text-center text-slate-500 text-xs">
            <Activity className="w-10 h-10 text-slate-300 mx-auto mb-2" />
            <p className="font-semibold text-slate-700">No activity logs recorded yet</p>
            <p className="text-slate-400 mt-0.5">
              Administrative events will automatically populate as operations occur.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-[11px] uppercase tracking-wider text-slate-500 font-bold">
                <tr>
                  <th className="py-3.5 px-4">Timestamp</th>
                  <th className="py-3.5 px-4">Operator</th>
                  <th className="py-3.5 px-4">Action</th>
                  <th className="py-3.5 px-4">Target Type</th>
                  <th className="py-3.5 px-4">Details</th>
                  <th className="py-3.5 px-4">IP Address</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {logs.map((log) => (
                  <tr key={log._id} className="hover:bg-slate-50/70 transition-colors">
                    <td className="py-3.5 px-4 text-slate-500 font-mono text-[11px]">
                      {new Date(log.createdAt).toLocaleString()}
                    </td>
                    <td className="py-3.5 px-4 font-semibold text-slate-900">
                      {log.adminEmail}
                    </td>
                    <td className="py-3.5 px-4">
                      <span
                        className={`inline-block px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase border ${getActionBadge(
                          log.action
                        )}`}
                      >
                        {log.action}
                      </span>
                    </td>
                    <td className="py-3.5 px-4">
                      <span className="font-mono text-[11px] font-bold text-slate-600 bg-slate-100 px-2 py-0.5 rounded">
                        {log.targetType}
                      </span>
                    </td>
                    <td className="py-3.5 px-4 text-slate-700 max-w-xs truncate">
                      {log.details ? JSON.stringify(log.details) : '—'}
                    </td>
                    <td className="py-3.5 px-4 text-slate-400 font-mono text-[11px]">
                      {log.ip || '127.0.0.1'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {!isLoading && !error && (
          <Pagination
            currentPage={currentPage}
            totalPages={pagination.totalPages}
            totalRecords={pagination.totalRecords}
            limit={pagination.limit || ADMIN_LOGS_PAGE_SIZE}
            itemLabel="audit logs"
            onPageChange={handlePageChange}
            isLoading={isLoading}
            ariaLabel="Activity Logs Pagination"
            variant="admin"
            showSinglePageSummary
          />
        )}
      </div>
    </AdminLayout>
  );
}
