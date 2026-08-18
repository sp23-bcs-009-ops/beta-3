/**
 * Where the app finds its backends.
 *
 * getServerUrl(port, envOverrideName) resolves in this order:
 *
 *   1. Explicit env override            → EXPO_PUBLIC_AI_SERVER_URL etc.
 *   2. Web, port-prefixed proxy host    → "8081-abc.host.app" becomes
 *      (https only)                       "https://8000-abc.host.app"
 *   3. Web, any other PUBLIC domain     → '' (same-origin, relative paths)
 *   4. localhost / LAN (incl. native)   → http://<host>:<port>
 *
 * Rule 3 matters because a hosted app is served over https from a single
 * origin: calling http://localhost:8000 from there hits the *visitor's*
 * machine and is blocked as mixed content. Relative URLs let whatever serves
 * the app proxy the API instead.
 *
 * On native (Expo Go / device builds) there is no origin, so rule 4 applies
 * with the LAN host taken from the Metro connection — a phone on the same
 * Wi-Fi reaches the PC automatically.
 */
import { NativeModules, Platform } from 'react-native';

const DEFAULT_HOST = '127.0.0.1';

export const SERVICE_PORTS = {
  ai: 8000,
  timetable: 3000,
};

// Hosts that are the developer's own machine or a private LAN.
const LOCAL_HOST_RE = /^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|.*\.local)$/i;
const LAN_IP_RE = /^(192\.168\.\d{1,3}\.\d{1,3}|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})$/;

// Metro tunnels: the bundle host is remote, so it is not the PC's address.
const TUNNEL_HOST_RE = /\.(exp\.direct|ngrok\.io|ngrok-free\.app|trycloudflare\.com)$/i;

export function isPrivateHost(host) {
  const h = String(host || '').trim();
  return LOCAL_HOST_RE.test(h) || LAN_IP_RE.test(h);
}

export const isTunnelHost = (host) => TUNNEL_HOST_RE.test(String(host || ''));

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

export const isWeb = () => Platform.OS === 'web' && typeof window !== 'undefined';

export function getDevHost() {
  // An explicit override wins: use it when the servers run on another machine,
  // or when Metro is tunnelled and cannot reveal the PC's LAN address.
  return (
    cleanHost(getEnv('EXPO_PUBLIC_API_HOST')) ||
    getHostFromMetro() ||
    getHostFromWeb() ||
    DEFAULT_HOST
  );
}

/**
 * Base URL for a backend service.
 * @param {number} port            8000 (AI) or 3000 (timetable server)
 * @param {string} envOverrideName EXPO_PUBLIC_… variable that wins if set
 * @returns {string} absolute URL, or '' meaning "same origin, use relative paths"
 */
export function getServerUrl(port, envOverrideName) {
  // 1 ── explicit override
  const override = getEnv(envOverrideName);
  if (override) return override.replace(/\/$/, '');

  if (isWeb()) {
    const { hostname, protocol } = window.location;

    // 2 ── port-prefixed preview hosts: swap the port prefix
    const prefixed = hostname.match(/^(\d+)-(.+)$/);
    if (prefixed && protocol === 'https:') {
      return `https://${port}-${prefixed[2]}`;
    }

    // 3 ── any other public domain: same origin, relative paths
    if (!isPrivateHost(hostname)) return '';

    // 4 ── localhost / LAN in the browser
    return `${protocol}//${hostname}:${port}`;
  }

  // 4 ── native (Expo Go / device): LAN host from Metro + the real port
  return `http://${getDevHost()}:${port}`;
}

export const getAiServerUrl = () => getServerUrl(SERVICE_PORTS.ai, 'EXPO_PUBLIC_AI_SERVER_URL');
export const getTimetableServerUrl = () => getServerUrl(SERVICE_PORTS.timetable, 'EXPO_PUBLIC_TIMETABLE_SERVER_URL');

/** Human-readable target, for error messages and the Service Status tool. */
export function describeServerUrl(service) {
  const url = service === 'timetable' ? getTimetableServerUrl() : getAiServerUrl();
  if (!url && isWeb()) return `${window.location.origin} (same origin)`;
  if (url.startsWith('/') && isWeb()) return `${window.location.origin}${url}`;
  return url || '(same origin)';
}

/**
 * Why a phone might not reach the servers — shown by the Service Status tool
 * and in upload errors. Returns null when the setup looks fine.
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
