/**
 * Metro / Expo dev-server config.
 *
 * Adds the same-origin API proxy (devProxy.js) so the web app can call
 * `/api/ai/...` and `/api/tt/...` on its own origin instead of hard-coded
 * `http://localhost:8000` / `:3000` URLs that break on https previews,
 * phones, and any machine that isn't the one running the servers.
 */
const { getDefaultConfig } = require('expo/metro-config');
const { withApiProxy } = require('./devProxy');

const config = getDefaultConfig(__dirname);
const previousEnhance = config.server?.enhanceMiddleware;

config.server = {
  ...config.server,
  enhanceMiddleware: (middleware, server) => {
    const base = previousEnhance ? previousEnhance(middleware, server) : middleware;
    return withApiProxy(base);
  },
};

module.exports = config;
