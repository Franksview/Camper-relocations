// Vercel Serverless — Movacamper Email Alert Subscription
// Persistent storage via Redis (Vercel Storage)
// Now with welcome emails and unsubscribe

import { randomBytes } from 'crypto';
import { sendEmail, buildConfirmEmail, buildWelcomeEmail, buildNonEUWelcomeEmail, isNonEU, verifyUnsubToken, verifyPrefsToken, getPrefsUrl } from './_lib/email.js';
import { normalizeCitySlug } from './_lib/search-core.js';
import { logEvent } from './_lib/history.js';
import { isAdmin } from './_lib/auth.js';

// ── Double opt-in ──
// A sign-up is only a request until the link in the confirmation email is used:
// it lives under pending:{token} and is not in subscribers:emails, so no cron or
// broadcast can mail it.
const PENDING_TTL = 7 * 24 * 3600;      // confirmation link stays valid for 7 days
const CONFIRM_COOLDOWN = 6 * 3600;      // at most one confirmation mail per address per 6h
const CONFIRM_DAILY_CAP = 30;           // confirmation mails per UTC day, all addresses
const STATS_TTL = 90 * 24 * 3600;

// ── Bot checks ──
// Shared business inboxes are what bots tend to sign up, and they answer with auto-replies.
const ROLE_ADDRESS = /^(abuse|admin|billing|contact|help|info|marketing|no-?reply|office|postmaster|sales|support|webmaster)@/i;
// The page sends `elapsed`: milliseconds since it loaded. People need longer than this to type an address.
const MIN_ELAPSED_MS = 2500;
const GENERIC_OK = {
  success: true,
  pending: true,
  message: 'Almost there! Check your inbox and click the link to confirm.',
};

// Optional push to Frank. Set NTFY_TOPIC to enable. Never put subscriber details in it.
async function notify(title, body, tag) {
  const topic = process.env.NTFY_TOPIC;
  if (!topic) return;
  try {
    await fetch(`https://ntfy.sh/${encodeURIComponent(topic)}`, {
      method: 'POST', headers: { Title: title, Tags: tag }, body,
    });
  } catch (e) { /* best-effort */ }
}

let store = null;
let storeType = 'none';

async function getStore() {
  if (store) return store;

  if (process.env.KV_REST_API_URL && process.env.KV_REST_API_TOKEN) {
    try {
      const { Redis } = await import('@upstash/redis');
      store = new Redis({ url: process.env.KV_REST_API_URL, token: process.env.KV_REST_API_TOKEN });
      storeType = 'upstash-rest';
      return store;
    } catch (e) { console.warn('Upstash REST init failed:', e.message); }
  }

  if (process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN) {
    try {
      const { Redis } = await import('@upstash/redis');
      store = new Redis({ url: process.env.UPSTASH_REDIS_REST_URL, token: process.env.UPSTASH_REDIS_REST_TOKEN });
      storeType = 'upstash-rest-alt';
      return store;
    } catch (e) { console.warn('Upstash REST alt init failed:', e.message); }
  }

  if (process.env.REDIS_URL) {
    try {
      const Redis = (await import('ioredis')).default;
      store = new Redis(process.env.REDIS_URL, { maxRetriesPerRequest: 1, connectTimeout: 5000, lazyConnect: true });
      await store.connect();
      storeType = 'ioredis';
      return store;
    } catch (e) { console.warn('ioredis init failed:', e.message); }
  }

  return null;
}

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// ── Unsubscribe page HTML ──
function unsubPage(success, email, source) {
  const brand = source === 'relocamp' ? 'Relocamp' : 'Movacamper';
  const site = source === 'relocamp' ? 'relocamp.nl' : 'movacamper.com';
  const message = success
    ? `<h2>You've been unsubscribed</h2><p><strong>${esc(email)}</strong> has been removed from our deal alerts.</p><p>Changed your mind? You can always sign up again at <a href="https://${site}">${site}</a></p><p style="margin-top:24px;font-size:32px">👋</p>`
    : `<h2>Oops, something went wrong</h2><p>We couldn't process your unsubscribe request. The link may have expired.</p><p>You can email <a href="mailto:frank@movacamper.com">frank@movacamper.com</a> and we'll sort it out.</p>`;

  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${brand} — Unsubscribe</title>
<style>body{margin:0;padding:0;background:#f5f5f0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh}
.card{max-width:440px;background:#fff;border-radius:12px;padding:40px;text-align:center;box-shadow:0 2px 12px rgba(0,0,0,0.08)}
h2{color:#1f2937;margin:0 0 12px} p{color:#6b7280;line-height:1.6} a{color:#2d6a4f}</style>
</head><body><div class="card">${message}</div></body></html>`;
}

// ── Preferences page HTML ──
function prefsPage(sub, error, success) {
  const brand = sub?.source === 'relocamp' ? 'Relocamp' : 'Movacamper';
  const accentColor = sub?.source === 'relocamp' ? '#c4704b' : '#2d6a4f';

  let body;
  if (error) {
    body = `<h2>Oops</h2><p>${error}</p><p><a href="mailto:frank@movacamper.com">Contact us</a> if you need help.</p>`;
  } else if (success) {
    body = `<h2>Preferences updated! ✅</h2>
<p>We'll look for deals${sub.city && sub.city !== 'any' ? ` from <strong>${esc(sub.city)}</strong>` : ' across Europe'}${sub.date ? ` around <strong>${esc(sub.date)}</strong>` : ''}.</p>
<p>You'll hear from us when something matches.</p>
<p style="margin-top:24px;font-size:32px">🚐</p>`;
  } else {
    body = `<h2>Update your deal alert preferences</h2>
<form method="POST" style="text-align:left;margin-top:20px">
  <label style="display:block;margin-bottom:16px">
    <span style="font-size:13px;color:#6b7280;display:block;margin-bottom:4px">Departure city</span>
    <input name="city" type="text" value="${esc(sub.city === 'any' ? '' : sub.city)}" placeholder="e.g. Munich, Amsterdam..." style="width:100%;padding:10px 12px;border:1px solid #d1d5db;border-radius:6px;font-size:15px;box-sizing:border-box">
    <span style="font-size:12px;color:#9ca3af">Leave empty for deals across all of Europe</span>
  </label>
  <label style="display:block;margin-bottom:16px">
    <span style="font-size:13px;color:#6b7280;display:block;margin-bottom:4px">Preferred travel date</span>
    <input name="date" type="date" value="${esc(sub.date)}" style="width:100%;padding:10px 12px;border:1px solid #d1d5db;border-radius:6px;font-size:15px;box-sizing:border-box">
    <span style="font-size:12px;color:#9ca3af">Optional — helps us match deals to your schedule</span>
  </label>
  <label style="display:block;margin-bottom:20px">
    <span style="font-size:13px;color:#6b7280;display:block;margin-bottom:4px">Flexibility</span>
    <select name="flexibility" style="width:100%;padding:10px 12px;border:1px solid #d1d5db;border-radius:6px;font-size:15px;box-sizing:border-box">
      <option value="3"${sub.flexibility == 3 ? ' selected' : ''}>± 3 days</option>
      <option value="7"${sub.flexibility == 7 || !sub.flexibility ? ' selected' : ''}>± 1 week</option>
      <option value="14"${sub.flexibility == 14 ? ' selected' : ''}>± 2 weeks</option>
      <option value="30"${sub.flexibility == 30 ? ' selected' : ''}>± 1 month</option>
    </select>
  </label>
  <button type="submit" style="width:100%;padding:12px;background:${accentColor};color:#fff;border:none;border-radius:6px;font-size:15px;font-weight:600;cursor:pointer">Save preferences</button>
</form>`;
  }

  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${brand} — Preferences</title>
<style>body{margin:0;padding:0;background:#f5f5f0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh}
.card{max-width:440px;width:100%;background:#fff;border-radius:12px;padding:40px;text-align:center;box-shadow:0 2px 12px rgba(0,0,0,0.08)}
h2{color:#1f2937;margin:0 0 12px} p{color:#6b7280;line-height:1.6} a{color:${accentColor}}
input:focus,select:focus{outline:none;border-color:${accentColor};box-shadow:0 0 0 2px ${accentColor}22}
</style></head><body><div class="card">${body}</div></body></html>`;
}

// ── Confirm page HTML ──
// The GET page only shows a button: mail scanners open links, so a GET must not confirm.
function confirmPage(state, source) {
  const brand = source === 'relocamp' ? 'Relocamp' : 'Movacamper';
  const accent = source === 'relocamp' ? '#c4704b' : '#2d6a4f';
  const bodies = {
    ask: `<h2>One last click</h2><p>Confirm that you want campervan relocation deals from ${brand} by email.</p>
<form method="POST"><button type="submit">Yes, send me deals</button></form>
<p style="font-size:13px">Didn't sign up? Just close this page and you won't hear from us.</p>`,
    done: `<h2>You're in! 🚐</h2><p>We'll email you when matching deals appear.</p>`,
    expired: `<h2>This link has expired</h2><p>It may already have been used. If you don't get our emails, sign up again on the site.</p>`,
    error: `<h2>Something went wrong</h2><p>Please try the link again in a few minutes.</p>`,
  };
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><meta name="referrer" content="no-referrer"><title>${brand} — Confirm</title>
<style>body{margin:0;background:#f5f5f0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh}
.card{max-width:440px;background:#fff;border-radius:12px;padding:40px;text-align:center;box-shadow:0 2px 12px rgba(0,0,0,0.08)}
h2{color:#1f2937;margin:0 0 12px} p{color:#6b7280;line-height:1.6}
button{padding:12px 28px;background:${accent};color:#fff;border:none;border-radius:6px;font-size:15px;font-weight:600;cursor:pointer}</style>
</head><body><div class="card">${bodies[state]}</div></body></html>`;
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  // Personal pages must not sit in the CDN cache (vercel.json caches /api/* by default)
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') return res.status(200).end();

  const redis = await getStore();

  // ── Unsubscribe Handler ──
  if (req.query.action === 'unsub') {
    const email = (req.query.email || '').toLowerCase().trim();
    const token = req.query.token || '';

    if (!email || !verifyUnsubToken(email, token)) {
      res.setHeader('Content-Type', 'text/html');
      return res.status(400).send(unsubPage(false));
    }

    let subSource = 'movacamper';
    if (redis) {
      try {
        const raw = await redis.get(`sub:${email}`);
        if (raw) {
          const data = typeof raw === 'string' ? JSON.parse(raw) : raw;
          if (data.source) subSource = data.source;
        }
        await redis.srem('subscribers:emails', email);
        await redis.srem('subscribers:paused', email);
        await redis.del(`sub:${email}`);
        console.log('Unsubscribed:', email);
      } catch (err) {
        console.error('Unsub Redis error:', err.message);
      }
    }

    res.setHeader('Content-Type', 'text/html');
    return res.status(200).send(unsubPage(true, email, subSource));
  }

  // ── Confirm sign-up (GET = button, POST = confirm) ──
  if (req.query.action === 'confirm') {
    res.setHeader('Content-Type', 'text/html');
    const token = String(req.query.token || '');
    if (!/^[a-f0-9]{48}$/.test(token)) return res.status(400).send(confirmPage('expired'));
    if (!redis) return res.status(500).send(confirmPage('error'));
    try {
      const raw = await redis.get(`pending:${token}`);
      if (!raw) return res.status(404).send(confirmPage('expired'));
      const pending = typeof raw === 'string' ? JSON.parse(raw) : raw;
      if (req.method !== 'POST') return res.status(200).send(confirmPage('ask', pending.source));
      await activateSubscriber(redis, pending);
      await redis.del(`pending:${token}`);
      return res.status(200).send(confirmPage('done', pending.source));
    } catch (err) {
      console.error('Confirm error:', err.message);
      return res.status(500).send(confirmPage('error'));
    }
  }

  // ── Preferences Page (GET = form, POST = update) ──
  if (req.query.action === 'preferences') {
    const email = (req.query.email || '').toLowerCase().trim();
    const token = req.query.token || '';

    if (!email || !verifyPrefsToken(email, token)) {
      res.setHeader('Content-Type', 'text/html');
      return res.status(400).send(prefsPage(null, 'Invalid or expired link. Please use the link from your latest email.'));
    }

    // GET: show preferences form
    if (req.method === 'GET') {
      let sub = null;
      if (redis) {
        try {
          const raw = await redis.get(`sub:${email}`);
          if (raw) sub = typeof raw === 'string' ? JSON.parse(raw) : raw;
        } catch (e) { /* ok */ }
      }
      if (!sub) {
        res.setHeader('Content-Type', 'text/html');
        return res.status(404).send(prefsPage(null, 'Subscription not found. You may have already unsubscribed.'));
      }
      res.setHeader('Content-Type', 'text/html');
      return res.status(200).send(prefsPage(sub));
    }

    // POST: update preferences
    if (req.method === 'POST') {
      const { city: newCity, date: newDate, flexibility: newFlex } = req.body || {};
      if (!redis) {
        res.setHeader('Content-Type', 'text/html');
        return res.status(500).send(prefsPage(null, 'Service temporarily unavailable.'));
      }

      try {
        const raw = await redis.get(`sub:${email}`);
        if (!raw) {
          res.setHeader('Content-Type', 'text/html');
          return res.status(404).send(prefsPage(null, 'Subscription not found.'));
        }
        const sub = typeof raw === 'string' ? JSON.parse(raw) : raw;
        const oldCity = sub.city;
        const oldDate = sub.date;

        // Update fields — normalize city alias so stored value is always a canonical slug
        if (newCity !== undefined) {
          const rawNewCity = newCity.trim();
          sub.city = rawNewCity ? normalizeCitySlug(rawNewCity) : 'any';
        }
        if (newDate !== undefined) sub.date = newDate || null;
        if (newFlex !== undefined) sub.flexibility = parseInt(newFlex) || 7;

        await redis.set(`sub:${email}`, JSON.stringify(sub));

        // Log history
        await logEvent(redis, email, 'preferences-updated', {
          oldCity, newCity: sub.city, oldDate, newDate: sub.date, flexibility: sub.flexibility,
        });

        await notify('Subscriber updated preferences', 'See the dashboard for details.', 'pencil');

        res.setHeader('Content-Type', 'text/html');
        return res.status(200).send(prefsPage(sub, null, true));
      } catch (err) {
        console.error('Preferences update error:', err.message);
        res.setHeader('Content-Type', 'text/html');
        return res.status(500).send(prefsPage(null, 'Something went wrong. Please try again.'));
      }
    }
  }

  // ── Admin update (DASH_TOKEN-gated) ──
  // Lets an authenticated process (dashboard, or the reply-to-alert automation)
  // update a subscriber's city/date/flexibility without needing their personal
  // prefs token — used when Frank (or automation reading his inbox) needs to
  // action a request on the subscriber's behalf, e.g. a reply to a digest email.
  if (req.query.action === 'admin-update') {
    if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

    if (!isAdmin(req)) {
      return res.status(401).json({ error: 'Unauthorized' });
    }

    const { email, city: newCity, date: newDate, flexibility: newFlex, note } = req.body || {};
    const normalizedEmail = (email || '').toLowerCase().trim();
    if (!normalizedEmail) return res.status(400).json({ error: 'email required' });
    if (!redis) return res.status(500).json({ error: 'Redis unavailable' });

    try {
      const raw = await redis.get(`sub:${normalizedEmail}`);
      if (!raw) return res.status(404).json({ error: 'Subscriber not found' });
      const sub = typeof raw === 'string' ? JSON.parse(raw) : raw;
      const oldCity = sub.city;
      const oldDate = sub.date;

      if (newCity !== undefined) {
        const rawNewCity = newCity == null ? '' : String(newCity).trim();
        sub.city = rawNewCity ? normalizeCitySlug(rawNewCity) : 'any';
      }
      if (newDate !== undefined) sub.date = newDate || null;
      if (newFlex !== undefined) {
        const parsedFlex = parseInt(newFlex, 10);
        sub.flexibility = Number.isFinite(parsedFlex) && parsedFlex >= 0 ? parsedFlex : 7;
      }

      await redis.set(`sub:${normalizedEmail}`, JSON.stringify(sub));
      await logEvent(redis, normalizedEmail, 'admin-preferences-updated', {
        oldCity, newCity: sub.city, oldDate, newDate: sub.date, flexibility: sub.flexibility,
        note: note || null,
      });

      return res.status(200).json({ ok: true, sub });
    } catch (err) {
      console.error('Admin update error:', err.message);
      return res.status(500).json({ error: err.message });
    }
  }

  // ── Pause sign-ups that never confirmed (DASH_TOKEN-gated) ──
  // POST { since, until?, except?: [emails], apply? } reports how many match; only apply:true moves them
  // from subscribers:emails to subscribers:paused. Records are kept, nothing is deleted.
  // POST { undo: true, apply: true } moves everyone back.
  if (req.query.action === 'pause-unconfirmed') {
    if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
    if (!isAdmin(req)) return res.status(401).json({ error: 'Unauthorized' });
    if (!redis) return res.status(500).json({ error: 'Redis unavailable' });

    const { since, until, except, apply, undo } = req.body || {};
    const keep = new Set((Array.isArray(except) ? except : []).map(e => String(e).toLowerCase().trim()));
    const from = Date.parse(since);
    const to = until === undefined ? Date.now() : Date.parse(until);
    if (!undo && (Number.isNaN(from) || Number.isNaN(to))) {
      return res.status(400).json({ error: 'since (and until, if given) must be a date' });
    }
    try {
      const source = undo ? 'subscribers:paused' : 'subscribers:emails';
      const target = undo ? 'subscribers:emails' : 'subscribers:paused';
      const matches = [];
      for (const email of (await redis.smembers(source)) || []) {
        if (undo) { matches.push(email); continue; }
        if (keep.has(email)) continue;
        const raw = await redis.get(`sub:${email}`);
        if (!raw) continue;
        const sub = typeof raw === 'string' ? JSON.parse(raw) : raw;
        const created = Date.parse(sub.created);
        if (!sub.confirmedAt && created >= from && created <= to) matches.push(email);
      }
      if (apply === true) {
        for (const email of matches) {
          await redis.sadd(target, email);
          await redis.srem(source, email);
        }
      }
      return res.status(200).json({ ok: true, applied: apply === true, action: undo ? 'unpause' : 'pause', count: matches.length });
    } catch (err) {
      console.error('Pause error:', err.message);
      return res.status(500).json({ error: err.message });
    }
  }

  // ── GET: return subscriber count ──
  if (req.method === 'GET') {
    if (!redis) {
      return res.status(200).json({
        count: 0, storage: 'none', message: 'Redis not configured',
        debug: {
          hasKvUrl: !!process.env.KV_REST_API_URL,
          hasKvToken: !!process.env.KV_REST_API_TOKEN,
          hasUpstashUrl: !!process.env.UPSTASH_REDIS_REST_URL,
          hasUpstashToken: !!process.env.UPSTASH_REDIS_REST_TOKEN,
          hasRedisUrl: !!process.env.REDIS_URL,
        }
      });
    }
    try {
      const count = await redis.scard('subscribers:emails') || 0;
      res.setHeader('Cache-Control', 's-maxage=1800');
      return res.status(200).json({ count, storage: storeType });
    } catch (err) {
      return res.status(200).json({ count: 0, storage: 'error', type: storeType, detail: err.message });
    }
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  // ── Rate limiting: max 5 subscriptions per IP per hour ──
  const clientIP = (req.headers['x-forwarded-for'] || req.headers['x-real-ip'] || 'unknown').split(',')[0].trim();
  if (redis && clientIP !== 'unknown') {
    try {
      const rateKey = `ratelimit:sub:${clientIP}`;
      const attempts = await redis.incr(rateKey);
      if (attempts === 1) await redis.expire(rateKey, 3600); // 1 hour window
      if (attempts > 5) {
        console.warn(`Rate limited: ${clientIP} (${attempts} attempts)`);
        return res.status(429).json({ error: 'Too many requests. Please try again later.' });
      }
    } catch (e) { /* rate limit is best-effort, don't block if Redis fails */ }
  }

  // ── POST: request a subscription ──
  const { email, city, date, flexibility, source, website, elapsed } = req.body || {};

  // Honeypot: hidden field that people never see. Answer as if it worked.
  if (website) return res.status(200).json(GENERIC_OK);

  if (typeof email !== 'string' || email.length > 254 || !/^[^\s@<>"]+@[^\s@<>"]+\.[a-z]{2,}$/i.test(email.trim())) {
    return res.status(400).json({ error: 'Valid email address required' });
  }
  if (ROLE_ADDRESS.test(email.trim())) {
    return res.status(400).json({ error: 'Please use a personal email address' });
  }
  // Relocamp's form lives elsewhere and does not send `elapsed`. An error rather than a silent
  // drop, so a real visitor (fast, or on a page cached before this check) can try again.
  if (source !== 'relocamp' && !(elapsed >= MIN_ELAPSED_MS)) {
    return res.status(400).json({ error: 'Please refresh the page and try again' });
  }
  if (!redis) return res.status(503).json({ error: 'Sign-up is temporarily unavailable' });

  const normalizedEmail = email.toLowerCase().trim();
  // Normalize city to canonical English slug (e.g. "Lisboa" → "lisbon", "München" → "munich")
  // so the cron job and deal-matching always work against a consistent value.
  const rawCity = typeof city === 'string' ? city.trim().slice(0, 80) : '';
  const parsedFlex = parseInt(flexibility, 10);
  const pending = {
    email: normalizedEmail,
    city: rawCity ? normalizeCitySlug(rawCity) : 'any',
    nonEU: isNonEU(rawCity),
    date: /^\d{4}-\d{2}-\d{2}$/.test(date || '') ? date : null,
    flexibility: parsedFlex >= 0 && parsedFlex <= 60 ? parsedFlex : 7,
    source: source === 'relocamp' ? 'relocamp' : 'movacamper',
    requestedAt: new Date().toISOString(),
  };

  const cooldownKey = `confirm:cooldown:${normalizedEmail}`;
  const capKey = `confirm:sent:${pending.requestedAt.slice(0, 10)}`;
  const token = randomBytes(24).toString('hex');
  try {
    // Same answer as a fresh request, so this doesn't reveal who already signed up.
    if (await redis.get(cooldownKey)) return res.status(200).json(GENERIC_OK);

    const sentToday = await redis.incr(capKey);
    if (sentToday === 1) await redis.expire(capKey, 2 * 24 * 3600);
    if (sentToday > CONFIRM_DAILY_CAP) {
      console.warn('Confirmation mail cap reached');
      return res.status(429).json({ error: 'Too many sign-ups right now. Please try again tomorrow' });
    }

    await redis.set(`pending:${token}`, JSON.stringify(pending));
    await redis.expire(`pending:${token}`, PENDING_TTL);
    const result = await sendEmail(buildConfirmEmail(pending, token));
    if (!result.sent) {
      await redis.del(`pending:${token}`);
      await redis.decr(capKey);
      console.error('Confirmation email NOT sent:', result.reason || 'unknown reason');
      return res.status(502).json({ error: 'We could not send the confirmation email' });
    }
    await redis.set(cooldownKey, '1');
    await redis.expire(cooldownKey, CONFIRM_COOLDOWN);
    return res.status(200).json(GENERIC_OK);
  } catch (err) {
    console.error('Subscribe error:', err.message);
    return res.status(500).json({ error: 'Something went wrong' });
  }
}

// Turns a confirmed request into an active subscriber and sends the welcome email.
async function activateSubscriber(redis, pending) {
  const { email, city, date, flexibility, source, nonEU } = pending;
  const now = new Date().toISOString();
  const raw = await redis.get(`sub:${email}`);
  const existing = raw ? (typeof raw === 'string' ? JSON.parse(raw) : raw) : null;
  const subscription = {
    created: now, emailCount: 0, lastEmailed: null, digestSent: false,
    ...(existing || {}),
    email, city, date, flexibility, source, status: 'active', confirmedAt: now,
  };

  await redis.set(`sub:${email}`, JSON.stringify(subscription));
  await redis.srem('subscribers:paused', email);
  const added = await redis.sadd('subscribers:emails', email);
  await logEvent(redis, email, 'subscribed', { city, source, confirmed: true });
  if (!added) return; // was already active: only the preferences changed

  // Counted here, not in the browser, so "New subs" matches the growth of the total.
  const statKey = `${source === 'relocamp' ? 'relo:' : ''}stats:evt:subscribe:${now.slice(0, 10)}`;
  await redis.incr(statKey);
  await redis.expire(statKey, STATS_TTL);
  await notify(`New ${source === 'relocamp' ? 'Relocamp' : 'Movacamper'} subscriber!`, 'See the dashboard for details.', 'envelope');

  // The subscription is stored; a failing welcome email must not undo that.
  try {
    const type = nonEU ? 'welcome-non-eu' : 'welcome';
    const welcomeEmail = nonEU ? buildNonEUWelcomeEmail(subscription) : buildWelcomeEmail(subscription);
    if (source === 'relocamp') welcomeEmail.fromName = 'Relocamp';
    const result = await sendEmail(welcomeEmail);
    if (!result.sent) {
      console.error('Welcome email NOT sent:', result.reason || 'unknown reason');
      return;
    }
    const sentAt = new Date().toISOString();
    await redis.lpush('email:sent-log', JSON.stringify({ to: email, subject: welcomeEmail.subject, type, sentAt }));
    await redis.ltrim('email:sent-log', 0, 499); // keep last 500
    subscription.emailCount = (subscription.emailCount || 0) + 1; // welcome counts as first email
    subscription.lastEmailed = sentAt;
    await redis.set(`sub:${email}`, JSON.stringify(subscription));
    await logEvent(redis, email, 'welcome-sent', { type });
  } catch (err) {
    console.error('Welcome email error:', err.message);
  }
}
