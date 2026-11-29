import React, { useState, useEffect, useRef, useCallback } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import AdminLayout from '../../components/admin/AdminLayout.jsx';
import DeleteConfirmationModal from '../../components/admin/DeleteConfirmationModal.jsx';
import Pagination from '../../components/common/Pagination.jsx';
import adminDeletionService from '../../services/adminDeletionService.js';
import api from '../../services/api.js';
import { useAuth } from '../../context/AuthContext.jsx';
import {
  BookOpen,
  Search,
  Plus,
  Edit,
  ExternalLink,
  CheckCircle2,
  Trash2,
  RotateCcw,
  ShieldAlert,
} from 'lucide-react';

const ADMIN_BLOGS_PAGE_SIZE = 10;

export default function AdminBlogsPage() {
  const { token, admin } = useAuth();
  const isSuperAdmin = admin?.role === 'SUPER_ADMIN';
  const [searchParams, setSearchParams] = useSearchParams();

  const currentStatus = searchParams.get('status') || 'all';
  const urlSearch = searchParams.get('search') || '';
  const currentPage = Math.max(1, parseInt(searchParams.get('page'), 10) || 1);
  const [search, setSearch] = useState(urlSearch);
  const [blogs, setBlogs] = useState([]);
  const [pagination, setPagination] = useState({
    currentPage: 1,
    limit: ADMIN_BLOGS_PAGE_SIZE,
    totalRecords: 0,
    totalPages: 0,
  });
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState('');
  const [successMsg, setSuccessMsg] = useState('');

  const [deleteTarget, setDeleteTarget] = useState(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const [busyId, setBusyId] = useState(null);
  const abortControllerRef = useRef(null);

  const fetchBlogs = useCallback(() => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
    }
    const controller = new AbortController();
    abortControllerRef.current = controller;

    setIsLoading(true);
    setError('');
    const query = new URLSearchParams();
    if (currentStatus !== 'all') query.set('status', currentStatus);
    if (urlSearch) query.set('search', urlSearch);
    query.set('page', String(currentPage));
    query.set('limit', String(ADMIN_BLOGS_PAGE_SIZE));

    api
      .get(`/admin/blogs?${query.toString()}`, {
        headers: { Authorization: `Bearer ${token}` },
        signal: controller.signal,
      })
      .then((res) => {
        if (controller.signal.aborted) return;
        if (res.success && Array.isArray(res.data)) {
          const meta = res.pagination || {
            currentPage,
            limit: ADMIN_BLOGS_PAGE_SIZE,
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
          setBlogs(res.data);
          setPagination(meta);
        } else {
          setError('Failed to fetch blogs');
        }
      })
      .catch((err) => {
        if (err?.name === 'AbortError' || controller.signal.aborted) return;
        setError(err.message || 'Error querying blogs');
      })
      .finally(() => {
        if (!controller.signal.aborted) setIsLoading(false);
      });
  }, [currentStatus, urlSearch, currentPage, token, searchParams, setSearchParams]);

  useEffect(() => {
    setSearch(urlSearch);
    fetchBlogs();
    return () => {
      if (abortControllerRef.current) abortControllerRef.current.abort();
    };
  }, [currentStatus, urlSearch, currentPage, token]);

  const handleSearchSubmit = (e) => {
    e.preventDefault();
    const next = new URLSearchParams(searchParams);
    if (search.trim()) {
      next.set('search', search.trim());
    } else {
      next.delete('search');
    }
    next.delete('page');
    setSearchParams(next);
  };

  const handleStatusChange = (val) => {
    const next = new URLSearchParams(searchParams);
    next.set('status', val);
    next.delete('page');
    setSearchParams(next);
  };

  const handlePageChange = (targetPage) => {
    const next = new URLSearchParams(searchParams);
    if (targetPage <= 1) {
      next.delete('page');
    } else {
      next.set('page', String(targetPage));
    }
    setSearchParams(next);
  };

  const handleRestore = async (blog) => {
    if (busyId === blog._id) return;
    setBusyId(blog._id);
    setError('');
    setSuccessMsg('');
    try {
      const res = await adminDeletionService.restoreBlog(blog._id);
      if (res?.success) {
        setSuccessMsg(res.message || `Article "${blog.title}" restored to draft.`);
        fetchBlogs();
      }
    } catch (err) {
      setError(err.message || 'Failed to restore article');
    } finally {
      setBusyId(null);
    }
  };

  const handleConfirmDelete = async ({ reason }) => {
    if (!deleteTarget || isDeleting) return;
    setIsDeleting(true);
    setDeleteError('');
    setError('');
    setSuccessMsg('');
    try {
      const { blog, mode } = deleteTarget;
      const res =
        mode === 'permanent'
          ? await adminDeletionService.permanentDeleteBlog(blog._id)
          : await adminDeletionService.softDeleteBlog(blog._id, reason);
      if (res?.success) {
        setDeleteTarget(null);
        setSuccessMsg(
          res.message ||
            (mode === 'permanent'
              ? `Article "${blog.title}" permanently deleted.`
              : `Article "${blog.title}" moved to trash.`)
        );
        fetchBlogs();
      }
    } catch (err) {
      setDeleteError(err.message || 'Failed to delete article');
    } finally {
      setIsDeleting(false);
    }
  };

  return (
    <AdminLayout title="Blog Editorial CMS" subtitle="Manage editorial guides, SEO metadata, and publishing status">
      {/* Filters Header */}
      <div className="bg-white p-4 rounded-2xl border border-slate-200 mb-6 flex flex-col sm:flex-row items-center justify-between gap-4">
        {/* Status Tabs */}
        <div className="flex items-center gap-1.5 overflow-x-auto w-full sm:w-auto">
          {[
            { label: 'All Articles', value: 'all' },
            { label: 'Published (Live)', value: 'published' },
            { label: 'Drafts', value: 'draft' },
            { label: 'Archived', value: 'archived' },
            { label: 'Trash / Deleted', value: 'deleted' },
          ].map((tab) => (
            <button
              key={tab.value}
              type="button"
              onClick={() => handleStatusChange(tab.value)}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-colors whitespace-nowrap cursor-pointer ${
                currentStatus === tab.value
                  ? tab.value === 'deleted'
                    ? 'bg-rose-700 text-white'
                    : 'bg-slate-900 text-white'
                  : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {/* Search & New Article Action */}
        <div className="flex items-center gap-3 w-full sm:w-auto">
          <form onSubmit={handleSearchSubmit} className="relative flex-1 sm:w-64">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search articles by title..."
              className="w-full bg-slate-50 border border-slate-200 rounded-xl pl-9 pr-3 py-1.5 text-xs focus:outline-none focus:ring-2 focus:ring-teal-400"
            />
          </form>

          <Link
            to="/admin/blogs/new"
            className="btn-primary py-1.5 px-3.5 text-xs font-bold inline-flex items-center gap-1.5 shrink-0"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Create Article</span>
          </Link>
        </div>
      </div>

      {successMsg && (
        <div className="mb-6 p-4 bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-xl text-xs font-semibold flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
          <span>{successMsg}</span>
        </div>
      )}

      {error && (
        <div className="mb-6 p-4 bg-rose-50 border border-rose-200 text-rose-700 rounded-xl text-xs">
          {error}
        </div>
      )}

      {/* Blogs Table */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-2xs overflow-hidden">
        {isLoading ? (
          <div className="py-20 flex flex-col items-center justify-center">
            <div className="w-7 h-7 border-3 border-teal-500 border-t-transparent rounded-full animate-spin mb-2" />
            <p className="text-xs text-slate-500">Querying editorial repository...</p>
          </div>
        ) : blogs.length === 0 ? (
          <div className="py-16 text-center">
            <BookOpen className="w-10 h-10 text-slate-300 mx-auto mb-2" />
            <h3 className="text-sm font-bold text-slate-700">No Articles Found</h3>
            <p className="text-xs text-slate-400 max-w-sm mx-auto mt-1 mb-4">
              Create an editorial article to publish advice and checklists.
            </p>
            <Link to="/admin/blogs/new" className="btn-primary py-1.5 px-4 text-xs font-semibold">
              Create First Article
            </Link>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 font-bold uppercase tracking-wider text-[10px]">
                <tr>
                  <th className="py-3 px-4">Title & Slug</th>
                  <th className="py-3 px-4">Category</th>
                  <th className="py-3 px-4">Author</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4">Published Date</th>
                  <th className="py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {blogs.map((b) => (
                  <tr key={b._id} className="hover:bg-slate-50/80 transition-colors">
                    <td className="py-3.5 px-4">
                      <span className="font-bold text-slate-900 block max-w-md truncate">{b.title}</span>
                      <span className="text-[11px] font-mono text-slate-500 block truncate max-w-xs">/blog/{b.slug}</span>
                    </td>
                    <td className="py-3.5 px-4 font-medium text-slate-700">{b.category}</td>
                    <td className="py-3.5 px-4 text-slate-600">{(b.author?.name || 'Staff').replace(/\bKONNEVIA\b/gi, 'Dealsathi')}</td>
                    <td className="py-3.5 px-4">
                      <span
                        className={`inline-block text-[10px] font-bold px-2.5 py-0.5 rounded-full ${
                          b.status === 'published'
                            ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                            : b.status === 'draft'
                            ? 'bg-amber-50 text-amber-700 border border-amber-200'
                            : 'bg-slate-100 text-slate-600'
                        }`}
                      >
                        {b.status.toUpperCase()}
                      </span>
                    </td>
                    <td className="py-3.5 px-4 text-slate-500 text-[11px]">
                      {b.publishedAt ? new Date(b.publishedAt).toLocaleDateString() : '—'}
                    </td>
                    <td className="py-3.5 px-4 text-right whitespace-nowrap">
                      <div className="inline-flex items-center justify-end gap-1.5">
                        {!b.isDeleted && b.status === 'published' && (
                          <a
                            href={`/blog/${b.slug}`}
                            target="_blank"
                            rel="noreferrer"
                            className="text-slate-400 hover:text-slate-600 p-1 inline-block"
                            title="View on Live Website"
                          >
                            <ExternalLink className="w-3.5 h-3.5" />
                          </a>
                        )}
                        <Link
                          to={`/admin/blogs/${b._id}`}
                          className="btn-secondary py-1 px-3 text-[11px] font-semibold inline-flex items-center gap-1"
                        >
                          <Edit className="w-3 h-3" />
                          <span>Edit</span>
                        </Link>
                        {!b.isDeleted ? (
                          <button
                            type="button"
                            disabled={busyId === b._id}
                            onClick={() => {
                              setDeleteError('');
                              setDeleteTarget({ blog: b, mode: 'soft' });
                            }}
                            className="p-1.5 rounded-lg text-rose-600 hover:bg-rose-50 cursor-pointer disabled:opacity-50"
                            title={`Move "${b.title}" to trash`}
                            aria-label={`Delete article ${b.title}`}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        ) : (
                          <>
                            <button
                              type="button"
                              disabled={busyId === b._id}
                              onClick={() => handleRestore(b)}
                              className="py-1 px-2.5 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                              title={`Restore "${b.title}"`}
                            >
                              <RotateCcw className="w-3 h-3" />
                              <span>Restore</span>
                            </button>
                            {isSuperAdmin && (
                              <button
                                type="button"
                                disabled={busyId === b._id}
                                onClick={() => {
                                  setDeleteError('');
                                  setDeleteTarget({ blog: b, mode: 'permanent' });
                                }}
                                className="py-1 px-2.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                                title={`Permanently delete "${b.title}"`}
                                aria-label={`Permanently delete article ${b.title}`}
                              >
                                <ShieldAlert className="w-3 h-3" />
                                <span>Purge</span>
                              </button>
                            )}
                          </>
                        )}
                      </div>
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
            limit={pagination.limit || ADMIN_BLOGS_PAGE_SIZE}
            itemLabel="articles"
            onPageChange={handlePageChange}
            isLoading={isLoading}
            ariaLabel="Admin Blog Pagination"
            variant="admin"
            showSinglePageSummary
          />
        )}
      </div>

      <DeleteConfirmationModal
        isOpen={Boolean(deleteTarget)}
        onClose={() => !isDeleting && setDeleteTarget(null)}
        onConfirm={handleConfirmDelete}
        mode={deleteTarget?.mode || 'soft'}
        entityType="Blog Article"
        recordName={deleteTarget?.blog?.title || ''}
        identifierLabel={
          deleteTarget?.blog
            ? `/blog/${deleteTarget.blog.slug} · ${deleteTarget.blog.category}`
            : ''
        }
        description={
          deleteTarget?.mode === 'permanent'
            ? 'This editorial article will be permanently deleted from MongoDB and removed from public routes and sitemaps.'
            : 'This article will be archived to Trash and hidden from the public blog, sitemap, and SEO crawler endpoints.'
        }
        isSubmitting={isDeleting}
        errorMessage={deleteError}
      />
    </AdminLayout>
  );
}
