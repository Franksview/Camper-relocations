// Shared access checks for the private API endpoints.
//
// DASH_TOKEN      full access: dashboard, subscriber data, sending.
// BRIEFING_TOKEN  optional; may only start the two daily jobs (match-subscribers and
//                 morning-briefing). Meant for links, so it must never return subscriber data.
// CRON_SECRET     sent by Vercel as a Bearer token on scheduled runs.

import { createHash, timingSafeEqual } from 'crypto';

export function safeEqual(given, expected) {
  if (typeof given !== 'string' || typeof expected !== 'string' || !given || !expected) return false;
  const digest = value => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(given), digest(expected));
}

function givenToken(req) {
  return req.headers?.['x-dash-token'] || req.query?.token;
}

export function isAdmin(req) {
  return safeEqual(givenToken(req), process.env.DASH_TOKEN);
}

export function isBriefing(req) {
  return safeEqual(givenToken(req), process.env.BRIEFING_TOKEN);
}

// Anyone can send the x-vercel-cron header, so it proves nothing. It only counts while
// CRON_SECRET is missing, to keep the schedule running, and callers let in this way must
// never get subscriber data back.
export function isCron(req) {
  const secret = process.env.CRON_SECRET;
  if (secret) return safeEqual(req.headers?.authorization, `Bearer ${secret}`);
  return req.headers?.['x-vercel-cron'] === '1';
}
