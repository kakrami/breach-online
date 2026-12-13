import { DIRECTORY_LOOKUP_TIMEOUT_MS } from './limits.js';
export async function fetchDirectoryDeadline(
  stub,
  url,
  init = {},
  parentSignal = null,
  readResponse = (response) => response,
) {
  const controller = new AbortController();
  let rejectAbort;
  const aborted = new Promise((_, reject) => {
    rejectAbort = reject;
  });
  const abort = () => {
    controller.abort();
    rejectAbort(new Error('Directory request timed out'));
  };
  const timer = setTimeout(abort, DIRECTORY_LOOKUP_TIMEOUT_MS);
  if (parentSignal?.aborted) abort();
  else
    parentSignal?.addEventListener('abort', abort, {
      once: true,
    });
  try {
    return await Promise.race([
      Promise.resolve()
        .then(() =>
          stub.fetch(url, {
            ...init,
            signal: controller.signal,
          }),
        )
        .then(readResponse),
      aborted,
    ]);
  } finally {
    clearTimeout(timer);
    parentSignal?.removeEventListener('abort', abort);
  }
}
export function configuredOrigins(env) {
  const raw = String(env.GAME_ORIGINS || env.GAME_ORIGIN || '*');
  return raw
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
}
export function isOriginAllowed(request, env) {
  const origin = request.headers.get('Origin') || '';
  if (!origin) return true;
  const allowed = configuredOrigins(env);
  return allowed.includes('*') || allowed.includes(origin);
}
export function responseOrigin(request, env) {
  const origin = request.headers.get('Origin') || '';
  const allowed = configuredOrigins(env);
  if (allowed.includes('*')) return '*';
  return origin && allowed.includes(origin) ? origin : '';
}
export function corsHeaders(request, env) {
  const headers = {
    'access-control-allow-methods': 'GET, POST, OPTIONS',
    'access-control-allow-headers': 'Content-Type',
    'cache-control': 'no-store',
    vary: 'Origin',
  };
  const origin = responseOrigin(request, env);
  if (origin) headers['access-control-allow-origin'] = origin;
  return headers;
}
export function json(request, env, data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      ...corsHeaders(request, env),
      'content-type': 'application/json; charset=utf-8',
    },
  });
}
export function sendJson(socket, data) {
  try {
    socket.send(JSON.stringify(data));
    return true;
  } catch {
    return false;
  }
}
export function parseJson(text) {
  try {
    const value = JSON.parse(text);
    return value && typeof value === 'object' ? value : null;
  } catch {
    return null;
  }
}
