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

// Hosts that mean "Metro is reachable, but the PC's LAN IP is not this".
// With `expo start --tunnel` the bundle comes from an ngrok-style domain, so
// http://<that host>:8000 would never reach the laptop running the backend.
const TUNNEL_HOST_RE = /\.(exp\.direct|ngrok\.io|ngrok-free\.app|trycloudflare\.com)$/i;

export const isTunnelHost = (host = getDevHost()) => TUNNEL_HOST_RE.test(String(host || ''));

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
  // An explicit override wins: use it when the servers run on another machine,
  // or when Metro is tunnelled and can't tell us the PC's LAN address.
  return (
    cleanHost(getEnv('EXPO_PUBLIC_API_HOST')) ||
    getHostFromMetro() ||
    getHostFromWeb() ||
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

  // Native (Expo Go / device build) → LAN host of the PC + the real port.
  // getDevHost() reads the Metro script URL, so scanning the QR code from a
  // phone on the same Wi-Fi just works with no configuration.
  return `http://${getDevHost()}:${SERVICE_PORTS[service]}`;
}

/** Legacy helper kept so older imports keep working. */
export function getServerUrl(port, envOverrideName) {
  const service = port === SERVICE_PORTS.timetable ? 'timetable' : 'ai';
  return getServiceUrl(service, envOverrideName);
}

export const getAiServerUrl = () => getServiceUrl('ai', 'EXPO_PUBLIC_AI_SERVER_URL');
export const getTimetableServerUrl = () => getServiceUrl('timetable', 'EXPO_PUBLIC_TIMETABLE_SERVER_URL');

/**
 * Why a phone might not reach the servers — used by the Service Status tool
 * and the upload error message. Returns null when everything looks fine.
 */
export function getConnectionHint() {
  if (isWeb()) return null;
  const host = getDevHost();
  if (isTunnelHost(host)) {
    return 'Expo is running in tunnel mode, so the app cannot guess your PC\'s address. '
      + 'Start with "npm run go" (LAN mode) instead, or set EXPO_PUBLIC_API_HOST '
      + 'to your PC\'s IP in Frontend/.env.';
  }
  if (host === '127.0.0.1' || host === 'localhost') {
    return 'The app resolved the backend to this device (localhost). On a phone that is the '
      + 'phone itself — set EXPO_PUBLIC_API_HOST to your PC\'s LAN IP in Frontend/.env.';
  }
  return null;
}

/** Human-readable target, for error messages and the status tool. */
export function describeServerUrl(service) {
  const url = service === 'timetable' ? getTimetableServerUrl() : getAiServerUrl();
  if (url.startsWith('/') && isWeb()) return `${window.location.origin}${url}`;
  return url;
}
