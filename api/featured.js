// Vercel Serverless — Movacamper Featured Deals API
// Powers "Browse all available deals", the no-results fallback cards and the
// "Deals available now" counter. Between 2026-09 (Imoova removed) and 2026-12
// this returned an empty list, so all three were blank. Source is now the same
// free, cached Roadsurfer Rally feed the search uses.

import { fetchRoadsurferDeals } from './_lib/search-core.js';

const DEFAULT_LIMIT = 30;
const MAX_LIMIT = 60;

// Soonest pickup first, taking one deal per departure city per round, so the
// first few cards show different cities instead of five from the same one.
export function pickFeatured(deals, limit = DEFAULT_LIMIT, today = new Date().toISOString().slice(0, 10)) {
  const byCity = new Map();
  deals
    .filter(d => d.from && d.to && !(d.date_end && d.date_end < today))
    .sort((a, b) => (a.date_start || '9999').localeCompare(b.date_start || '9999'))
    .forEach(d => {
      if (!byCity.has(d.from)) byCity.set(d.from, []);
      byCity.get(d.from).push(d);
    });

  const picked = [];
  const queues = [...byCity.values()];
  for (let round = 0; picked.length < limit && queues.some(q => q.length > round); round++) {
    for (const q of queues) {
      if (q[round] && picked.length < limit) picked.push(q[round]);
    }
  }
  return picked;
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(200).end();

  const requested = parseInt(req.query?.limit, 10);
  const limit = Math.min(requested > 0 ? requested : DEFAULT_LIMIT, MAX_LIMIT);
  const all = await fetchRoadsurferDeals(); // returns [] on failure, never throws
  const deals = pickFeatured(all, limit).map(d => ({
    from: d.from,
    to: d.to,
    price: d.price,
    date_range: d.date_range,
    vehicle: d.vehicle,
    provider: d.provider,
    url: d.url,
  }));

  // Don't let the CDN hold on to an empty answer from a failed fetch.
  res.setHeader('Cache-Control', deals.length > 0
    ? 's-maxage=1800, stale-while-revalidate=3600'
    : 's-maxage=60');

  return res.status(200).json({
    deals,
    hub: null,
    total_available: all.length,
    timestamp: new Date().toISOString(),
  });
}
