// Paid sponsor slot for subscriber emails (deal alerts + weekly digest).
//
// Revenue stream that does not depend on any affiliate programme: a relocation
// or rental company, campsite, insurer etc. books the slot directly with Frank
// (see /advertise). The slot is configured with one Vercel env var, so no code
// change is needed per booking:
//
//   SPONSOR_SLOT='{"name":"Acme Campers","headline":"10% off your first trip",
//     "text":"Short line about the offer.","url":"https://acme.example/offer",
//     "cta":"See the offer","until":"2027-01-31"}'
//
// Empty, invalid or expired config renders nothing. Always labelled
// "Sponsored" and the link carries rel="sponsored".

function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#039;');
}

export function getSponsor(raw = process.env.SPONSOR_SLOT, now = new Date()) {
  if (!raw) return null;
  let s;
  try { s = JSON.parse(raw); } catch { return null; }
  if (!s || typeof s !== 'object') return null;
  if (!s.name || !s.headline || !/^https:\/\//i.test(String(s.url || ''))) return null;
  if (s.until) {
    const end = new Date(`${s.until}T23:59:59Z`);
    if (Number.isNaN(end.getTime()) || now > end) return null;
  }
  return s;
}

function withUtm(url, campaign) {
  try {
    const u = new URL(url);
    if (!u.searchParams.has('utm_source')) u.searchParams.set('utm_source', 'movacamper');
    if (!u.searchParams.has('utm_medium')) u.searchParams.set('utm_medium', 'email');
    if (!u.searchParams.has('utm_campaign')) u.searchParams.set('utm_campaign', campaign);
    return u.toString();
  } catch {
    return url;
  }
}

export function sponsorBlockHtml(campaign, sponsor = getSponsor()) {
  if (!sponsor) return '';
  const href = esc(withUtm(sponsor.url, campaign));
  return `<div style="border:1px solid #e5e7eb;border-radius:8px;padding:16px;margin:12px 0;text-align:center">
  <p style="font-size:11px;letter-spacing:.05em;text-transform:uppercase;color:#9ca3af;margin:0 0 6px">Sponsored · ${esc(sponsor.name)}</p>
  <p style="font-size:14px;font-weight:600;color:#1f2937;margin:0 0 8px">${esc(sponsor.headline)}</p>
  ${sponsor.text ? `<p style="font-size:13px;color:#6b7280;margin:0 0 12px">${esc(sponsor.text)}</p>` : ''}
  <a href="${href}" rel="sponsored noopener" style="display:inline-block;background:#1f2937;color:#fff;padding:10px 24px;border-radius:6px;text-decoration:none;font-size:13px;font-weight:600">${esc(sponsor.cta || 'Learn more')} →</a>
</div>\n`;
}
