// Click redirect for affiliate links in subscriber emails.
// GET /api/go?c=<campaign>&v=<variant>&r=<opaque subscriber ref>
// Counts the click per campaign + variant (total and unique refs), then 302s
// to the destination configured for that campaign. Unknown campaigns or a
// missing destination go to the homepage, so this can't be used as an open
// redirect.

const DESTINATIONS = {
  'imoova-favour-dec26': () => process.env.IMOOVA_AFF_URL,
};

let _store = null;
async function getStore() {
  if (_store) return _store;
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  if (url && token) {
    try {
      const { Redis } = await import('@upstash/redis');
      _store = new Redis({ url, token });
      return _store;
    } catch { /* fall through */ }
  }
  if (process.env.REDIS_URL) {
    try {
      const Redis = (await import('ioredis')).default;
      _store = new Redis(process.env.REDIS_URL, { maxRetriesPerRequest: 1, connectTimeout: 3000, lazyConnect: true });
      await _store.connect();
      return _store;
    } catch { /* fall through */ }
  }
  return null;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
  const campaign = String(req.query.c || '');
  const variant = /^[A-Z]$/.test(String(req.query.v || '')) ? String(req.query.v) : 'X';
  const ref = /^[a-f0-9]{6,32}$/.test(String(req.query.r || '')) ? String(req.query.r) : '';

  const destFn = DESTINATIONS[campaign];
  const dest = destFn ? destFn() : null;
  if (!dest || !/^https:\/\//i.test(dest)) {
    res.statusCode = 302;
    res.setHeader('Location', 'https://www.movacamper.com/');
    return res.end();
  }

  try {
    const redis = await getStore();
    if (redis) {
      await redis.hincrby(`clicks:${campaign}`, variant, 1);
      if (ref) await redis.sadd(`clicks:${campaign}:${variant}:refs`, ref);
    }
  } catch (e) {
    console.error('go: click log failed', e.message);
  }

  res.statusCode = 302;
  res.setHeader('Location', dest);
  return res.end();
}
