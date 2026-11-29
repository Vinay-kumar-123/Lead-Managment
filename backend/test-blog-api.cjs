/**
 * Standalone Offline Blog API Smoke Check (Zero DB Dependency)
 *
 * Assumptions & fail-closed contract:
 * - Runs against the Express app without connecting to MongoDB (`readyState === 0`).
 * - Public list (`GET /api/v1/blogs`) and category (`GET /api/v1/blogs/categories`)
 *   endpoints return HTTP 200 offline preview data from `defaultBlogs` (excluding full
 *   `content` and internal moderation fields).
 * - Public detail endpoint (`GET /api/v1/blogs/:slug`) intentionally fails closed with
 *   HTTP 503 (`Cache-Control: no-store`) when MongoDB is disconnected so hardcoded
 *   `defaultBlogs` entries can never resurrect unpublished/deleted DB articles.
 *   (When MongoDB IS connected, `/api/v1/blogs/:slug` returns 200 for published rows
 *   and 404 for unknown/draft/archived/deleted slugs.)
 *
 * Run: node test-blog-api.cjs
 */

const http = require('http');

async function testBlogEndpoints() {
  const { default: app } = await import('./src/app.js');
  const server = app.listen(0, '127.0.0.1', async () => {
    const { port } = server.address();
    console.log(`BLOG_OFFLINE_API_TEST_PORT_${port}`);
    let failed = 0;

    const check = (label, ok, detail) => {
      if (ok) {
        console.log(`  PASS: ${label} (${detail})`);
      } else {
        failed++;
        console.error(`  FAIL: ${label} (${detail})`);
      }
    };

    try {
      // 1. Test GET /api/v1/blogs (offline preview list preserves 200 without exposing content)
      const res1 = await get(port, '/api/v1/blogs');
      const blogs = res1.body.data?.blogs || [];
      check(
        'Offline GET /api/v1/blogs returns 200 list without content',
        res1.statusCode === 200 && Array.isArray(blogs) && blogs.length > 0 && !('content' in blogs[0]),
        `status=${res1.statusCode}, count=${blogs.length}`
      );

      // 2. Test GET /api/v1/blogs/categories (offline list categories)
      const res2 = await get(port, '/api/v1/blogs/categories');
      check(
        'Offline GET /api/v1/blogs/categories returns 200 array',
        res2.statusCode === 200 && Array.isArray(res2.body.data) && res2.body.data.length > 0,
        `status=${res2.statusCode}, categories=${JSON.stringify(res2.body.data)}`
      );

      // 3. Test GET /api/v1/blogs/:slug while DB disconnected (MUST fail closed 503, no defaultBlogs resurrection)
      const res3 = await get(port, '/api/v1/blogs/how-to-choose-interior-designer');
      check(
        'Disconnected GET /api/v1/blogs/how-to-choose-interior-designer fails closed 503',
        res3.statusCode === 503 && String(res3.headers['cache-control'] || '').includes('no-store'),
        `status=${res3.statusCode}, cache-control=${res3.headers['cache-control']}`
      );

      // 4. Test GET /api/v1/blogs/non-existent-article while DB disconnected (MUST fail closed 503)
      const res4 = await get(port, '/api/v1/blogs/non-existent-article');
      check(
        'Disconnected GET /api/v1/blogs/non-existent-article fails closed 503',
        res4.statusCode === 503 && String(res4.headers['cache-control'] || '').includes('no-store'),
        `status=${res4.statusCode}, message=${res4.body.message}`
      );

      // 5. Test Offline Filter by Category
      const res5 = await get(port, '/api/v1/blogs?category=' + encodeURIComponent('Home & Construction'));
      check(
        'Offline category filter returns 200',
        res5.statusCode === 200 && (res5.body.data?.blogs?.length || 0) >= 1,
        `status=${res5.statusCode}, count=${res5.body.data?.blogs?.length}`
      );

      // 6. Test Offline Search Query
      const res6 = await get(port, '/api/v1/blogs?search=Interior');
      check(
        'Offline search filter returns 200',
        res6.statusCode === 200 && (res6.body.data?.blogs?.length || 0) >= 1,
        `status=${res6.statusCode}, count=${res6.body.data?.blogs?.length}`
      );
    } finally {
      server.close();
      process.exit(failed > 0 ? 1 : 0);
    }
  });
}

function get(port, path) {
  return new Promise((resolve, reject) => {
    http
      .get(`http://127.0.0.1:${port}${path}`, (res) => {
        let data = '';
        res.on('data', (chunk) => (data += chunk));
        res.on('end', () => {
          try {
            resolve({ statusCode: res.statusCode, headers: res.headers, body: JSON.parse(data) });
          } catch {
            resolve({ statusCode: res.statusCode, headers: res.headers, body: data });
          }
        });
      })
      .on('error', reject);
  });
}

testBlogEndpoints();
