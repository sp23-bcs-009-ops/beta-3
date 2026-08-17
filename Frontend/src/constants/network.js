/**
 * Where the app finds its backends.
 *
 * The problem this fixes
 * ─────────────────────
 * The app used to build absolute URLs like `http://<host>:8000` from the
 * browser. That breaks everywhere except a plain localhost laptop:
 *   • hosted/cloud previews expose ONE origin, not one port per service,
 *   • https pages cannot call http://… (mixed content is blocked),
 *   • the browser is not always on the same machine as the servers, so
 *     "localhost" points at the wrong computer.
 *
 * The fix: on **web** the app talks to its own origin under `/api/*` and the
 * Metro dev server proxies those paths to the real services
 * (see Frontend/metro.config.js):
 *
 *      /api/ai/…  ─►  http://127.0.0.1:8000   (FastAPI backend)
 *      /api/tt/…  ─►  http://127.0.0.1:3000   (timetable upload server)
 *
 * On **native** (Expo Go / device builds) there is no same-origin concept, so
 * we derive the LAN host from the Metro script URL and use the real ports.
 * An explicit env override always wins on both platforms.
 */
import { NativeModules, Platform } from 'react-native';

const DEFAULT_HOST = '127.0.0.1';

export const API_PROXY_PREFIX = {
  ai: '/api/ai',
  timetable: '/api/tt',
};

export const SERVICE_PORTS = {
  ai: 8000,
  timetable: 3000,
};

function cleanHost(value) {
  if (!value || typeof value !== 'string') return null;
  return value.trim().replace(/^https?:\/\//, '').replace(/:\d+$/, '') || null;
}

function getEnv(name) {
  if (typeof process === 'undefined' || !process.env) return null;
  const value = process.env[name];
  return value && String(value).trim() ? String(value).trim() : null;
}

function getHostFromMetro() {
  const scriptURL = NativeModules?.SourceCode?.scriptURL;
  if (!scriptURL || typeof scriptURL !== 'string') return null;

  const match = scriptURL.match(/^[a-zA-Z][a-zA-Z\d+\-.]*:\/\/([^/:?]+)/);
  return cleanHost(match?.[1]);
}

function getHostFromWeb() {
  if (Platform.OS !== 'web' || typeof window === 'undefined') return null;
  return cleanHost(window.location.hostname);
}

export function getDevHost() {
  return (
    getHostFromMetro() ||
    getHostFromWeb() ||
    cleanHost(getEnv('EXPO_PUBLIC_API_HOST')) ||
    DEFAULT_HOST
  );
}

export const isWeb = () => Platform.OS === 'web' && typeof window !== 'undefined';

/**
 * Base URL for a service.
 * @param {'ai'|'timetable'} service
 * @param {string} envOverrideName  EXPO_PUBLIC_… variable that wins if set
 */
export function getServiceUrl(service, envOverrideName) {
  const override = getEnv(envOverrideName);
  if (override) return override.replace(/\/$/, '');

  // Web → same-origin proxy path (works on localhost, LAN, and https previews)
  if (isWeb()) {
    if (getEnv('EXPO_PUBLIC_DISABLE_PROXY') === '1') {
      const { protocol, hostname } = window.location;
      return `${protocol}//${hostname}:${SERVICE_PORTS[service]}`;
    }
    return API_PROXY_PREFIX[service];
  }

  // Native → LAN host + real port
  return `http://${getDevHost()}:${SERVICE_PORTS[service]}`;
}

/** Legacy helper kept so older imports keep working. */
export function getServerUrl(port, envOverrideName) {
  const service = port === SERVICE_PORTS.timetable ? 'timetable' : 'ai';
  return getServiceUrl(service, envOverrideName);
}

export const getAiServerUrl = () => getServiceUrl('ai', 'EXPO_PUBLIC_AI_SERVER_URL');
export const getTimetableServerUrl = () => getServiceUrl('timetable', 'EXPO_PUBLIC_TIMETABLE_SERVER_URL');

/** Human-readable target, for error messages and the status tool. */
export function describeServerUrl(service) {
  const url = service === 'timetable' ? getTimetableServerUrl() : getAiServerUrl();
  if (url.startsWith('/') && isWeb()) return `${window.location.origin}${url}`;
  return url;
}
