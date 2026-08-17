/**
 * Same-origin API proxy used by the Expo/Metro dev server (see metro.config.js).
 *
 *     /api/ai/…  ─►  AI_BACKEND_URL       (default http://127.0.0.1:8000)
 *     /api/tt/…  ─►  TIMETABLE_SERVER_URL (default http://127.0.0.1:3000)
 *
 * Why: the browser can only reliably reach the origin the app was served from.
 * Cloud previews expose a single https host (no per-port URLs), and an https
 * page is not allowed to call http://localhost:8000. Proxying keeps every
 * request same-origin, so the web app works on a laptop, on a LAN, and behind
 * an https preview without any config change.
 *
 * Node built-ins only — nothing extra to install.
 */
const http = require('http');
const https = require('https');
const { URL } = require('url');

function getTargets(env = process.env) {
  return [
    {
      prefix: '/api/ai',
      name: 'AI backend',
      target: (env.AI_BACKEND_URL || 'http://127.0.0.1:8000').replace(/\/$/, ''),
    },
    {
      prefix: '/api/tt',
      name: 'timetable server',
      target: (env.TIMETABLE_SERVER_URL || 'http://127.0.0.1:3000').replace(/\/$/, ''),
    },
  ];
}

function matchRoute(url, targets) {
  const pathOnly = String(url || '');
  return targets.find(
    (t) => pathOnly === t.prefix || pathOnly.startsWith(`${t.prefix}/`) || pathOnly.startsWith(`${t.prefix}?`),
  ) || null;
}

function proxyRequest(req, res, route) {
  const target = new URL(route.target);
  const client = target.protocol === 'https:' ? https : http;
  const forwardedPath = req.url.slice(route.prefix.length) || '/';

  const headers = { ...req.headers, host: target.host };
  delete headers['accept-encoding'];

  const proxyReq = client.request(
    {
      protocol: target.protocol,
      hostname: target.hostname,
      port: target.port || (target.protocol === 'https:' ? 443 : 80),
      method: req.method,
      path: (target.pathname === '/' ? '' : target.pathname) + (forwardedPath.startsWith('/') ? forwardedPath : `/${forwardedPath}`),
      headers,
    },
    (proxyRes) => {
      res.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
      proxyRes.pipe(res);
    },
  );

  proxyReq.setTimeout(Number(process.env.API_PROXY_TIMEOUT_MS || 600000), () => {
    proxyReq.destroy(new Error('upstream timeout'));
  });

  proxyReq.on('error', (err) => {
    console.warn(`[proxy] ${route.prefix} → ${route.target} failed: ${err.message}`);
    if (res.headersSent) return res.end();
    res.writeHead(502, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      error: `Cannot reach the ${route.name} at ${route.target}. `
        + 'Start it (START_CAMPUS_AI.bat / START_CAMPUS_AI.sh) and try again.',
      code: err.code || 'PROXY_ERROR',
    }));
  });

  req.pipe(proxyReq);
}

/** Wrap any connect-style middleware so /api/* is proxied first. */
function withApiProxy(middleware, env = process.env) {
  const targets = getTargets(env);
  return (req, res, next) => {
    const route = matchRoute(req.url, targets);
    if (!route) return middleware(req, res, next);
    return proxyRequest(req, res, route);
  };
}

module.exports = { withApiProxy, getTargets, matchRoute, proxyRequest };
