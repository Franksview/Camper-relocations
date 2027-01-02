// "Nothing for you yet?" block under the deals in subscriber emails: points to
// Imoova through Frank's affiliate link, and says so. Emails only: Imoova must
// never appear on the websites (their affiliate rules).
//
// The link is never hard-coded: it comes from the IMOOVA_AFF_URL env var, and
// the button goes through /api/go so clicks are counted per email type. Without
// that env var the block is left out. Also left out (hide = true) while Imoova
// has no trips in Europe: no point sending people to an empty page.

import { createHash } from 'node:crypto';

export const IMOOVA_BLOCK_CAMPAIGN = 'imoova-in-alerts';

// One letter per email type, stored as the "variant" in the click counts.
const EMAIL_TYPES = { 'deal-alert': 'A', 'weekly-digest': 'D', 'nearby-alert': 'N', 'date-flex-alert': 'F' };

export function imoovaBlockHtml(emailType, email, hide = false) {
  if (hide || !process.env.IMOOVA_AFF_URL) return '';
  const ref = createHash('sha256').update(String(email).toLowerCase()).digest('hex').slice(0, 12); // no address in the URL
  const link = `https://www.movacamper.com/api/go?c=${IMOOVA_BLOCK_CAMPAIGN}&amp;v=${EMAIL_TYPES[emailType] || 'X'}&amp;r=${ref}`;
  return `<div style="border:1px solid #e5e7eb;border-radius:8px;padding:16px;margin:16px 0;text-align:center">
  <p style="font-size:14px;font-weight:600;color:#1f2937;margin:0 0 8px">Nothing for you yet? Have a look at Imoova too.</p>
  <p style="font-size:13px;color:#6b7280;margin:0 0 12px">And if you find a trip there, please book it through my link. It's an affiliate link: I earn a commission, you pay the same price, and it helps keep Movacamper free. Thanks!</p>
  <a href="${link}" rel="sponsored noopener" style="display:inline-block;background:#1f2937;color:#fff;padding:10px 24px;border-radius:6px;text-decoration:none;font-size:13px;font-weight:600">Check Imoova (affiliate link) →</a>
</div>\n`;
}
