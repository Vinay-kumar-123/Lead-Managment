import React, { lazy, Suspense } from 'react';
import { Routes, Route, Outlet } from 'react-router-dom';
import MainLayout from '../layouts/MainLayout.jsx';
import LoadingSpinner from '../components/common/LoadingSpinner.jsx';
import ProtectedRoute from '../components/admin/ProtectedRoute.jsx';
import ProviderProtectedRoute from '../components/provider/ProviderProtectedRoute.jsx';

// Eager public marketplace bundles (eliminates SSR Suspense streaming markers & hydration mismatches)
import HomePage from '../pages/home/HomePage.jsx';
import CategoriesPage from '../pages/categories/CategoriesPage.jsx';
import CategoryDetailPage from '../pages/categories/CategoryDetailPage.jsx';
import ServicesPage from '../pages/services/ServicesPage.jsx';
import ServiceDetailPage from '../pages/services/ServiceDetailPage.jsx';
import ProvidersPage from '../pages/providers/ProvidersPage.jsx';
import ProviderProfilePage from '../pages/providers/ProviderProfilePage.jsx';
import GetQuotePage from '../pages/enquiries/GetQuotePage.jsx';
import BecomePartnerPage from '../pages/partners/BecomePartnerPage.jsx';
import BlogListPage from '../pages/blog/BlogListPage.jsx';
import BlogDetailPage from '../pages/blog/BlogDetailPage.jsx';
import AboutPage from '../pages/about/AboutPage.jsx';
import ContactPage from '../pages/contact/ContactPage.jsx';
import PrivacyPolicyPage from '../pages/legal/PrivacyPolicyPage.jsx';
import TermsPage from '../pages/legal/TermsPage.jsx';
import NotFoundPage from '../pages/NotFoundPage.jsx';

// Lazy-loaded Admin Portal bundles (wrapped individually in Suspense so public routes have zero Suspense boundaries)
const AdminLoginPage = lazy(() => import('../pages/admin/AdminLoginPage.jsx'));
const AdminDashboardPage = lazy(() => import('../pages/admin/AdminDashboardPage.jsx'));
const AdminEnquiriesPage = lazy(() => import('../pages/admin/AdminEnquiriesPage.jsx'));
const AdminApplicationsPage = lazy(() => import('../pages/admin/AdminApplicationsPage.jsx'));
const AdminApplicationDetailPage = lazy(() => import('../pages/admin/AdminApplicationDetailPage.jsx'));
const AdminProvidersPage = lazy(() => import('../pages/admin/AdminProvidersPage.jsx'));
const AdminProviderEditPage = lazy(() => import('../pages/admin/AdminProviderEditPage.jsx'));
const AdminServicesPage = lazy(() => import('../pages/admin/AdminServicesPage.jsx'));
const AdminCategoriesPage = lazy(() => import('../pages/admin/AdminCategoriesPage.jsx'));
const AdminBlogsPage = lazy(() => import('../pages/admin/AdminBlogsPage.jsx'));
const AdminBlogEditorPage = lazy(() => import('../pages/admin/AdminBlogEditorPage.jsx'));
const AdminActivityLogsPage = lazy(() => import('../pages/admin/AdminActivityLogsPage.jsx'));
const AdminSettingsPage = lazy(() => import('../pages/admin/AdminSettingsPage.jsx'));

// Lazy-loaded Provider Portal bundle
const ProviderDashboardPage = lazy(() => import('../pages/provider/ProviderDashboardPage.jsx'));

function PageFallback() {
  return (
    <div className="min-h-[55vh] flex items-center justify-center p-8">
      <LoadingSpinner size="lg" label="Loading page resources..." />
    </div>
  );
}

function LazyPortalRoute({ children }) {
  return <Suspense fallback={<PageFallback />}>{children}</Suspense>;
}

// Wrapper for public marketplace pages with standard customer Navbar and Footer
function PublicLayoutWrapper() {
  return (
    <MainLayout>
      <Outlet />
    </MainLayout>
  );
}

export default function AppRoutes() {
  return (
    <Routes>
      {/* Public Marketplace Layout Routes */}
      <Route element={<PublicLayoutWrapper />}>
        <Route path="/" element={<HomePage />} />
        <Route path="/categories" element={<CategoriesPage />} />
        <Route path="/categories/:slug" element={<CategoryDetailPage />} />
        <Route path="/services" element={<ServicesPage />} />
        <Route path="/services/:slug" element={<ServiceDetailPage />} />
        <Route path="/providers" element={<ProvidersPage />} />
        <Route path="/providers/:slug" element={<ProviderProfilePage />} />
        <Route path="/get-quote" element={<GetQuotePage />} />
        <Route path="/become-a-partner" element={<BecomePartnerPage />} />
        <Route path="/blog" element={<BlogListPage />} />
        <Route path="/blog/:slug" element={<BlogDetailPage />} />
        <Route path="/about" element={<AboutPage />} />
        <Route path="/contact" element={<ContactPage />} />
        <Route path="/privacy-policy" element={<PrivacyPolicyPage />} />
        <Route path="/terms" element={<TermsPage />} />
        <Route path="*" element={<NotFoundPage />} />
      </Route>

      {/* Standalone Admin Portal Routes (No customer Navbar/Footer) */}
      <Route
        path="/admin/login"
        element={
          <LazyPortalRoute>
            <AdminLoginPage />
          </LazyPortalRoute>
        }
      />
      <Route
        path="/admin"
        element={
          <LazyPortalRoute>
            <ProtectedRoute>
              <AdminDashboardPage />
            </ProtectedRoute>
          </LazyPortalRoute>
        }
      />
      <Route
        path="/admin/enquiries"
        element={
          <LazyPortalRoute>
            <ProtectedRoute>
              <AdminEnquiriesPage />
            </ProtectedRoute>
          </LazyPortalRoute>
        }
      />
      <Route
        path="/admin/applications"
        element={
          <LazyPortalRoute>
            <ProtectedRoute>
              <AdminApplicationsPage />
            </ProtectedRoute>
          </LazyPortalRoute>
        }
      />
      <Route
        path="/admin/applications/:id"
        element={
          <LazyPortalRoute>
            <ProtectedRoute>
              <AdminApplicationDetailPage />
            </ProtectedRoute>
          </LazyPortalRoute>
        }
      />
      <Route
        path="/admin/providers"
        element={
          <LazyPortalRoute>
            <ProtectedRoute>
              <AdminProvidersPage />
            </ProtectedRoute>
          </LazyPortalRoute>
        }
      />
      <Route
        path="/admin/providers/:id"
        element={
          <LazyPortalRoute>
            <ProtectedRoute>
              <AdminProviderEditPage />
            </ProtectedRoute>
          </LazyPortalRoute>
        }
      />
      <Route
        path="/admin/services"
        element={
          <LazyPortalRoute>
            <ProtectedRoute>
              <AdminServicesPage />
            </ProtectedRoute>
          </LazyPortalRoute>
        }
      />
      <Route
        path="/admin/categories"
        element={
          <LazyPortalRoute>
            <ProtectedRoute>
              <AdminCategoriesPage />
            </ProtectedRoute>
          </LazyPortalRoute>
        }
      />
      <Route
        path="/admin/blogs"
        element={
          <LazyPortalRoute>
            <ProtectedRoute>
              <AdminBlogsPage />
            </ProtectedRoute>
          </LazyPortalRoute>
        }
      />
      <Route
        path="/admin/blogs/new"
        element={
          <LazyPortalRoute>
            <ProtectedRoute>
              <AdminBlogEditorPage />
            </ProtectedRoute>
          </LazyPortalRoute>
        }
      />
      <Route
        path="/admin/blogs/:id"
        element={
          <LazyPortalRoute>
            <ProtectedRoute>
              <AdminBlogEditorPage />
            </ProtectedRoute>
          </LazyPortalRoute>
        }
      />
      <Route
        path="/admin/activity-logs"
        element={
          <LazyPortalRoute>
            <ProtectedRoute>
              <AdminActivityLogsPage />
            </ProtectedRoute>
          </LazyPortalRoute>
        }
      />
      <Route
        path="/admin/settings"
        element={
          <LazyPortalRoute>
            <ProtectedRoute>
              <AdminSettingsPage />
            </ProtectedRoute>
          </LazyPortalRoute>
        }
      />

      {/* Standalone Provider Portal Routes (No customer Navbar/Footer) */}
      <Route
        path="/provider"
        element={
          <LazyPortalRoute>
            <ProviderProtectedRoute>
              <ProviderDashboardPage />
            </ProviderProtectedRoute>
          </LazyPortalRoute>
        }
      />
      <Route
        path="/provider/dashboard"
        element={
          <LazyPortalRoute>
            <ProviderProtectedRoute>
              <ProviderDashboardPage />
            </ProviderProtectedRoute>
          </LazyPortalRoute>
        }
      />
    </Routes>
  );
}
