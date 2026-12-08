// "Imoova favour" subscriber email (dec 2026).
//
// One honest, personal ask to opted-in subscribers: if you ever book an Imoova
// relocation, please use Frank's affiliate link. No deals, no listings, no
// discount. The link itself is never hard-coded: it comes from the
// IMOOVA_AFF_URL env var (Frank's Rewardful link), and every email links to
// /api/go so clicks can be counted per A/B variant before redirecting there.
//
// Variant is assigned deterministically from a hash of the email, so a resend
// or preview always shows the same subscriber the same variant.

import { createHash } from 'node:crypto';
import { getUnsubUrl } from './email.js';

export const FAVOUR_CAMPAIGN = 'imoova-favour-dec26';

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

export function subRef(email) {
  return createHash('sha256').update(String(email).toLowerCase()).digest('hex').slice(0, 12);
}

export function pickFavourVariant(email) {
  const h = createHash('sha256').update('favour:' + String(email).toLowerCase()).digest();
  return h[0] % 2 === 0 ? 'A' : 'B';
}

export function favourClickUrl(email, variant) {
  const p = new URLSearchParams({ c: FAVOUR_CAMPAIGN, v: variant, r: subRef(email) });
  return `https://www.movacamper.com/api/go?${p.toString()}`;
}

export const FAVOUR_SUBJECTS = {
  A: 'A small favour (it costs you nothing)',
  B: 'Booking an Imoova relocation? One quick ask',
};

function shell(title, inner, unsubUrl) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${esc(title)}</title>
</head>
<body style="margin:0;padding:0;background:#f7f5f1;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#1f2937;line-height:1.6;">
<div style="max-width:560px;margin:0 auto;padding:24px 20px;">
  <div style="text-align:center;margin-bottom:24px;">
    <div style="font-family:Georgia,serif;font-size:1.5rem;color:#2d6a4f;font-weight:700;">Movacamper</div>
  </div>
${inner}
  <p style="font-size:12px;color:#9ca3af;line-height:1.55;margin:24px 0 0;"><em>This email contains an affiliate link: I earn a commission from Imoova if you book through it. You pay the same price.</em></p>
  <div style="text-align:center;margin-top:24px;padding-top:20px;border-top:1px solid #e5e7eb;">
    <a href="${esc(unsubUrl)}" style="font-size:12px;color:#9ca3af;text-decoration:underline;">Unsubscribe</a>
  </div>
</div>
</body>
</html>`;
}

const P = 'font-size:15px;color:#374151;margin:0 0 14px;';
const BTN = 'display:inline-block;background:#e8734a;color:#fff;padding:14px 30px;border-radius:8px;font-size:16px;font-weight:700;text-decoration:none;';

// A: the longer, personal "favour" story.
function variantA(sub, link) {
  const firstName = (sub?.name || '').trim().split(' ')[0];
  const greeting = firstName ? `Hi ${esc(firstName)},` : 'Hi there,';
  return `
  <p style="${P}">${greeting}</p>
  <p style="${P}">A quick, honest one from me, Frank, the person behind Movacamper.</p>
  <p style="${P}">You'll keep getting relocation alerts from us as usual. But many of you also book with Imoova directly, and I have a small favour to ask about that.</p>
  <p style="${P}"><strong>If you ever book an Imoova relocation, would you use this link?</strong></p>
  <div style="text-align:center;margin:24px 0;"><a href="${esc(link)}" style="${BTN}">Go to Imoova &rarr;</a></div>
  <p style="${P}">To be fully transparent: you don't get a discount and you don't pay anything extra. I get a small commission from Imoova for every completed trip booked through it. That helps keep Movacamper free and the alerts running.</p>
  <p style="${P}">No need to do anything now. Just keep this email, or bookmark the link, for the next time you book.</p>
  <p style="font-size:15px;color:#374151;margin:18px 0 6px;">Thanks a lot, and happy travels,</p>
  <p style="font-size:15px;color:#374151;margin:0;">Frank</p>`;
}

// B: short and direct, built around "bookmark this".
function variantB(sub, link) {
  return `
  <p style="${P}">Hi,</p>
  <p style="${P}">One quick ask. Next time you book a relocation on Imoova, please start from this link:</p>
  <div style="text-align:center;margin:24px 0;"><a href="${esc(link)}" style="${BTN}">My Imoova link &rarr;</a></div>
  <p style="${P}">Same trips, same price for you. Imoova pays me a small commission per completed trip, and that's what keeps Movacamper free.</p>
  <p style="${P}">Tip: bookmark it now, so it's there when you need it.</p>
  <p style="font-size:15px;color:#374151;margin:18px 0 6px;">Thanks!</p>
  <p style="font-size:15px;color:#374151;margin:0;">Frank · Movacamper</p>`;
}

export function buildFavourEmail(sub, variant = pickFavourVariant(sub?.email || '')) {
  const email = sub?.email || 'preview@example.com';
  const link = favourClickUrl(email, variant);
  const inner = variant === 'B' ? variantB(sub, link) : variantA(sub, link);
  return shell('Movacamper: a small favour', inner, getUnsubUrl(email));
}
