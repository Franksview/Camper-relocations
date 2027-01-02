// Movacamper Email Helper — Resend API
// Shared module for welcome emails, deal alerts, and broadcasts

import { sponsorBlockHtml } from './sponsor.js';
import { imoovaBlockHtml } from './imoova-block.js';
import { createHmac } from 'crypto';
import { safeEqual } from './auth.js';
import { buildImoovaUrl } from './search-core.js';

// ── Unsubscribe Tokens ──
// The default is public (it is in this repository), so set UNSUB_SECRET in Vercel. Emails
// sent before that carry links signed with the default; unsubscribing with those keeps
// working until LEGACY_UNSUB_UNTIL. Preference links do not, because they show personal data.
const LEGACY_UNSUB_SECRET = 'mc-unsub-default-secret-2026';
const LEGACY_UNSUB_UNTIL = Date.parse('2027-07-01');
const UNSUB_SECRET = process.env.UNSUB_SECRET || LEGACY_UNSUB_SECRET;

function signEmail(email, secret) {
  return createHmac('sha256', secret).update(email.toLowerCase()).digest('hex').slice(0, 24);
}

export function createUnsubToken(email) {
  return signEmail(email, UNSUB_SECRET);
}

export function verifyUnsubToken(email, token) {
  if (safeEqual(token, createUnsubToken(email))) return true;
  return Date.now() < LEGACY_UNSUB_UNTIL && safeEqual(token, signEmail(email, LEGACY_UNSUB_SECRET));
}

export function getUnsubUrl(email) {
  const token = createUnsubToken(email);
  return `https://movacamper.com/api/subscribe?action=unsub&email=${encodeURIComponent(email)}&token=${token}`;
}

// ── Preferences Tokens (separate HMAC prefix to avoid token reuse with unsub) ──
export function createPrefsToken(email) {
  return signEmail(email, UNSUB_SECRET + ':prefs');
}

export function verifyPrefsToken(email, token) {
  return safeEqual(token, createPrefsToken(email));
}

export function getPrefsUrl(email, source) {
  const token = createPrefsToken(email);
  const base = source === 'relocamp' ? 'https://www.movacamper.com' : 'https://movacamper.com';
  return `${base}/api/subscribe?action=preferences&email=${encodeURIComponent(email)}&token=${token}`;
}

// ── City alias normalization (multilingual variants → canonical English slug) ──
// Keep in sync with CITY_SLUGS in api/lib/search-core.js
const CITY_ALIASES = {
  // Munich (DE/NL/PT/IT)
  'munchen': 'munich', 'münchen': 'munich', 'muenchen': 'munich',
  'munique': 'munich', 'monaco di baviera': 'munich',
  // Berlin (NL/PT/IT)
  'berlijn': 'berlin', 'berlim': 'berlin', 'berlino': 'berlin',
  // Hamburg (FR/IT)
  'hambourg': 'hamburg', 'amburgo': 'hamburg',
  // Frankfurt (FR/IT)
  'francfort': 'frankfurt', 'francoforte': 'frankfurt',
  'frankfurt am main': 'frankfurt', 'frankfurt-am-main': 'frankfurt',
  // Vienna (NL/FR/IT/ES)
  'wien': 'vienna', 'wenen': 'vienna', 'vienne': 'vienna', 'vena': 'vienna',
  // Lisbon (NL/DE/PT)
  'lissabon': 'lisbon', 'lisboa': 'lisbon',
  // Copenhagen (DE/NL)
  'kopenhagen': 'copenhagen', 'københavn': 'copenhagen',
  // Brussels (NL/FR)
  'brussel': 'brussels', 'bruxelles': 'brussels',
  // Milan (DE/IT)
  'mailand': 'milan', 'milano': 'milan',
  // Rome (DE/IT/ES/FR)
  'rom': 'rome', 'roma': 'rome', 'rooma': 'rome',
  // Prague (DE/FR/IT/ES)
  'prag': 'prague', 'praha': 'prague', 'praga': 'prague',
  // Warsaw (DE/IT/FR)
  'warschau': 'warsaw', 'warszawa': 'warsaw',
  'varsavia': 'warsaw', 'varsovie': 'warsaw',
  // Geneva (DE/FR)
  'genf': 'geneva', 'geneve': 'geneva', 'genève': 'geneva',
  // London (NL/ES/FR)
  'londen': 'london', 'londres': 'london',
  // Paris (NL)
  'parijs': 'paris',
  // Antwerp (NL/FR)
  'antwerpen': 'antwerp', 'anvers': 'antwerp',
  // The Hague (NL)
  'den haag': 'the-hague', 'den-haag': 'the-hague',
  // Seville (ES)
  'sevilla': 'seville',
  // Athens (NL/DE/ES)
  'athene': 'athens', 'athen': 'athens', 'atenas': 'athens',
  // Bucharest (NL/DE/RO)
  'boekarest': 'bucharest', 'bukarest': 'bucharest',
  'bucuresti': 'bucharest', 'bucurești': 'bucharest',
  // Cologne (NL/DE/FR/IT)
  'keulen': 'cologne', 'köln': 'cologne', 'koln': 'cologne', 'colonia': 'cologne',
  // Nuremberg (NL/DE)
  'nurnberg': 'nuremberg', 'nürnberg': 'nuremberg', 'neurenberg': 'nuremberg',
  // Hanover (DE)
  'hannover': 'hanover',
  // Marseille (EN variant)
  'marseilles': 'marseille',
  // Edinburgh (NL/DE)
  'edinburg': 'edinburgh',
  // Barcelona (FR/IT)
  'barcelone': 'barcelona', 'barcellona': 'barcelona',
  // Florence (IT/ES/DE)
  'firenze': 'florence', 'florencia': 'florence', 'florenz': 'florence',
  // Venice (IT/ES/DE)
  'venezia': 'venice', 'venecia': 'venice', 'venedig': 'venice',
  // Zurich (DE/FR/IT)
  'zürich': 'zurich', 'zurigo': 'zurich',
  // Düsseldorf (DE umlaut)
  'dusseldorf': 'dusseldorf', 'düsseldorf': 'dusseldorf',
  // Misc
  'gütersloh': 'gutersloh',
  'flensburg': 'flensburg', 'flensborg': 'flensburg',
};

function normalizeCityAlias(city) {
  if (!city) return city;
  const slug = city.toLowerCase().trim().replace(/\s+/g, '-');
  return CITY_ALIASES[slug] || CITY_ALIASES[slug.replace(/-/g, ' ')] || slug;
}

// ── City → Language Mapping ──
const CITY_LANG = {
  // German
  'munich': 'de', 'berlin': 'de', 'hamburg': 'de', 'frankfurt': 'de', 'cologne': 'de',
  'dusseldorf': 'de', 'stuttgart': 'de', 'dortmund': 'de', 'essen': 'de', 'nuremberg': 'de',
  'hanover': 'de', 'leipzig': 'de', 'dresden': 'de', 'freiburg': 'de', 'bochum': 'de',
  'duisburg': 'de', 'karlsruhe': 'de', 'augsburg': 'de', 'gütersloh': 'de', 'gutersloh': 'de',
  'vienna': 'de', 'salzburg': 'de', 'innsbruck': 'de', 'graz': 'de', 'linz': 'de',
  'zurich': 'de', 'basel': 'de', 'bern': 'de', 'lucerne': 'de',
  // French
  'paris': 'fr', 'lyon': 'fr', 'marseille': 'fr', 'nice': 'fr', 'toulouse': 'fr',
  'bordeaux': 'fr', 'lille': 'fr', 'strasbourg': 'fr', 'montpellier': 'fr', 'nantes': 'fr',
  'geneva': 'fr', 'lausanne': 'fr', 'brussels': 'fr', 'grenoble': 'fr', 'rouen': 'fr',
  'orleans': 'fr', 'monaco': 'fr',
  // Spanish
  'barcelona': 'es', 'madrid': 'es', 'malaga': 'es', 'seville': 'es', 'valencia': 'es',
  'bilbao': 'es', 'zaragoza': 'es', 'granada': 'es', 'cordoba': 'es', 'toledo': 'es',
  // Portuguese
  'lisbon': 'pt', 'porto': 'pt', 'faro': 'pt',
  // Italian
  'milan': 'it', 'rome': 'it', 'venice': 'it', 'florence': 'it', 'naples': 'it',
  'bologna': 'it', 'turin': 'it', 'genoa': 'it', 'bari': 'it',
  // Dutch
  'amsterdam': 'nl', 'rotterdam': 'nl', 'utrecht': 'nl', 'eindhoven': 'nl', 'the-hague': 'nl',
  'antwerp': 'nl', 'ghent': 'nl',
  // Scandinavian
  'copenhagen': 'da', 'stockholm': 'sv', 'gothenburg': 'sv', 'malmo': 'sv',
  // Other EU
  'prague': 'cs', 'warsaw': 'pl', 'bratislava': 'sk', 'budapest': 'hu',
  'bucharest': 'ro', 'athens': 'el', 'dublin': 'en',
  // UK
  'london': 'en', 'manchester': 'en', 'birmingham': 'en', 'edinburgh': 'en',
  'glasgow': 'en', 'bristol': 'en', 'cambridge': 'en', 'newcastle': 'en', 'kiel': 'en',
};

// Non-EU cities (for detection)
const NON_EU_CITIES = new Set([
  'sydney', 'melbourne', 'brisbane', 'perth', 'adelaide', 'auckland', 'wellington',
  'new york', 'los angeles', 'chicago', 'san francisco', 'toronto', 'vancouver', 'montreal',
  'tokyo', 'osaka', 'bangkok', 'singapore', 'hong kong', 'dubai', 'mumbai', 'delhi',
  'cape town', 'johannesburg', 'nairobi', 'cairo', 'buenos aires', 'sao paulo', 'rio',
  'beijing', 'shanghai', 'seoul', 'taipei',
]);

export function detectLanguage(city) {
  if (!city || city === 'any') return 'en';
  const slug = normalizeCityAlias(city);
  return CITY_LANG[slug] || CITY_LANG[slug.replace(/-/g, '')] || 'en';
}

export function isNonEU(city) {
  if (!city || city === 'any') return false;
  const normalized = city.toLowerCase().trim();
  if (NON_EU_CITIES.has(normalized)) return true;
  // Resolve alias before checking CITY_LANG (e.g. "Lisboa" → "lisbon")
  const slug = normalizeCityAlias(city);
  if (CITY_LANG[slug]) return false;
  // Unknown city — could be small EU town. Don't flag as non-EU.
  return false;
}

// ── Camperdays per-country Awin programme ──
// Route each subscriber to their own country's Camperdays programme (joined on
// Awin account 2818714). NL/DE pay far more per click than UK. Anything that
// isn't NL/DE/FR/ES (incl. city='any') goes to the English UK site.
const CAMPERDAYS_MARKETS = {
  nl: { awinmid: 52891, site: 'https://www.camperdays.nl' },
  de: { awinmid: 52889, site: 'https://www.camperdays.de' },
  fr: { awinmid: 52893, site: 'https://www.camperdays.fr' },
  es: { awinmid: 52113, site: 'https://www.camperdays.es' },
  uk: { awinmid: 52885, site: 'https://www.camperdays.co.uk' },
};

export function camperdaysUrl(city) {
  const m = CAMPERDAYS_MARKETS[detectLanguage(city)] || CAMPERDAYS_MARKETS.uk;
  return `https://www.awin1.com/cread.php?awinmid=${m.awinmid}&awinaffid=2818714&ued=${encodeURIComponent(m.site)}`;
}

// ── Bilingual Translations ──
const TRANSLATIONS = {
  de: {
    welcome_subject: 'Willkommen bei Movacamper!',
    thanks: 'Danke für deine Anmeldung!',
    deals_from: 'Wir benachrichtigen dich, sobald wir Campervan-Relocation-Deals ab',
    deals_any: 'Wir benachrichtigen dich, sobald wir neue Campervan-Relocation-Deals in Europa finden.',
    tip: 'Tipp: Je genauer du Stadt und Reisedaten angibst, desto besser können wir passende Deals für dich finden!',
    found_deals: 'Wir haben Deals für dich gefunden!',
    deals_departing: 'Deals ab',
    around_date: 'um den',
    view_deal: 'Deal ansehen',
    hot_deals: 'Die besten Deals dieser Woche',
    unsub: 'Du willst keine E-Mails mehr? Kein Problem:',
    unsub_link: 'Abmelden',
    happy_travels: 'Gute Reise!',
  },
  fr: {
    welcome_subject: 'Bienvenue chez Movacamper !',
    thanks: 'Merci pour votre inscription !',
    deals_from: 'Nous vous préviendrons dès que nous trouverons des offres de relocation de camping-car au départ de',
    deals_any: 'Nous vous préviendrons dès que nous trouverons de nouvelles offres de relocation de camping-car en Europe.',
    tip: 'Conseil : Plus vous précisez votre ville et vos dates, mieux nous pourrons trouver des offres adaptées !',
    found_deals: 'Nous avons trouvé des offres pour vous !',
    deals_departing: 'Offres au départ de',
    around_date: 'autour du',
    view_deal: 'Voir l\'offre',
    hot_deals: 'Les meilleures offres de la semaine',
    unsub: 'Vous ne souhaitez plus recevoir nos e-mails ?',
    unsub_link: 'Se désinscrire',
    happy_travels: 'Bon voyage !',
  },
  es: {
    welcome_subject: '¡Bienvenido a Movacamper!',
    thanks: '¡Gracias por suscribirte!',
    deals_from: 'Te avisaremos cuando encontremos ofertas de reubicación de camper desde',
    deals_any: 'Te avisaremos cuando encontremos nuevas ofertas de reubicación de camper en Europa.',
    tip: 'Consejo: Cuanto más específicos sean tu ciudad y fechas, ¡mejor podremos encontrar ofertas para ti!',
    found_deals: '¡Hemos encontrado ofertas para ti!',
    deals_departing: 'Ofertas desde',
    around_date: 'alrededor del',
    view_deal: 'Ver oferta',
    hot_deals: 'Las mejores ofertas de la semana',
    unsub: '¿Ya no quieres recibir correos?',
    unsub_link: 'Cancelar suscripción',
    happy_travels: '¡Buen viaje!',
  },
  pt: {
    welcome_subject: 'Bem-vindo ao Movacamper!',
    thanks: 'Obrigado por se inscrever!',
    deals_from: 'Avisaremos quando encontrarmos ofertas de relocação de campervan a partir de',
    deals_any: 'Avisaremos quando encontrarmos novas ofertas de relocação de campervan na Europa.',
    tip: 'Dica: Quanto mais específica for a cidade e as datas, melhor conseguimos encontrar ofertas para si!',
    found_deals: 'Encontrámos ofertas para si!',
    deals_departing: 'Ofertas a partir de',
    around_date: 'por volta de',
    view_deal: 'Ver oferta',
    hot_deals: 'Melhores ofertas da semana',
    unsub: 'Não quer mais receber e-mails?',
    unsub_link: 'Cancelar inscrição',
    happy_travels: 'Boa viagem!',
  },
  nl: {
    welcome_subject: 'Welkom bij Movacamper!',
    thanks: 'Bedankt voor je aanmelding!',
    deals_from: 'We sturen je een bericht zodra we camper-relocatie-deals vinden vanuit',
    deals_any: 'We sturen je een bericht zodra we nieuwe camper-relocatie-deals in Europa vinden.',
    tip: 'Tip: Hoe specifieker je stad en reisdata, hoe beter we deals voor je kunnen vinden!',
    found_deals: 'We hebben deals voor je gevonden!',
    deals_departing: 'Deals vanuit',
    around_date: 'rond',
    view_deal: 'Bekijk deal',
    hot_deals: 'De beste deals van deze week',
    unsub: 'Wil je geen e-mails meer ontvangen?',
    unsub_link: 'Uitschrijven',
    happy_travels: 'Goede reis!',
  },
  it: {
    welcome_subject: 'Benvenuto su Movacamper!',
    thanks: 'Grazie per esserti iscritto!',
    deals_from: 'Ti avviseremo quando troveremo offerte di relocation di camper in partenza da',
    deals_any: 'Ti avviseremo quando troveremo nuove offerte di relocation di camper in Europa.',
    tip: 'Suggerimento: Più specifici sono la città e le date, meglio riusciremo a trovare offerte per te!',
    found_deals: 'Abbiamo trovato offerte per te!',
    deals_departing: 'Offerte in partenza da',
    around_date: 'intorno al',
    view_deal: 'Vedi offerta',
    hot_deals: 'Le migliori offerte della settimana',
    unsub: 'Non vuoi più ricevere email?',
    unsub_link: 'Cancella iscrizione',
    happy_travels: 'Buon viaggio!',
  },
};

function t(lang, key) {
  return (TRANSLATIONS[lang] && TRANSLATIONS[lang][key]) || key;
}

// ── Email Template ──
function emailWrapper(content, unsubUrl, prefsUrl) {
  return `<!DOCTYPE html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<style>
body{margin:0;padding:0;background:#f5f5f0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif}
.wrap{max-width:560px;margin:0 auto;padding:24px 16px}
.header{text-align:center;padding:20px 0 16px;border-bottom:2px solid #2d6a4f}
.header h1{margin:0;font-size:22px;color:#2d6a4f;font-weight:700}
.header p{margin:4px 0 0;font-size:12px;color:#6b7280;letter-spacing:1px}
.body{padding:24px 0;color:#1f2937;font-size:15px;line-height:1.6}
.body h2{font-size:18px;color:#1f2937;margin:0 0 12px}
.tip{background:#fef3c7;border-left:3px solid #f59e0b;padding:12px 16px;margin:16px 0;font-size:13px;color:#92400e;border-radius:0 6px 6px 0}
.deal{background:#fff;border:1px solid #e5e7eb;border-radius:8px;padding:16px;margin:12px 0}
.deal .route{font-size:16px;font-weight:600;color:#1f2937}
.deal .meta{font-size:13px;color:#6b7280;margin:4px 0}
.deal .price{font-size:15px;font-weight:700;color:#2d6a4f}
.deal a{display:inline-block;margin-top:8px;background:#2d6a4f;color:#fff;padding:8px 20px;border-radius:6px;text-decoration:none;font-size:13px;font-weight:600}
.deal a:hover{background:#1b4332}
.divider{border:0;border-top:1px dashed #d1d5db;margin:24px 0}
.local{background:#f9fafb;border-radius:8px;padding:16px;margin-top:16px;border:1px solid #e5e7eb}
.local h3{font-size:14px;color:#6b7280;margin:0 0 8px;font-weight:600}
.footer{text-align:center;padding:20px 0;font-size:12px;color:#9ca3af;border-top:1px solid #e5e7eb;margin-top:24px}
.footer a{color:#6b7280}
.btn{display:inline-block;background:#2d6a4f;color:#fff;padding:12px 28px;border-radius:6px;text-decoration:none;font-size:14px;font-weight:600;margin:8px 0}
</style></head>
<body><div class="wrap">
<div class="header">
  <h1>Movacamper</h1>
  <p>CAMPERVAN RELOCATION DEALS</p>
</div>
<div class="body">
${content}
</div>
<div class="footer">
  <p>You're receiving this because you signed up at <a href="https://movacamper.com">movacamper.com</a></p>
  ${prefsUrl ? `<p>Dates or plans changed? <a href="${prefsUrl}">Update your preferences</a></p>` : ''}
  <p>Had enough adventure emails? No hard feelings: <a href="${unsubUrl}">unsubscribe</a></p>
  <p style="margin-top:8px">Happy travels! — Frank</p>
</div>
</div></body></html>`;
}

// ── Confirmation Email (double opt-in) ──
// Carries nothing the visitor typed: anyone can enter someone else's address.
export function buildConfirmEmail({ email, source }, token) {
  const brand = source === 'relocamp' ? 'Relocamp' : 'Movacamper';
  const url = `https://www.movacamper.com/api/subscribe?action=confirm&token=${token}`;
  return {
    to: email,
    fromName: brand,
    subject: `Confirm your ${brand} deal alerts`,
    html: `<!DOCTYPE html><html><head><meta charset="utf-8"></head>
<body style="margin:0;padding:24px;background:#f5f5f0;font-family:Arial,Helvetica,sans-serif">
<div style="max-width:480px;margin:0 auto;background:#fff;border-radius:12px;padding:32px;color:#1f2937;line-height:1.6">
<h2 style="margin:0 0 12px">One last click 🚐</h2>
<p>Someone signed up this address for campervan relocation deals from ${brand}. Was that you?</p>
<p><a href="${url}" style="display:inline-block;background:#2d6a4f;color:#fff;padding:12px 24px;border-radius:6px;text-decoration:none;font-weight:600">Confirm my alerts</a></p>
<p style="color:#6b7280;font-size:13px">Not you? Ignore this email and you won't get any deals from us. The link works for 7 days.</p>
</div></body></html>`,
  };
}

// ── Welcome Email ──
export function buildWelcomeEmail(subscriber) {
  const { email, city, date, flexibility, source } = subscriber;
  const lang = detectLanguage(city);
  const unsubUrl = getUnsubUrl(email);
  const prefsUrl = getPrefsUrl(email, source);
  const hasCity = city && city !== 'any';

  const firstName = (subscriber.name || '').split(' ')[0];
  const greeting = firstName ? `Welcome aboard, ${firstName}!` : 'Welcome aboard!';

  let enContent = `<h2>${greeting}</h2>\n`;
  if (hasCity) {
    enContent += `<p>Great to have you! I'm Frank, and I run Movacamper. Every day I scan all the major relocation companies for cheap campervan deals across Europe — and now I'll be doing it for you personally.</p>\n`;
    enContent += `<p>I'll watch for deals departing from <strong>${city}</strong>`;
    if (date) enContent += ` around <strong>${date}</strong> (±${flexibility || 7} days)`;
    enContent += `. The moment something comes up, you'll get an email from me with all the details.</p>\n`;
  } else {
    enContent += `<p>Great to have you! I'm Frank, and I run Movacamper. Every day I scan all the major relocation companies — Roadsurfer, Bunk Campers, Movacar, and more — for cheap campervan deals across Europe.</p>\n`;
    enContent += '<p>You\'ll get a weekly roundup of the best deals I find. If you want alerts for a specific city, just reply to this email!</p>\n';
  }
  enContent += '<p>In the meantime, have a look at what\'s available right now:</p>\n';
  enContent += '<p><a href="https://movacamper.com" class="btn">Browse current deals</a></p>\n';
  enContent += '<div class="tip">💡 The more specific your city and dates, the better I can match deals for you. You can always <a href="' + prefsUrl + '">update your preferences</a> or just reply to this email!</div>\n';

  // Add local language version if not English
  let localContent = '';
  if (lang !== 'en' && TRANSLATIONS[lang]) {
    localContent = '<hr class="divider">\n<div class="local">\n';
    localContent += `<h3>🌍 ${TRANSLATIONS[lang].welcome_subject || ''}</h3>\n`;
    localContent += `<p>${t(lang, 'thanks')}</p>\n`;
    if (hasCity) {
      localContent += `<p>${t(lang, 'deals_from')} <strong>${city}</strong>`;
      if (date) localContent += ` ${t(lang, 'around_date')} <strong>${date}</strong>`;
      localContent += '.</p>\n';
    } else {
      localContent += `<p>${t(lang, 'deals_any')}</p>\n`;
    }
    localContent += `<p>💡 ${t(lang, 'tip')}</p>\n`;
    localContent += '</div>\n';
  }

  const html = emailWrapper(enContent + localContent, unsubUrl, prefsUrl);

  return {
    to: email,
    subject: `You're in! I'll start hunting deals for you 🚐`,
    html,
  };
}

// ── Non-EU Welcome Email ──
export function buildNonEUWelcomeEmail(subscriber) {
  const { email, city, source } = subscriber;
  const unsubUrl = getUnsubUrl(email);
  const prefsUrl = getPrefsUrl(email, source);

  const content = `<h2>Thanks for signing up!</h2>
<p>Great to see interest from <strong>${city}</strong>! 🌏</p>
<p>At the moment, Movacamper covers campervan relocation deals across <strong>Europe</strong> — think Portugal, Spain, France, Germany, Scandinavia, and more.</p>
<p>We don't have routes in your region yet, but we're actively looking into expanding. We'll keep your subscription and let you know the moment we do!</p>
<p>Planning a trip to Europe? You're already in the right place:</p>
<p><a href="https://movacamper.com" class="btn">Browse European deals</a></p>`;

  return {
    to: email,
    subject: 'Welcome to Movacamper — Europe for now, your region soon! 🌏',
    html: emailWrapper(content, unsubUrl, prefsUrl),
  };
}

// ── Deal Alert Email ──
export function buildDealAlertEmail(subscriber, deals, { hideImoova = false } = {}) {
  const { email, city, date, source } = subscriber;
  const lang = detectLanguage(city);
  const unsubUrl = getUnsubUrl(email);
  const prefsUrl = getPrefsUrl(email, source);
  const hasCity = city && city !== 'any';
  const cityDisplay = hasCity ? city.charAt(0).toUpperCase() + city.slice(1) : '';
  const firstName = (subscriber.name || '').split(' ')[0];
  const greeting = firstName ? `Hey ${firstName}` : 'Hey there';

  let enContent = `<h2>${greeting} — great news!</h2>\n`;

  if (deals.length === 1) {
    const d = deals[0];
    enContent += `<p>I just spotted a campervan relocation deal that matches what you're looking for`;
    if (hasCity) enContent += ` from <strong>${cityDisplay}</strong>`;
    enContent += `. Someone needs a <strong>${d.vehicle || 'campervan'}</strong> moved from ${d.from} to ${d.to} — and you could be the one driving it!</p>\n`;
  } else {
    enContent += `<p>Good stuff — I found <strong>${deals.length} campervan relocation deals</strong>`;
    if (hasCity) enContent += ` departing from <strong>${cityDisplay}</strong>`;
    if (date) enContent += ` around your dates`;
    enContent += `. These are real deals that just popped up — someone needs these vehicles moved, and you get to drive them for next to nothing.</p>\n`;
  }

  enContent += `<p>Here's what I've got for you:</p>\n`;

  for (const deal of deals.slice(0, 5)) {
    const dealUrl = deal.url?.includes('imoova.com')
      ? buildImoovaUrl(deal.url, { medium: 'email', campaign: 'deal-alert' })
      : (deal.url || 'https://movacamper.com');
    enContent += `<div class="deal">
  <div class="route">${deal.from} → ${deal.to}</div>
  <div class="meta">${deal.date_range || 'Flexible dates'} · ${deal.vehicle || 'Campervan'}${deal.seats ? ' · ' + deal.seats + ' seats' : ''}${deal.transmission && deal.transmission !== 'unknown' ? ' · ' + deal.transmission : ''}</div>
  <div class="price">${deal.price || '€1/day'}</div>
  <a href="${dealUrl}">View deal →</a>
</div>\n`;
  }

  if (deals.length > 5) {
    enContent += `<p style="color:#6b7280;font-size:13px">+ ${deals.length - 5} more deals on <a href="https://movacamper.com">movacamper.com</a></p>\n`;
  }

  enContent += `<div class="tip">⚡ These deals go fast — relocation companies fill them on a first-come basis. If something catches your eye, grab it!</div>\n`;

  enContent += imoovaBlockHtml('deal-alert', email, hideImoova);

  // Europcar promo (valid until 17 May 2026) — Awin tracked link, merchant 7629
  const promoExpiry = new Date('2026-05-17');
  if (new Date() < promoExpiry) {
    const fromCity = deals[0]?.from || cityDisplay || '';
    const toCity = deals[0]?.to || '';
    const europcarDest = fromCity.toLowerCase().replace(/\s+/g, '-');
    const europcarUrl = `https://www.awin1.com/cread.php?awinmid=7629&awinaffid=2818714&ued=${encodeURIComponent('https://www.europcar.it/it-it/p/offerte/noleggio-internazionale')}`;
    enContent += `<p style="font-size:12px;color:#6b7280;font-style:italic;margin:8px 0 0;text-align:center">
  🚗 <em>Need transport to ${fromCity || 'your pickup city'}${toCity ? ` or onward from ${toCity}` : ''}?
  <a href="${europcarUrl}" style="color:#6b7280">Europcar has 20% off international rentals until 17 May.</a></em>
</p>\n`;
  }

  // Paid sponsor slot (empty unless SPONSOR_SLOT is set)
  enContent += sponsorBlockHtml('deal-alert');

  // Camperdays upsell
  const camperCity = hasCity ? cityDisplay.toLowerCase() : '';
  const camperdaysLink = camperdaysUrl(city);
  enContent += `<hr class="divider">\n`;
  enContent += `<div style="background:#f0fdf4;border:1px solid #bbf7d0;border-radius:8px;padding:16px;margin:12px 0;text-align:center">
  <p style="font-size:14px;font-weight:600;color:#1f2937;margin:0 0 8px">🚐 Want a campervan on your own schedule?</p>
  <p style="font-size:13px;color:#6b7280;margin:0 0 12px">Camperdays compares 30+ rental companies — from €29/day${hasCity ? ' in ' + cityDisplay : ''}.</p>
  <a href="${camperdaysLink}" style="display:inline-block;background:#2d6a4f;color:#fff;padding:10px 24px;border-radius:6px;text-decoration:none;font-size:13px;font-weight:600">Compare campervan rentals →</a>
</div>\n`;

  // Local language
  let localContent = '';
  if (lang !== 'en' && TRANSLATIONS[lang]) {
    localContent = '<hr class="divider">\n<div class="local">\n';
    localContent += `<h3>🌍 ${t(lang, 'found_deals')}</h3>\n`;
    if (hasCity) {
      localContent += `<p>${t(lang, 'deals_departing')} <strong>${cityDisplay}</strong>`;
      if (date) localContent += ` ${t(lang, 'around_date')} <strong>${date}</strong>`;
      localContent += '.</p>\n';
    }
    localContent += `<p>${t(lang, 'happy_travels')}</p>\n`;
    localContent += '</div>\n';
  }

  const subject = hasCity
    ? `${deals.length === 1 ? 'A' : deals.length} campervan deal${deals.length > 1 ? 's' : ''} from ${cityDisplay} just popped up!`
    : `${deals.length} fresh campervan deal${deals.length > 1 ? 's' : ''} for you!`;

  return {
    to: email,
    subject,
    html: emailWrapper(enContent + localContent, unsubUrl, prefsUrl),
  };
}

// ── Weekly Digest Email ──
export function buildDigestEmail(subscriber, deals, stats, { hideImoova = false } = {}) {
  const { email, source } = subscriber;
  const unsubUrl = getUnsubUrl(email);
  const prefsUrl = getPrefsUrl(email, source);

  const firstName = (subscriber.name || '').split(' ')[0];
  const greeting = firstName ? `Hey ${firstName}` : 'Hey there';

  let content = `<h2>${greeting} — here's your weekly roundup!</h2>\n`;
  content += `<p>I've been scanning all the relocation companies this week, and there are <strong>${stats.totalDeals || 'several'}</strong> campervan deals live across Europe right now.</p>\n`;

  if (stats.topCity) {
    content += `<p>The hottest departure city this week? <strong>${stats.topCity}</strong> with ${stats.topCityCount} deals. Here are some highlights:</p>\n`;
  } else {
    content += '<p>Here are some of the best ones I spotted:</p>\n';
  }

  for (const deal of deals.slice(0, 5)) {
    const dealUrl = deal.url?.includes('imoova.com')
      ? buildImoovaUrl(deal.url, { medium: 'email', campaign: 'weekly-digest' })
      : (deal.url || 'https://movacamper.com');
    content += `<div class="deal">
  <div class="route">${deal.from} → ${deal.to}</div>
  <div class="meta">${deal.date_range || 'Flexible dates'} · ${deal.vehicle || 'Campervan'}</div>
  <div class="price">${deal.price || '€1/day'}</div>
  <a href="${dealUrl}">Check it out →</a>
</div>\n`;
  }

  content += '<div class="tip">🎯 Want alerts for a specific city instead of the weekly overview? Just reply with your departure city and rough dates — I\'ll set it up for you!</div>\n';

  content += imoovaBlockHtml('weekly-digest', email, hideImoova);

  // Paid sponsor slot (empty unless SPONSOR_SLOT is set)
  content += sponsorBlockHtml('weekly-digest');

  // Camperdays upsell
  const camperdaysDigestUrl = camperdaysUrl(subscriber.city);
  content += `<hr class="divider">\n`;
  content += `<div style="background:#f0fdf4;border:1px solid #bbf7d0;border-radius:8px;padding:16px;margin:12px 0;text-align:center">
  <p style="font-size:14px;font-weight:600;color:#1f2937;margin:0 0 8px">🚐 Want a campervan on your own schedule?</p>
  <p style="font-size:13px;color:#6b7280;margin:0 0 12px">Camperdays compares 30+ rental companies — from €29/day.</p>
  <a href="${camperdaysDigestUrl}" style="display:inline-block;background:#2d6a4f;color:#fff;padding:10px 24px;border-radius:6px;text-decoration:none;font-size:13px;font-weight:600">Compare campervan rentals →</a>
</div>\n`;

  return {
    to: email,
    subject: `Your weekly deal roundup — ${stats.totalDeals || 'fresh'} campervans up for grabs!`,
    html: emailWrapper(content, unsubUrl, prefsUrl),
  };
}

// ── Nearby Alert Email (deals from nearby cities, not exact match) ──
export function buildNearbyAlertEmail(subscriber, nearbyResults, { hideImoova = false } = {}) {
  const { email, city, source } = subscriber;
  const lang = detectLanguage(city);
  const unsubUrl = getUnsubUrl(email);
  const prefsUrl = getPrefsUrl(email, source);
  const cityDisplay = city.charAt(0).toUpperCase() + city.slice(1);
  const firstName = (subscriber.name || '').split(' ')[0];
  const greeting = firstName ? `Hey ${firstName}` : 'Hey';

  let totalDeals = 0;
  for (const g of nearbyResults) totalDeals += g.deals.length;

  const nearestCity = nearbyResults[0]?.city || 'a nearby city';
  const nearestDist = nearbyResults[0]?.distance || 0;

  let content = `<h2>${greeting} — quick update on ${cityDisplay}</h2>\n`;
  content += `<p>I've been checking all providers for deals from ${cityDisplay}, and nothing's come up yet. But here's the thing — <strong>${nearestCity}</strong> is only ${nearestDist}km away, and there are deals there right now!</p>\n`;
  content += `<p>A short FlixBus or train ride gets you to the pickup point, and then you're off on a campervan adventure for practically nothing. Here's what I found:</p>\n`;

  for (const group of nearbyResults.slice(0, 3)) {
    const transportTip = group.distance < 100
      ? `FlixBus ~€${Math.round(8 + group.distance * 0.04)}`
      : group.distance < 250
        ? `FlixBus ~€${Math.round(10 + group.distance * 0.05)}`
        : `Train ~€${Math.round(15 + group.distance * 0.06)}`;

    content += `<div style="background:#f0fdf4;border:1px solid #bbf7d0;border-radius:8px;padding:16px;margin:12px 0">
  <div style="font-size:16px;font-weight:600;color:#1f2937">📍 ${group.city} <span style="font-size:13px;color:#6b7280;font-weight:400">(${group.distance}km from ${cityDisplay})</span></div>
  <div style="font-size:13px;color:#2d6a4f;margin:4px 0">🚌 Getting there: ${transportTip}</div>\n`;

    for (const deal of group.deals.slice(0, 2)) {
      const dealUrl = deal.url?.includes('imoova.com')
        ? buildImoovaUrl(deal.url, { medium: 'email', campaign: 'nearby-alert' })
        : (deal.url || 'https://movacamper.com');
      content += `  <div class="deal" style="margin-top:8px">
    <div class="route">${deal.from} → ${deal.to}</div>
    <div class="meta">${deal.date_range || 'Flexible dates'} · ${deal.vehicle || 'Campervan'}</div>
    <div class="price">${deal.price || '€1/day'}</div>
    <a href="${dealUrl}">Grab this deal →</a>
  </div>\n`;
    }
    content += '</div>\n';
  }

  content += imoovaBlockHtml('nearby-alert', email, hideImoova);
  content += `<p>I'll keep watching ${cityDisplay} for you — new deals pop up all the time. In the meantime, adding a preferred travel date helps me find even better matches.</p>\n`;
  content += `<p><a href="${prefsUrl}" class="btn">Update your preferences</a></p>\n`;

  // Local language
  let localContent = '';
  if (lang !== 'en' && TRANSLATIONS[lang]) {
    localContent = '<hr class="divider">\n<div class="local">\n';
    localContent += `<h3>🌍 ${t(lang, 'found_deals')}</h3>\n`;
    localContent += `<p>${t(lang, 'happy_travels')}</p>\n`;
    localContent += '</div>\n';
  }

  return {
    to: email,
    subject: `Nothing from ${cityDisplay} yet, but ${nearestCity} (${nearestDist}km) has deals!`,
    html: emailWrapper(content + localContent, unsubUrl, prefsUrl),
  };
}

// ── Date Flex Alert (deal exists in subscriber's own city/region, but dates don't match) ──
export function buildDateFlexAlertEmail(subscriber, deals, { hideImoova = false } = {}) {
  const { email, city, date, flexibility, source } = subscriber;
  const lang = detectLanguage(city);
  const unsubUrl = getUnsubUrl(email);
  const prefsUrl = getPrefsUrl(email, source);
  const cityDisplay = city.charAt(0).toUpperCase() + city.slice(1);
  const firstName = (subscriber.name || '').split(' ')[0];
  const greeting = firstName ? `Hey ${firstName}` : 'Hey';

  let content = `<h2>${greeting} — found something in ${cityDisplay}, wrong dates though</h2>\n`;
  content += `<p>I spotted ${deals.length > 1 ? `${deals.length} campervan relocation deals` : 'a campervan relocation deal'} in <strong>${cityDisplay}</strong>`;
  if (date) content += ` — just not around <strong>${date}</strong> (±${flexibility || 7} days), which is what you told me you needed`;
  content += `. Here's what's there:</p>\n`;

  for (const deal of deals.slice(0, 5)) {
    const dealUrl = deal.url?.includes('imoova.com')
      ? buildImoovaUrl(deal.url, { medium: 'email', campaign: 'date-flex-alert' })
      : (deal.url || 'https://movacamper.com');
    content += `<div class="deal">
  <div class="route">${deal.from} → ${deal.to}</div>
  <div class="meta">${deal.date_range || 'Flexible dates'} · ${deal.vehicle || 'Campervan'}</div>
  <div class="price">${deal.price || '€1/day'}</div>
  <a href="${dealUrl}">View deal →</a>
</div>\n`;
  }

  content += `<div class="tip">🤔 Any chance your dates are flexible? If you can move your window, update your preferences and I'll match you to deals like this one automatically.</div>\n`;
  content += `<p><a href="${prefsUrl}" class="btn">Update my dates</a></p>\n`;
  content += imoovaBlockHtml('date-flex-alert', email, hideImoova);

  // Local language
  let localContent = '';
  if (lang !== 'en' && TRANSLATIONS[lang]) {
    localContent = '<hr class="divider">\n<div class="local">\n';
    localContent += `<h3>🌍 ${t(lang, 'found_deals')}</h3>\n`;
    localContent += `<p>${t(lang, 'happy_travels')}</p>\n`;
    localContent += '</div>\n';
  }

  return {
    to: email,
    subject: `${cityDisplay} has a deal — just not on your dates. Flexible?`,
    html: emailWrapper(content + localContent, unsubUrl, prefsUrl),
  };
}

// ── No Match Email (nothing found anywhere nearby) ──
export function buildNoMatchEmail(subscriber) {
  const { email, city, source } = subscriber;
  const unsubUrl = getUnsubUrl(email);
  const prefsUrl = getPrefsUrl(email, source);
  const cityDisplay = city.charAt(0).toUpperCase() + city.slice(1);
  const firstName = (subscriber.name || '').split(' ')[0];
  const greeting = firstName ? `Hey ${firstName}` : 'Hey';

  const content = `<h2>${greeting} — still on the lookout!</h2>
<p>Just a quick update: I've checked Roadsurfer, Bunk Campers, Movacar, and more — and there's nothing near <strong>${cityDisplay}</strong> at the moment. Not even in nearby cities.</p>
<p>But here's the good news: relocation deals change constantly. Companies suddenly need vehicles moved, and new routes can appear overnight. I'm checking daily, and the moment something pops up near ${cityDisplay}, you'll be the first to know.</p>
<div class="tip">💡 <strong>Quick tip:</strong> If you have a rough travel date in mind, let me know — it helps me match deals that actually fit your schedule. <a href="${prefsUrl}">Update your preferences here</a></div>
<p>Want to see what's available right now in other parts of Europe? Some people grab a cheap FlixBus to a nearby pickup city:</p>
<p><a href="https://movacamper.com" class="btn">Browse all deals</a></p>`;

  return {
    to: email,
    subject: `Still watching ${cityDisplay} for you — hang tight!`,
    html: emailWrapper(content, unsubUrl, prefsUrl),
  };
}

// ── Send Email via Resend API ──
// ── Daily cap for bulk sends (deal alerts + weekly digest) ──
// Resend free tier = 100 emails/day. Bulk crons share one Redis counter per UTC
// day and stop at 95, leaving headroom for welcome emails and Frank's briefing.
// Subscribers that hit the cap are simply picked up by the next daily cron run.
export const DAILY_BULK_EMAIL_CAP = 95;

export async function reserveDailyEmailSlot(redis) {
  if (!redis) return true;
  const key = `email:daily-bulk-sent:${new Date().toISOString().slice(0, 10)}`;
  try {
    const count = await redis.incr(key);
    if (count === 1) await redis.expire(key, 2 * 24 * 3600);
    if (count > DAILY_BULK_EMAIL_CAP) {
      await redis.decr(key);
      return false;
    }
    return true;
  } catch (e) {
    console.error('Daily email cap check failed:', e.message);
    return false; // fail closed — better a skipped email than a Resend overrun
  }
}

// Give a reserved slot back when the send itself failed.
export async function releaseDailyEmailSlot(redis) {
  if (!redis) return;
  try { await redis.decr(`email:daily-bulk-sent:${new Date().toISOString().slice(0, 10)}`); } catch { /* best-effort */ }
}

export async function sendEmail({ to, subject, html, fromName }) {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) {
    console.warn('Resend API key not configured — email not sent to', to);
    return { sent: false, reason: 'RESEND_API_KEY not configured' };
  }

  const senderName = fromName || 'Movacamper';

  try {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        from: `${senderName} <frank@movacamper.com>`,
        to: [to],
        subject,
        html,
      }),
    });

    const data = await response.json();

    if (response.ok) {
      console.log('Email sent to', to, '- id:', data.id);
      return { sent: true, messageId: data.id };
    } else {
      console.error('Resend error:', data);
      return { sent: false, reason: data.message || JSON.stringify(data) };
    }
  } catch (err) {
    console.error('Email send error:', err.message);
    return { sent: false, reason: err.message };
  }
}
