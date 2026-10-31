// Vercel Cron — Daily Subscriber Deal Matcher v4
// Runs at 08:00 UTC daily. Matches subscribers to live deals from ALL providers.
//
// Matching:
//   - Pickup match: deal departs from sub's city OR nearby (within 300km).
//   - Drop-off match: deal ENDS in sub's city OR nearby (within 300km).
//     Uses a global pool pre-fetched from HUB_CITIES so we can spot deals from
//     anywhere that happen to terminate in the sub's region.
//
// Throttling:
//   - Normal: max 2 emails/week per sub (3.5d minimum gap). Welcome doesn't count.
//   - PERFECT-DEAL OVERRIDE: if at least one matched deal is "perfect" — pickup OR
//     drop-off within 50km AND date within sub's window + (flexibility + 2) days —
//     we bypass the throttle and send ASAP. Perfect deals appear first in the email.
//
// No drafts:
//   - In AUTO_SEND mode the cron never creates drafts. If we have no deals
//     anywhere near the sub's region today, we silently skip and try again
//     tomorrow (Scenario 3). If deals exist in the sub's own city/region but
//     none match their date window, we DO email — asking if they're flexible
//     (Scenario 2.6) — since that's a real, actionable deal, not nothing.
//   - Non-EU subs are handled by the same pipeline (no special-case draft). In
//     practice they get nothing unless a perfect deal somehow matches.
//
// Auto-send log visible in dashboard via email:auto-sent-log Redis key.

const AUTO_SEND = true;           // flip to false to revert to draft-only mode
const MIN_DAYS_BETWEEN = 3.5;     // max 2 emails per week per subscriber
const AUTO_SEND_LOG_KEY = 'email:auto-sent-log';
const AUTO_SEND_LOG_MAX = 200;    // keep last 200 entries

async function getEmailHelpers() {
  const mod = await import('../_lib/email.js');
  return mod;
}

async function getSearchCore() {
  const mod = await import('../_lib/search-core.js');
  return mod;
}

async function getHistory() {
  const mod = await import('../_lib/history.js');
  return mod;
}

// ── Redis helper ──
async function getRedis() {
  if (process.env.KV_REST_API_URL && process.env.KV_REST_API_TOKEN) {
    const { Redis } = await import('@upstash/redis');
    return new Redis({ url: process.env.KV_REST_API_URL, token: process.env.KV_REST_API_TOKEN });
  }
  if (process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN) {
    const { Redis } = await import('@upstash/redis');
    return new Redis({ url: process.env.UPSTASH_REDIS_REST_URL, token: process.env.UPSTASH_REDIS_REST_TOKEN });
  }
  if (process.env.REDIS_URL) {
    try {
      const Redis = (await import('ioredis')).default;
      const client = new Redis(process.env.REDIS_URL, {
        maxRetriesPerRequest: 1, connectTimeout: 5000, lazyConnect: true,
      });
      await client.connect();
      return client;
    } catch (e) { /* fall through */ }
  }
  return null;
}

// Alerts Frank when the Imoova global pool has been empty for 2+ consecutive
// days — the exact signature of the May/June 17-day blackout that went
// unnoticed until Frank spotted it himself. Self-clearing: the "already sent"
// flag is removed once the pool recovers, so a future blackout alerts again.
async function checkInventoryBlackout(redis, todayDate, todayGlobalUnique) {
  const BLACKOUT_FLAG_KEY = 'alert:imoova-blackout-sent';
  try {
    if (todayGlobalUnique >= 1) {
      await redis.del(BLACKOUT_FLAG_KEY);
      return;
    }
    const yesterday = new Date(Date.now() - 24 * 3600 * 1000).toISOString().slice(0, 10);
    const prevRaw = await redis.get(`stats:imoova_pool:${yesterday}`);
    const prev = prevRaw ? (typeof prevRaw === 'string' ? JSON.parse(prevRaw) : prevRaw) : null;
    const prevGlobalUnique = prev ? (prev.global_unique_deals ?? 0) : null;
    if (prevGlobalUnique === null || prevGlobalUnique >= 1) return; // only 1 bad day so far — wait for confirmation

    const alreadySent = await redis.get(BLACKOUT_FLAG_KEY);
    if (alreadySent) return; // already alerted for this ongoing blackout

    const FROM = process.env.BRIEFING_FROM || 'briefing@movacamper.com';
    const TO = process.env.BRIEFING_TO || 'snelders.f@gmail.com';
    const sendRes = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${process.env.RESEND_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: FROM,
        to: TO,
        subject: '🚨 Imoova pool empty 2 days in a row — possible blackout',
        html: `<p>The global Imoova EU relocations pool has shown <strong>0 unique deals</strong> for two consecutive days (${yesterday} and ${todayDate}).</p>
<p>This is the same pattern as the May/June scraper blackout, where Imoova changed their page structure and our parser silently stopped matching anything for 17 days.</p>
<p>Check: <a href="https://www.imoova.com/relocations?region=EU">https://www.imoova.com/relocations?region=EU</a> loads deals in a browser? If yes, the scraper regex in api/lib/search-core.js likely needs an update for a structure change.</p>`,
      }),
    });
    if (sendRes.ok) {
      await redis.set(BLACKOUT_FLAG_KEY, '1', 'EX', 14 * 24 * 3600);
      console.log('[cron] Sent Imoova blackout alert');
    } else {
      console.error('[cron] Blackout alert send failed:', await sendRes.json().catch(() => null));
    }
  } catch (e) {
    console.log('[cron] blackout check failed:', e.message);
  }
}

module.exports = async function handler(req, res) {
  const authHeader = req.headers.authorization;
  const token = req.query.token;
  // Vercel sends Authorization: Bearer ${CRON_SECRET} only when CRON_SECRET env
  // var is configured. We require CRON_SECRET to actually be set before trusting
  // a Bearer match — otherwise an attacker could send "Bearer undefined" and pass.
  const cronSecret = process.env.CRON_SECRET;
  const isVercelCronBearer = !!cronSecret && authHeader === `Bearer ${cronSecret}`;
  // Vercel also stamps every cron-triggered invocation with `x-vercel-cron: 1`.
  // Without CRON_SECRET configured (current state), this is our authentication
  // hook for the scheduled fire. The endpoint is idempotent with built-in
  // throttles + dedupe, so an external actor forcing an extra run does no harm
  // beyond what DASH_TOKEN already permits.
  const isVercelCronHeader = req.headers['x-vercel-cron'] === '1';
  const dashToken = process.env.DASH_TOKEN;
  const isDashboard = !!dashToken && token === dashToken;

  if (!isVercelCronBearer && !isVercelCronHeader && !isDashboard) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  const redis = await getRedis();
  if (!redis) return res.status(200).json({ ok: false, reason: 'no redis' });

  const now = new Date();
  const results = { sent: 0, drafts: 0, skipped: 0, errors: 0, details: [] };

  // ── Auto-send helper ──
  // Sends email directly if AUTO_SEND=true and deals are fresh.
  // Falls back to draft if send fails. Logs all auto-sends for dashboard.
  async function autoSendOrDraft(sub, emailData, draftPayload, dealFingerprints = []) {
    // Freshness check: skip if all current deals were already in the last email
    if (dealFingerprints.length > 0 && sub.lastSentDealIds && sub.lastSentDealIds.length > 0) {
      const newDeals = dealFingerprints.filter(f => !sub.lastSentDealIds.includes(f));
      if (newDeals.length === 0) {
        results.skipped++;
        results.details.push({ email: sub.email, reason: 'no new deals since last email' });
        return 'skipped';
      }
    }

    if (AUTO_SEND) {
      // Daily Resend cap (shared with weekly-digest) — over it, retry next cron run
      if (!(await reserveDailyEmailSlot(redis))) {
        results.skipped++;
        results.details.push({ email: sub.email, reason: 'deferred (daily email cap)' });
        return 'deferred';
      }
      const sendResult = await sendEmail({
        to: sub.email,
        subject: emailData.subject,
        html: emailData.html,
        fromName: draftPayload.fromName,
      });

      if (sendResult.sent) {
        // Update subscriber record
        sub.lastEmailed = now.toISOString();
        sub.emailCount = (sub.emailCount || 0) + 1;
        if (dealFingerprints.length > 0) sub.lastSentDealIds = dealFingerprints.slice(0, 20);
        await redis.set(`sub:${sub.email}`, JSON.stringify(sub));
        // Log for dashboard
        await redis.lpush(AUTO_SEND_LOG_KEY, JSON.stringify({
          email: sub.email, city: sub.city || 'any',
          type: draftPayload.type, deals: draftPayload.deals?.length || 0,
          matchCount: draftPayload.matchCount || (draftPayload.deals?.length || 0),
          perfectCount: draftPayload.perfectCount || 0,
          subject: emailData.subject, ts: now.toISOString(),
        }));
        await redis.ltrim(AUTO_SEND_LOG_KEY, 0, AUTO_SEND_LOG_MAX - 1);
        results.sent++;
        results.details.push({ email: sub.email, action: `auto-sent: ${draftPayload.type} (${draftPayload.deals?.length || 0} deals)` });
        return 'sent';
      }
      // Send failed — log and skip (drafts retired; next cron retries)
      await releaseDailyEmailSlot(redis);
      results.errors++;
      results.details.push({ email: sub.email, action: `send-failed: ${draftPayload.type}`, reason: sendResult.reason });
      return 'error';
    }

    // AUTO_SEND off (manual mode) — keep drafting so Frank can review.
    await redis.set(`draft:${sub.email}`, JSON.stringify(draftPayload));
    await redis.sadd('email:drafts', sub.email);
    results.drafts++;
    results.details.push({ email: sub.email, action: `draft: ${draftPayload.type}` });
    return 'draft';
  }

  const {
    buildDealAlertEmail, buildDigestEmail,
    buildNearbyAlertEmail, buildDateFlexAlertEmail, sendEmail,
    reserveDailyEmailSlot, releaseDailyEmailSlot,
  } = await getEmailHelpers();

  const {
    normalizeCitySlug, fetchAllDealsForCity, matchDealsToDate,
    HUB_CITIES, fetchImoovaPage, parseImoovaHtml, capitalize,
    cityRegionMap, isPerfectDeal,
  } = await getSearchCore();

  const { logEvent } = await getHistory();

  const apiKey = process.env.ANTHROPIC_API_KEY;

  try {
    const emails = await redis.smembers('subscribers:emails');
    if (!emails || emails.length === 0) {
      return res.status(200).json({ ok: true, message: 'No subscribers', results });
    }

    const pipe = redis.pipeline();
    for (const email of emails) pipe.get(`sub:${email}`);
    const rawResults = await pipe.exec();
    const subResults = rawResults.map(r => Array.isArray(r) ? r[1] : r);

    const subscribers = [];
    for (let i = 0; i < emails.length; i++) {
      try {
        const data = typeof subResults[i] === 'string' ? JSON.parse(subResults[i]) : subResults[i];
        if (data && data.status !== 'unsubscribed') subscribers.push(data);
      } catch (e) { /* skip broken records */ }
    }

    // Group subscribers by normalized city slug (same city = one search)
    const cityGroups = new Map(); // slug → [subscriber, ...]
    const genericSubs = [];

    for (const sub of subscribers) {
      const hasCity = sub.city && sub.city !== 'any';
      if (hasCity) {
        const slug = normalizeCitySlug(sub.city);
        if (!cityGroups.has(slug)) cityGroups.set(slug, []);
        cityGroups.get(slug).push(sub);
      } else {
        genericSubs.push(sub);
      }
    }

    // ── Process city-specific subscribers (grouped by city) ──
    const dealCache = new Map(); // slug → { exact, nearby }
    let cityGroupsProcessed = 0;

    // Pre-fetch HUB_CITIES once so we have a global pool to find drop-off matches
    // (deals ENDING in a subscriber's region, not just starting there).
    const globalDealPool = [];
    await Promise.all(HUB_CITIES.map(async hub => {
      try {
        const result = await fetchAllDealsForCity(hub, { radiusKm: 0, timeoutMs: 5000, apiKey: apiKey || null });
        dealCache.set(hub, result);
        for (const d of (result.exact || [])) {
          // Tag origin so we know where each deal was fetched from (debug + dedupe)
          globalDealPool.push({ ...d, _origin: hub });
        }
      } catch (e) { /* best-effort */ }
    }));

    // Inventory snapshot — daily record of what Imoova's EU pool looked like
    // when this cron ran. Lets the dashboard show if upstream inventory is thin
    // (the actual reason for low send-volume) vs our own scraper/throttle bugs.
    // Best-effort: a snapshot write must never block the email-send flow below.
    try {
      // ── (1) cron-pool snapshot: dedupe HUB_CITIES results
      const cronOrigins = {};
      const cronDestinations = {};
      const cronSeen = new Set();
      for (const d of globalDealPool) {
        const fp = `${(d.from||'').toLowerCase()}-${(d.to||'').toLowerCase()}-${d.date_range||''}`;
        if (cronSeen.has(fp)) continue;
        cronSeen.add(fp);
        const o = (d.from || '').toLowerCase().trim();
        const t = (d.to || '').toLowerCase().trim();
        if (o) cronOrigins[o] = (cronOrigins[o] || 0) + 1;
        if (t) cronDestinations[t] = (cronDestinations[t] || 0) + 1;
      }

      // ── (2) global-pool snapshot: parse Imoova's full EU page once.
      // fetchImoovaPage is cached (60s) so this hits memory, not Imoova.
      // This catches origin cities that AREN'T in HUB_CITIES (Florence,
      // Oslo, Nantes, …) — the honest "what does Imoova have at all" view.
      const globalOrigins = {};
      const globalDestinations = {};
      let globalUnique = 0;
      try {
        const { html } = await fetchImoovaPage('global', 5000);
        if (html) {
          const all = parseImoovaHtml(html);
          const globalSeen = new Set();
          for (const d of all) {
            const fp = `${(d.from||'').toLowerCase()}-${(d.to||'').toLowerCase()}-${d.date_range||''}`;
            if (globalSeen.has(fp)) continue;
            globalSeen.add(fp);
            const o = (d.from || '').toLowerCase().trim();
            const t = (d.to || '').toLowerCase().trim();
            if (o) globalOrigins[o] = (globalOrigins[o] || 0) + 1;
            if (t) globalDestinations[t] = (globalDestinations[t] || 0) + 1;
          }
          globalUnique = globalSeen.size;
        }
      } catch (e) {
        console.log('[cron] global-pool snapshot failed:', e.message);
      }

      const todayDate = now.toISOString().slice(0, 10);
      const snapshot = {
        date: todayDate,
        ts: now.toISOString(),
        // Cron view: what HUB_CITIES-filtered pool looked like (what subs were actually matched against)
        unique_deals: cronSeen.size,
        raw_pool_size: globalDealPool.length,
        origins: cronOrigins,
        destinations: cronDestinations,
        // Global view: full Imoova EU page (catches non-HUB origins too)
        global_unique_deals: globalUnique,
        global_origins: globalOrigins,
        global_destinations: globalDestinations,
      };
      await redis.set(`stats:imoova_pool:${todayDate}`, JSON.stringify(snapshot), 'EX', 90 * 24 * 3600);
      await checkInventoryBlackout(redis, todayDate, globalUnique);
    } catch (e) {
      console.log('[cron] inventory snapshot failed:', e.message);
    }

    // Pre-check which subscribers already have drafts, so we can skip entire city groups
    const existingDrafts = new Set();
    try {
      const draftEmails = await redis.smembers('email:drafts');
      if (draftEmails) draftEmails.forEach(e => existingDrafts.add(e));
    } catch (e) { /* best-effort */ }

    // Sort city groups: prioritize groups with subscribers who need drafts
    const sortedCityGroups = [...cityGroups.entries()].sort((a, b) => {
      const aNeedsDraft = a[1].some(s => !existingDrafts.has(s.email));
      const bNeedsDraft = b[1].some(s => !existingDrafts.has(s.email));
      if (aNeedsDraft && !bNeedsDraft) return -1;
      if (!aNeedsDraft && bNeedsDraft) return 1;
      return 0;
    });

    for (const [citySlug, subs] of sortedCityGroups) {
      // Skip entire city group if all subscribers already have pending drafts — manual mode only
      if (!AUTO_SEND) {
        const needsDraft = subs.some(s => !existingDrafts.has(s.email));
        if (!needsDraft) {
          for (const sub of subs) {
            results.skipped++;
            results.details.push({ email: sub.email, reason: 'draft already pending' });
          }
          continue; // Does NOT count toward batch limit
        }
      }

      // Timeout safety: max 60 city groups per cron run. Was 15 until 20 juli —
      // with a fixed (non-rotating) processing order that silently starved every
      // group past #15 forever (confirmed: madrid/faro sat past the cutoff for
      // days with live matching deals and zero sends). Raised now that all
      // current subscriber cities are in HUB_CITIES, so the per-group exact-deal
      // check is Imoova-only (shared 60s-cached fetch, ~free) rather than hitting
      // the live per-city Haiku web-search fallback — so more groups per run no
      // longer means meaningfully more time or API cost.
      if (cityGroupsProcessed >= 60) {
        for (const sub of subs) {
          results.skipped++;
          results.details.push({ email: sub.email, reason: 'deferred (batch limit)' });
        }
        continue;
      }

      // Fetch deals for this city (all providers + nearby) — cached per city
      if (!dealCache.has(citySlug)) {
        try {
          const cityResult = await fetchAllDealsForCity(citySlug, {
            radiusKm: 300,
            timeoutMs: 5000,
            apiKey: apiKey || null,
          });
          dealCache.set(citySlug, cityResult);
        } catch (e) {
          console.error(`Deal fetch error for ${citySlug}:`, e.message);
          // Do NOT silently proceed — flag every subscriber in this group as an error
          // so they are retried next cron run rather than receiving a false no-match draft.
          for (const sub of subs) {
            results.errors++;
            results.details.push({ email: sub.email, reason: 'deal fetch error', city: citySlug, error: e.message });
          }
          cityGroupsProcessed++;
          continue; // skip to next city group
        }
      }
      cityGroupsProcessed++;

      const { exact, nearby } = dealCache.get(citySlug);

      // Process each subscriber in this city group
      for (const sub of subs) {
        try {
          const subSource = sub.source || 'movacamper';
          const brandName = subSource === 'relocamp' ? 'Relocamp' : 'Movacamper';

          // Drop-off pool: deals from the global hub pool whose `to` is in sub's region
          // (300 km radius, same as nearby pickups). Avoids double-counting deals
          // already in `exact` (their pickup is the sub's own city).
          const subRegion = cityRegionMap(sub.city, 300);
          const sameCityKeys = new Set((exact || []).map(d => `${d.from}-${d.to}-${d.date_range || ''}`));
          const dropOffDeals = globalDealPool.filter(d => {
            const toSlug = normalizeCitySlug(d.to || '');
            if (!subRegion.has(toSlug)) return false;
            const key = `${d.from}-${d.to}-${d.date_range || ''}`;
            return !sameCityKeys.has(key);
          });

          // Combined exact-region candidates (pickup in city + drop-off in region)
          const exactCandidates = [...(exact || []), ...dropOffDeals];
          const matchedDeals = matchDealsToDate(exactCandidates, sub.date, sub.flexibility);
          const perfectDeals = matchedDeals.filter(d => isPerfectDeal(d, sub));

          // Throttle: max 2/week (3.5d gap). Welcome (emailCount===1) doesn't count.
          // BYPASSED if at least one perfect deal hit (perfect = within 50km + dates ±2d on flex).
          if (perfectDeals.length === 0 && sub.lastEmailed && (sub.emailCount || 0) > 1) {
            const daysSince = (now - new Date(sub.lastEmailed)) / (1000 * 60 * 60 * 24);
            if (daysSince < MIN_DAYS_BETWEEN) {
              results.skipped++;
              results.details.push({ email: sub.email, reason: `emailed ${Math.floor(daysSince)}d ago` });
              continue;
            }
          }

          // ── Scenario 1: Exact/drop-off region match ──
          if (matchedDeals.length > 0) {
            // Perfect deals get top billing in the email
            const orderedDeals = [
              ...perfectDeals,
              ...matchedDeals.filter(d => !perfectDeals.includes(d)),
            ];
            const emailData = buildDealAlertEmail(sub, orderedDeals);
            const dealFingerprints = orderedDeals.map(d => `${d.from}-${d.to}-${d.date_range}`);
            const draft = {
              to: sub.email, subject: emailData.subject, html: emailData.html,
              type: 'deal-alert', city: sub.city,
              deals: orderedDeals.slice(0, 5).map(d => ({
                from: d.from, to: d.to, price: d.price, date_range: d.date_range, provider: d.provider || 'partner',
              })),
              matchCount: orderedDeals.length,
              perfectCount: perfectDeals.length,
              created: now.toISOString(), status: 'draft',
              source: subSource, fromName: brandName,
            };
            const outcome = await autoSendOrDraft(sub, emailData, draft, dealFingerprints);
            if (outcome === 'sent' || outcome === 'draft') {
              await logEvent(redis, sub.email, outcome === 'sent' ? 'deal-alert-sent' : 'deal-alert-drafted', {
                city: sub.city, matchCount: orderedDeals.length,
                perfectCount: perfectDeals.length,
                providers: [...new Set(orderedDeals.map(d => d.provider || 'partner'))],
              });
            }
            continue;
          }

          // ── Scenario 2: Nearby city match ──
          // Filter nearby deals by subscriber's date preference
          const nearbyWithDateMatch = nearby
            .map(group => ({
              ...group,
              deals: matchDealsToDate(group.deals, sub.date, sub.flexibility),
            }))
            .filter(group => group.deals.length > 0);

          if (nearbyWithDateMatch.length > 0) {
            const emailData = buildNearbyAlertEmail(sub, nearbyWithDateMatch);
            const totalNearby = nearbyWithDateMatch.reduce((s, g) => s + g.deals.length, 0);
            const nearbyDeals = nearbyWithDateMatch.slice(0, 3).flatMap(g =>
              g.deals.slice(0, 2).map(d => ({
                from: d.from, to: d.to, price: d.price, date_range: d.date_range,
                nearbyCity: g.city, nearbyDistance: g.distance,
              }))
            );
            const dealFingerprints = nearbyDeals.map(d => `${d.from}-${d.to}-${d.date_range}`);
            const draft = {
              to: sub.email, subject: emailData.subject, html: emailData.html,
              type: 'nearby-alert', city: sub.city,
              deals: nearbyDeals,
              matchCount: totalNearby,
              created: now.toISOString(), status: 'draft',
              source: subSource, fromName: brandName,
            };
            const outcome = await autoSendOrDraft(sub, emailData, draft, dealFingerprints);
            if (outcome === 'sent' || outcome === 'draft') {
              await logEvent(redis, sub.email, outcome === 'sent' ? 'nearby-alert-sent' : 'nearby-alert-drafted', {
                city: sub.city, nearbyCities: nearbyWithDateMatch.map(g => `${g.city} (${g.distance}km)`),
                totalDeals: totalNearby,
              });
            }
            continue;
          }

          // ── Scenario 2.6: exact-region deals exist, but none match sub's dates ──
          // Different from "no match anywhere" (Scenario 3): there IS a real deal in
          // their own city/region, just outside their stated date window. Worth asking
          // if they're flexible rather than staying silent. Freshness-checked the same
          // way as other sends (autoSendOrDraft skips if these exact deals were already
          // sent last time), so this won't re-nag daily about the same stale listing.
          if (exactCandidates.length > 0) {
            const emailData = buildDateFlexAlertEmail(sub, exactCandidates);
            const dealFingerprints = exactCandidates.slice(0, 5).map(d => `${d.from}-${d.to}-${d.date_range}`);
            const draft = {
              to: sub.email, subject: emailData.subject, html: emailData.html,
              type: 'date-flex-alert', city: sub.city,
              deals: exactCandidates.slice(0, 5).map(d => ({
                from: d.from, to: d.to, price: d.price, date_range: d.date_range, provider: d.provider || 'partner',
              })),
              matchCount: exactCandidates.length,
              created: now.toISOString(), status: 'draft',
              source: subSource, fromName: brandName,
            };
            const outcome = await autoSendOrDraft(sub, emailData, draft, dealFingerprints);
            if (outcome === 'sent' || outcome === 'draft') {
              await logEvent(redis, sub.email, outcome === 'sent' ? 'date-flex-alert-sent' : 'date-flex-alert-drafted', {
                city: sub.city, matchCount: exactCandidates.length,
              });
            }
            continue;
          }

          // ── Scenario 2.5: >7 days no contact → nearby-alert ignoring date preference ──
          // If subscriber hasn't heard from us in 7+ days and nearby cities have deals
          // (even if dates don't match), auto-send a nearby-alert as re-engagement.
          const daysSinceLastEmail = sub.lastEmailed
            ? (now - new Date(sub.lastEmailed)) / (1000 * 60 * 60 * 24)
            : 999;
          const nearbyAnyDate = nearby.filter(g => g.deals.length > 0);

          if (nearbyAnyDate.length > 0 && daysSinceLastEmail >= 7) {
            const emailData = buildNearbyAlertEmail(sub, nearbyAnyDate);
            const totalNearby = nearbyAnyDate.reduce((s, g) => s + g.deals.length, 0);
            const nearbyDeals = nearbyAnyDate.slice(0, 3).flatMap(g =>
              g.deals.slice(0, 2).map(d => ({
                from: d.from, to: d.to, price: d.price, date_range: d.date_range,
                nearbyCity: g.city, nearbyDistance: g.distance,
              }))
            );
            const dealFingerprints = nearbyDeals.map(d => `${d.from}-${d.to}-${d.date_range}`);
            const draft = {
              to: sub.email, subject: emailData.subject, html: emailData.html,
              type: 'nearby-alert', city: sub.city,
              deals: nearbyDeals,
              matchCount: totalNearby,
              created: now.toISOString(), status: 'draft',
              source: subSource, fromName: brandName,
            };
            const outcome = await autoSendOrDraft(sub, emailData, draft, dealFingerprints);
            if (outcome === 'sent' || outcome === 'draft') {
              await logEvent(redis, sub.email, outcome === 'sent' ? 'nearby-alert-sent' : 'nearby-alert-drafted', {
                city: sub.city, nearbyCities: nearbyAnyDate.map(g => `${g.city} (${g.distance}km)`),
                totalDeals: totalNearby, trigger: 're-engage-7d',
              });
            }
            continue;
          }

          // ── Scenario 3: No match anywhere → silently skip (no drafts) ──
          // System decides Y/N. If we have nothing for them today, we wait until
          // tomorrow's cron finds something. No "we have nothing yet" emails.
          results.skipped++;
          results.details.push({ email: sub.email, reason: 'no deals in region today' });

        } catch (err) {
          results.errors++;
          results.details.push({ email: sub.email, error: err.message });
        }
      }
    }

    // ── Generic subscribers: one-time intro digest only ──
    // Recurring weekly sends are owned solely by api/cron/weekly-digest.js (Wednesdays).
    // This loop used to also resend every Monday, which duplicated weekly-digest.js's
    // send with no shared dedup key — subscribers were getting the same digest twice
    // a week. Now it fires exactly once per subscriber, right after signup. Filtering
    // here (rather than skipping inside the loop) also avoids a no-op iteration + log
    // entry for every already-handled generic subscriber on every single daily run.
    const introSubs = genericSubs.filter(sub => !sub.digestSent);
    for (const sub of introSubs) {
      try {
        // Only block on existing draft in manual mode
        if (!AUTO_SEND) {
          const existingDraft = await redis.get(`draft:${sub.email}`);
          if (existingDraft) {
            results.skipped++;
            results.details.push({ email: sub.email, reason: 'draft already pending' });
            continue;
          }
        }

        // Same welcome-exception for generic/digest subs
        if (sub.lastEmailed && (sub.emailCount || 0) > 1) {
          const daysSince = (now - new Date(sub.lastEmailed)) / (1000 * 60 * 60 * 24);
          if (daysSince < 7) {
            results.skipped++;
            results.details.push({ email: sub.email, reason: `emailed ${Math.floor(daysSince)}d ago` });
            continue;
          }
        }

        const subSource = sub.source || 'movacamper';
        const brandName = subSource === 'relocamp' ? 'Relocamp' : 'Movacamper';

        let allDeals = [];
        const cityCounts = {};
        for (const hub of HUB_CITIES.slice(0, 5)) {
          if (!dealCache.has(hub)) {
            try {
              const { exact } = await fetchAllDealsForCity(hub, { radiusKm: 0, timeoutMs: 5000, apiKey: apiKey || null });
              dealCache.set(hub, { exact, nearby: [] });
            } catch (e) {
              dealCache.set(hub, { exact: [], nearby: [] });
            }
          }
          const hubDeals = dealCache.get(hub).exact || [];
          allDeals.push(...hubDeals);
          if (hubDeals.length > 0) cityCounts[hub] = hubDeals.length;
        }

        const seen = new Set();
        const uniqueDeals = allDeals.filter(d => {
          const key = `${d.from}-${d.to}`;
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        });

        if (uniqueDeals.length > 0) {
          const topCity = Object.entries(cityCounts).sort((a, b) => b[1] - a[1])[0];
          const emailData = buildDigestEmail(sub, uniqueDeals.slice(0, 5), {
            totalDeals: uniqueDeals.length,
            topCity: topCity ? capitalize(topCity[0]) : null,
            topCityCount: topCity ? topCity[1] : 0,
          });
          const dealFingerprints = uniqueDeals.slice(0, 5).map(d => `${d.from}-${d.to}-${d.date_range}`);
          const draft = {
            to: sub.email, subject: emailData.subject, html: emailData.html,
            type: 'weekly-digest', city: 'all',
            deals: uniqueDeals.slice(0, 5).map(d => ({
              from: d.from, to: d.to, price: d.price, date_range: d.date_range,
            })),
            matchCount: uniqueDeals.length,
            created: now.toISOString(), status: 'draft',
            source: subSource, fromName: brandName,
          };
          const outcome = await autoSendOrDraft(sub, emailData, draft, dealFingerprints);
          if (outcome === 'sent' || outcome === 'draft') {
            await logEvent(redis, sub.email, outcome === 'sent' ? 'digest-sent' : 'digest-drafted', {
              totalDeals: uniqueDeals.length, intro: isFirstDigest,
            });
            // Mark digestSent so we don't re-create intro drafts every cron run.
            // Only on 'sent'/'draft' — NOT on 'error' (e.g. Resend outage), or a
            // transient send failure would permanently skip this subscriber's
            // intro digest since this branch only ever fires once (digestSent gate).
            try {
              sub.digestSent = true;
              await redis.set(`sub:${sub.email}`, JSON.stringify(sub));
            } catch (e) { /* best-effort */ }
          }
        } else {
          results.skipped++;
          results.details.push({ email: sub.email, reason: 'no deals for digest' });
        }
      } catch (err) {
        results.errors++;
        results.details.push({ email: sub.email, error: err.message });
      }
    }

    return res.status(200).json({ ok: true, results });
  } catch (err) {
    console.error('Cron error:', err);
    return res.status(500).json({ ok: false, error: err.message });
  }
}
