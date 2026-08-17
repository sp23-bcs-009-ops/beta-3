/**
 * Verifies how the app resolves backend URLs on every platform — Expo Go on a
 * phone, a tunnelled session, and the browser — without needing a device.
 *
 *     npm run check:network
 *
 * Guards the rule that matters for Expo Go: a phone must call the PC's LAN IP
 * (never localhost, never a tunnel domain).
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const here = path.dirname(fileURLToPath(import.meta.url));
const src = fs.readFileSync(path.join(here, '..', 'src', 'constants', 'network.js'), 'utf8');

const realProcess = globalThis.process;

function load({ platform, scriptURL, location, env = {} }) {
  const code = src.replace(/^import[^\n]*\n/m, '');
  const module = { exports: {} };
  const NativeModules = scriptURL ? { SourceCode: { scriptURL } } : {};
  const Platform = { OS: platform };
  globalThis.window = location ? { location } : undefined;
  globalThis.process = { env };
  const transformed = code
    .replace(/export const /g, 'const ')
    .replace(/export function /g, 'function ')
    .replace(/export \{[^}]*\};?/g, '');
  const build = new Function('NativeModules','Platform','module', transformed + `
    return { getServiceUrl, getDevHost, getConnectionHint, isTunnelHost, describeServerUrl,
             getAiServerUrl: () => getServiceUrl('ai','EXPO_PUBLIC_AI_SERVER_URL'),
             getTimetableServerUrl: () => getServiceUrl('timetable','EXPO_PUBLIC_TIMETABLE_SERVER_URL') };`);

  // The module reads window/process at call time, so keep the stubs installed
  // for the returned helpers and restore the real globals afterwards.
  const api = build(NativeModules, Platform, module);
  const wrap = (fn) => (...args) => {
    const savedWindow = globalThis.window;
    const savedProcess = globalThis.process;
    globalThis.window = location ? { location } : undefined;
    globalThis.process = { env };
    try { return fn(...args); } finally {
      globalThis.window = savedWindow;
      globalThis.process = savedProcess;
    }
  };
  const wrapped = {};
  for (const [k, v] of Object.entries(api)) wrapped[k] = typeof v === 'function' ? wrap(v) : v;
  globalThis.process = realProcess;
  return wrapped;
}

const cases = [
  ['Expo Go on phone (LAN)', { platform:'android', scriptURL:'http://192.168.1.12:8081/node_modules/expo/AppEntry.bundle?platform=android' }],
  ['iOS device (LAN)',       { platform:'ios',     scriptURL:'http://192.168.0.44:8081/index.bundle' }],
  ['Expo tunnel, no env',    { platform:'android', scriptURL:'https://abc-xyz.exp.direct/node_modules/expo/AppEntry.bundle' }],
  ['Expo tunnel + env host', { platform:'android', scriptURL:'https://abc-xyz.exp.direct/x.bundle', env:{ EXPO_PUBLIC_API_HOST:'192.168.1.12' } }],
  ['Web localhost',          { platform:'web',     location:{ hostname:'localhost', protocol:'http:', origin:'http://localhost:8081' } }],
  ['Web https preview',      { platform:'web',     location:{ hostname:'8081-abc.e2b.app', protocol:'https:', origin:'https://8081-abc.e2b.app' } }],
];

const expected = [
  (n) => n.getAiServerUrl() === 'http://192.168.1.12:8000',
  (n) => n.getAiServerUrl() === 'http://192.168.0.44:8000',
  (n) => n.getConnectionHint() !== null,             // tunnel must warn
  (n) => n.getAiServerUrl() === 'http://192.168.1.12:8000',
  (n) => n.getAiServerUrl() === '/api/ai',           // web = same-origin proxy
  (n) => n.getAiServerUrl() === '/api/ai',
];

let failures = 0;
cases.forEach(([label, cfg], i) => {
  const n = load(cfg);
  const ok = expected[i](n);
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label.padEnd(24)} ai=${n.getAiServerUrl().padEnd(30)} tt=${n.getTimetableServerUrl().padEnd(30)} hint=${n.getConnectionHint() ? 'yes' : 'none'}`);
});

console.log(failures === 0 ? '\nAll network resolution checks passed.' : `\n${failures} check(s) FAILED.`);
process.exit(failures === 0 ? 0 : 1);
