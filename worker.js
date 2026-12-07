/**
 * Auratic Source API (Cloudflare Worker)
 * GET /v1/source?url=https://example.com&ua=desktop|mobile
 * GET /v1/health
 *
 * Reusable: AuraticHub.xyz and Auratic IDE both call this same endpoint
 * (see lib/auratic-source.js).
 *
 * Settings (Worker > Settings > Variables):
 *   ALLOWED_ORIGINS  comma-separated extra origins, e.g. https://ide.auratichub.xyz,http://localhost:5173
 *   API_KEY          optional secret. Clients that send it in X-Auratic-Key skip the origin check
 *                    (use it for desktop apps or servers, never in public web code).
 *   RL               optional Rate Limiting binding (see wrangler.toml)
 */
const MAX_BYTES = 2 * 1024 * 1024;
const MAX_REDIRECTS = 5;
const TIMEOUT_MS = 10000;
const TEXT_TYPES = /^(text\/|application\/(xhtml\+xml|xml|json|javascript|rss\+xml|atom\+xml))/i;
const UAS = {
  desktop: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36 AuratichubSource/1.0 (+https://auratichub.xyz)',
  mobile: 'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36 AuratichubSource/1.0 (+https://auratichub.xyz)',
};

const fail = (code, message) => ({ ok: false, error: { code, message } });

export function checkUrl(raw) {
  let u;
  try { u = new URL(raw); } catch { return fail('invalid_url', 'That is not a valid web address.'); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return fail('blocked_protocol', 'Only http and https addresses are allowed.');
  if (u.username || u.password) return fail('invalid_url', 'Addresses with a username or password are not allowed.');
  if (u.port && u.port !== '80' && u.port !== '443') return fail('blocked_port', 'Only the standard web ports (80 and 443) are allowed.');
  const h = u.hostname.toLowerCase().replace(/\.$/, '');
  const isIp = /^\d{1,3}(\.\d{1,3}){3}$/.test(h) || h.includes(':') || h.startsWith('[');
  const internal = h === 'localhost' || !h.includes('.') || /\.(localhost|local|internal|lan|home\.arpa|intranet|corp)$/.test(h);
  if (isIp || internal) return fail('blocked_host', 'Local, private and IP-address hosts are not allowed.');
  return { ok: true, url: u };
}

export function originAllowed(origin, env) {
  if (!origin) return false;
  const list = (env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (list.includes(origin)) return true;
  try {
    const o = new URL(origin);
    return o.protocol === 'https:' && (o.hostname === 'auratichub.xyz' || o.hostname.endsWith('.auratichub.xyz'));
  } catch { return false; }
}

function json(body, status, extra) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...extra },
  });
}

async function readLimited(res) {
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0, truncated = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (total + value.length > MAX_BYTES) {
      chunks.push(value.slice(0, MAX_BYTES - total));
      total = MAX_BYTES; truncated = true;
      await reader.cancel();
      break;
    }
    chunks.push(value); total += value.length;
  }
  const buf = new Uint8Array(total);
  let o = 0;
  for (const c of chunks) { buf.set(c, o); o += c.length; }
  return { buf, total, truncated };
}

export async function getSource(target, uaKey) {
  let current = target;
  const redirects = [];
  for (let i = 0; i <= MAX_REDIRECTS; i++) {
    const res = await fetch(current.href, {
      redirect: 'manual',
      headers: { 'User-Agent': UAS[uaKey] || UAS.desktop, Accept: 'text/html,application/xhtml+xml,*/*;q=0.8', 'Accept-Language': 'en' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (res.status >= 300 && res.status < 400 && res.headers.get('Location')) {
      if (i === MAX_REDIRECTS) return { error: fail('too_many_redirects', 'The page redirected too many times.'), status: 502 };
      let next;
      try { next = new URL(res.headers.get('Location'), current); } catch { return { error: fail('invalid_url', 'The page redirected to an invalid address.'), status: 502 }; }
      const chk = checkUrl(next.href);
      if (!chk.ok) return { error: fail('blocked_redirect', 'The page redirected to a blocked address.'), status: 400 };
      redirects.push(next.href);
      current = chk.url;
      continue;
    }
    const type = res.headers.get('Content-Type') || '';
    if (type && !TEXT_TYPES.test(type)) {
      return { error: fail('unsupported_type', 'This address is not a text or HTML page (' + type.split(';')[0] + ').'), status: 415 };
    }
    const { buf, total, truncated } = await readLimited(res);
    const charset = (/charset=([^;]+)/i.exec(type) || [])[1];
    let html;
    try { html = new TextDecoder((charset || 'utf-8').trim().replace(/["']/g, '')).decode(buf); } catch { html = new TextDecoder('utf-8').decode(buf); }
    return {
      body: {
        ok: true, url: target.href, finalUrl: current.href, status: res.status, statusText: res.statusText || '',
        contentType: type, bytes: total, truncated, redirects, fetchedAt: new Date().toISOString(), html,
      },
      status: 200,
    };
  }
}

export default {
  async fetch(req, env) {
    env = env || {};
    const origin = req.headers.get('Origin') || '';
    const keyOk = !!env.API_KEY && req.headers.get('X-Auratic-Key') === env.API_KEY;
    const ok = keyOk || originAllowed(origin, env);
    const cors = { Vary: 'Origin' };
    if (ok && origin) {
      Object.assign(cors, {
        'Access-Control-Allow-Origin': origin,
        'Access-Control-Allow-Headers': 'X-Auratic-Key, Content-Type',
        'Access-Control-Allow-Methods': 'GET, OPTIONS',
        'Access-Control-Max-Age': '86400',
      });
    }
    if (req.method === 'OPTIONS') return new Response(null, { status: ok ? 204 : 403, headers: cors });

    const u = new URL(req.url);
    if (u.pathname === '/v1/health') return json({ ok: true, service: 'auratic-source' }, 200, { ...cors, 'Access-Control-Allow-Origin': '*' });
    if (u.pathname !== '/v1/source') return json(fail('not_found', 'Unknown endpoint.'), 404, cors);
    if (req.method !== 'GET') return json(fail('method_not_allowed', 'Use GET.'), 405, cors);
    if (!ok) return json(fail('forbidden', 'This origin is not allowed.'), 403, cors);

    if (env.RL) {
      const ip = req.headers.get('CF-Connecting-IP') || 'unknown';
      const { success } = await env.RL.limit({ key: ip });
      if (!success) return json(fail('rate_limited', 'Too many requests. Please wait a minute and try again.'), 429, { ...cors, 'Retry-After': '60' });
    }

    const chk = checkUrl(u.searchParams.get('url') || '');
    if (!chk.ok) return json(chk, 400, cors);
    try {
      const r = await getSource(chk.url, u.searchParams.get('ua'));
      return json(r.body || r.error, r.status, cors);
    } catch (e) {
      if (e && e.name === 'TimeoutError') return json(fail('timeout', 'The site took too long to respond.'), 504, cors);
      return json(fail('fetch_failed', 'Could not reach that site.'), 502, cors);
    }
  },
};
