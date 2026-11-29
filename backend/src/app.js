import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';
import cookieParser from 'cookie-parser';
import env from './config/env.js';
import apiRouter from './routes/index.js';
import healthController from './controllers/healthController.js';
import sitemapController from './controllers/sitemapController.js';
import renderController from './controllers/renderController.js';
import seoPageController from './controllers/seoPageController.js';
import seoProbeController from './controllers/seoProbeController.js';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';
import { requestIdMiddleware, noSqlSanitizerMiddleware } from './middleware/security.js';

const app = express();

// Security HTTP headers with Content Security Policy & frame protection
app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'", "'unsafe-inline'", 'https://accounts.google.com'],
        styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com', 'https://accounts.google.com'],
        fontSrc: ["'self'", 'https://fonts.gstatic.com'],
        frameSrc: ["'self'", 'https://accounts.google.com'],
        imgSrc: [
          "'self'",
          'data:',
          'blob:',
          'https://res.cloudinary.com',
          'https://images.unsplash.com',
          'https://*.googleusercontent.com',
        ],
        connectSrc: ["'self'", '*'],
      },
    },
    crossOriginEmbedderPolicy: false,
    crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' },
    crossOriginResourcePolicy: { policy: 'cross-origin' },
  })
);

// Unique Request ID generation & propagation
app.use(requestIdMiddleware);

// CORS configuration supporting single domain, wildcard, or comma-separated list
const allowedOrigins =
  env.corsOrigin === '*'
    ? '*'
    : env.corsOrigin.split(',').map((origin) => origin.trim().replace(/\/$/, ''));

app.use(
  cors({
    origin: (origin, callback) => {
      // Allow requests with no origin (e.g. mobile apps, curl, server-to-server)
      if (!origin) {
        return callback(null, true);
      }
      if (allowedOrigins === '*' || allowedOrigins.includes('*')) {
        return callback(null, true);
      }
      const cleanOrigin = origin.replace(/\/$/, '');
      if (allowedOrigins.includes(cleanOrigin)) {
        return callback(null, true);
      }
      const corsErr = new Error(`Forbidden: CORS blocked request from untrusted origin`);
      corsErr.statusCode = 403;
      return callback(corsErr);
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'x-admin-token', 'x-provider-token', 'x-request-id'],
    exposedHeaders: ['x-request-id'],
  })
);

// Cookie parser for secure HttpOnly session tokens
app.use(cookieParser());

// Request body parsers
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true, limit: '1mb' }));

// NoSQL operator injection sanitizer
app.use(noSqlSanitizerMiddleware);

// Static uploads serving (for local media storage fallback)
app.use('/uploads', express.static(env.storage.uploadDir));

// HTTP logging
if (env.nodeEnv !== 'test') {
  app.use(morgan(env.isProduction ? 'combined' : 'dev'));
}

// Health check endpoint (for load balancers, Render, Docker, etc.)
app.get('/health', healthController.getHealth);

// Dynamic XML Sitemap for search engines
app.get('/sitemap.xml', sitemapController.getSitemap);

// Legacy crawler compatibility endpoint for single blog article preview
app.get('/render/blog/:slug', renderController.renderBlogPage);

// Isolated Render status-passthrough & rewrite diagnostic probe (zero DB / zero PII / no-store)
app.get('/seo-probe', seoProbeController.handleProbe);
app.get('/seo-probe/*', seoProbeController.handleProbe);

// Unified Request-Time React SSR Routes (Googlebot & Browser Parity)
app.get('/blog', seoPageController.renderBlogList);
app.get('/blog/:slug', seoPageController.renderBlogDetail);
app.get('/providers', seoPageController.renderProvidersList);
app.get('/providers/:slug', seoPageController.renderProviderDetail);
app.get('/categories', seoPageController.renderCategoriesList);
app.get('/categories/:slug', seoPageController.renderCategoryDetail);
app.get('/services', seoPageController.renderServicesList);
app.get('/services/:slug', seoPageController.renderServiceDetail);

// Mount API v1 router
app.use('/api/v1', apiRouter);

// SSR HTML 404 handler for unmatched non-API browser GET routes
app.get('*', seoPageController.renderNotFoundIfBrowserHtml);

// 404 handler for unmatched API and non-HTML routes
app.use(notFoundHandler);

// Central error handler
app.use(errorHandler);

export default app;
