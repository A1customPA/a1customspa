// Server helpers shared by the checkout functions: Square REST, the day
// calendar, and the booking alert. Lives outside netlify/functions so Netlify
// doesn't deploy it as its own endpoint.
//
// Env vars (Netlify → Project configuration → Environment variables):
//   SQUARE_ACCESS_TOKEN    secret, never leaves the server
//   SQUARE_APPLICATION_ID  public, served to the card form
//   SQUARE_LOCATION_ID     public
//   SQUARE_ENV             "production" or "sandbox"
//   ADMIN_KEY              password for the schedule page

import crypto from 'node:crypto';
import { getStore } from '@netlify/blobs';
import { BOOKING, DEPOSIT } from '../../js/catalog.mjs';

export const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });

export const squareReady = () =>
  Boolean(process.env.SQUARE_ACCESS_TOKEN && process.env.SQUARE_LOCATION_ID && process.env.SQUARE_APPLICATION_ID);

const SQ_HOST = () =>
  process.env.SQUARE_ENV === 'sandbox' ? 'https://connect.squareupsandbox.com' : 'https://connect.squareup.com';

export async function sq(path, method, body) {
  const res = await fetch(`${SQ_HOST()}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${process.env.SQUARE_ACCESS_TOKEN}`,
      'Content-Type': 'application/json',
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.errors?.[0]?.detail || data.errors?.[0]?.code || `Square ${res.status}`);
    err.square = data.errors;
    throw err;
  }
  return data;
}

// Reuse the customer's Square profile when they've booked before
export async function findOrCreateCustomer({ first, last, email, phone, source = '' }) {
  const found = await sq('/v2/customers/search', 'POST', {
    limit: 1,
    query: { filter: { email_address: { exact: email } } },
  });
  if (found.customers?.[0]) return found.customers[0];
  const create = (withPhone) => sq('/v2/customers', 'POST', {
    idempotency_key: crypto.randomUUID(),
    given_name: first,
    family_name: last || undefined,
    email_address: email,
    phone_number: withPhone ? phone || undefined : undefined,
    note: `Booked online at a1customspa.com${source ? `. Found us: ${source}` : ''}`.slice(0, 500),
  });
  try {
    return (await create(true)).customer;
  } catch (err) {
    // Square rejects numbers it considers invalid; never lose a booking over that
    // (the phone is still on the booking record and in the owner's alert)
    if (err.square?.[0]?.code !== 'INVALID_PHONE_NUMBER') throw err;
    return (await create(false)).customer;
  }
}

// ---------- Day calendar (Netlify Blobs) ----------
// day/<date>/<n>     → { id }        one key per unit of the day (n = 0 … dayUnits-1)
// appt/<date>/<id>   → full record   (bookings AND blocked days)
//
// Blobs has no compare-and-swap, so a booking claims its units, then re-reads
// them with strong consistency: if someone else's id is on any of them it
// backs out. Of two racing bookings at most one keeps a unit.
// Test (sandbox) bookings get their own store, so drafts and previews never
// put test bookings on the real schedule.
export const store = () => getStore(process.env.SQUARE_ENV === 'sandbox' ? 'bookings-sandbox' : 'bookings');

const UNITS = () => Array.from({ length: BOOKING.dayUnits }, (_, i) => i);

export async function readDay(st, dateISO) {
  return Promise.all(UNITS().map((n) => st.get(`day/${dateISO}/${n}`, { type: 'json', consistency: 'strong' })));
}

// Returns the unit numbers claimed, or null when the day can't fit the job
// `want` = the time slot a customer picked (index into BOOKING.times); the job
// takes one free spot in that slot. Unit n belongs to slot floor(n / slotCapacity).
// `limit` = a one-per-slot tag (e.g. 'suv-package'): refused when the slot
// already holds a job with the same tag.
// `shop` = the shop the job is dropped off at: refused when the day already
// belongs to the other shop (one crew, one shop per day).
export async function claimUnits(st, dateISO, units, id, want = null, limit = null, shop = null) {
  const otherShop = (day) => UNITS().filter((n) => shop && day[n]?.shop && day[n].shop !== shop && day[n].id !== id);
  const slotOf = (n) => Math.floor(n / BOOKING.slotCapacity);
  const rivals = (day) => UNITS().filter((n) => slotOf(n) === want && day[n]?.limit === limit && day[n].id !== id);
  for (let attempt = 0; attempt < 2; attempt++) {
    const before = await readDay(st, dateISO);
    const free = UNITS().filter((n) => !before[n]);
    if (free.length < units) return null;
    if (otherShop(before).length) return null;
    if (want != null && limit && rivals(before).length) return null;
    const inSlot = want != null ? free.filter((n) => Math.floor(n / BOOKING.slotCapacity) === want) : [];
    if (want != null && !inSlot.length) return null;
    const mine = want != null ? [inSlot[0]] : free.slice(0, units);
    await Promise.all(mine.map((n) => st.setJSON(`day/${dateISO}/${n}`, { id, ...(limit ? { limit } : {}), ...(shop ? { shop } : {}) })));
    const after = await readDay(st, dateISO);
    // two same-tag jobs racing into one slot: the lower id keeps it, the other backs out
    const beaten = want != null && limit && rivals(after).some((n) => after[n].id < id);
    // two shops racing for the same empty day: the lower id keeps it
    const outShopped = otherShop(after).some((n) => after[n].id < id);
    if (!beaten && !outShopped && mine.every((n) => after[n]?.id === id)) return mine;
    await releaseUnits(st, dateISO, mine, id); // lost a race: back out, look again once
  }
  return null;
}

// Only frees units still owned by `id` (never someone else's)
export async function releaseUnits(st, dateISO, unitNumbers, id) {
  const cur = await readDay(st, dateISO);
  await Promise.all(
    unitNumbers.filter((n) => cur[n]?.id === id).map((n) => st.delete(`day/${dateISO}/${n}`))
  );
}

// { 'YYYY-MM-DD': unitsTaken } for every day that has anything on it
export async function usedByDay(st) {
  const { blobs = [] } = await st.list({ prefix: 'day/' });
  const used = {};
  for (const b of blobs) {
    const date = b.key.split('/')[1];
    used[date] = (used[date] || 0) + 1;
  }
  return used;
}

// taken:   { 'YYYY-MM-DD': [unit numbers taken] } — which spots are gone
// limited: { 'YYYY-MM-DD': { tag: [time slot indexes] } } — slots that already
//          hold a one-per-slot job (see `limit` in claimUnits)
export async function takenByDay(st, fromDate = '') {
  const { blobs = [] } = await st.list({ prefix: 'day/' });
  const taken = {};
  const limited = {};
  const dayShop = {}; // { 'YYYY-MM-DD': 'yonkers' } days that already belong to a shop
  await Promise.all(blobs.map(async (b) => {
    const [, date, n] = b.key.split('/');
    if (date < fromDate) return;
    (taken[date] ||= []).push(Number(n));
    const v = await st.get(b.key, { type: 'json' });
    if (v?.shop) dayShop[date] = v.shop;
    if (v?.limit) ((limited[date] ||= {})[v.limit] ||= []).push(Math.floor(Number(n) / BOOKING.slotCapacity));
  }));
  for (const d of Object.keys(taken)) taken[d].sort((a, b) => a - b);
  return { taken, limited, dayShop };
}

// ---------- Booking alert ----------
// Posts the booking to the site's Netlify form ("booking"), so the owner's
// existing email + text alerts fire exactly as they did for booking requests.
//
// The form only accepts posts that carry this key (see
// netlify/edge-functions/guard-booking-form.js). It is worked out from a
// secret that never leaves the server, so nobody outside can fake an alert.
export const alertKey = () => {
  const secret = process.env.SQUARE_ACCESS_TOKEN || process.env.ADMIN_KEY;
  return secret ? crypto.createHmac('sha256', secret).update('a1-booking-alert').digest('hex') : '';
};

// ---------- Website tracking ----------
// Turns what the visitor's browser remembered (ad tags, click ids, the site
// they came from) into one plain channel name for the schedule page.
// "ad" is only claimed when the link was tagged as paid or carries Google's
// ad click id; Instagram/Facebook add their click id to every link, paid or not.
export function trackFrom(t) {
  if (!t || typeof t !== 'object') return { channel: 'Unknown' };
  const s = (v) => (typeof v === 'string' ? v.trim().slice(0, 100) : '');
  const source = s(t.source).toLowerCase(), medium = s(t.medium).toLowerCase();
  const campaign = s(t.campaign), content = s(t.content), term = s(t.term);
  const referrer = s(t.referrer).toLowerCase(), landing = s(t.landing);
  const paid = /cpc|ppc|paid|ad/.test(medium);
  const from = (re) => re.test(source) || re.test(referrer);
  let channel;
  if (t.google === true || (from(/google/) && paid)) channel = 'Google ad';
  else if (from(/instagram|^ig$/)) channel = paid ? 'Instagram ad' : 'Instagram';
  else if (from(/facebook|^fb$|meta/)) channel = paid ? 'Facebook ad' : 'Facebook';
  else if (t.tiktok === true || from(/tiktok/)) channel = paid || t.tiktok === true ? 'TikTok ad' : 'TikTok';
  else if (t.meta === true) channel = paid ? 'Instagram/Facebook ad' : 'Instagram/Facebook';
  else if (from(/google/)) channel = 'Google search';
  else if (from(/bing|yahoo|duckduckgo/)) channel = 'Other search';
  else if (source) channel = `Other: ${source}`;
  else if (referrer) channel = `Other site: ${referrer}`;
  else channel = 'Direct (typed in or saved link)';
  return { channel, source, medium, campaign, content, term, referrer, landing };
}

// ---------- The owner's text alert ----------
// The whole text message, written here so it always fits. SMS by Zapier cuts
// a text at about 153 characters, so the lines are filled in order of
// importance: heading, name, phone, package (with paid / not paid) and date
// always go in; car, city and notes get whatever room is left.
//   kind: 'booking' | 'inquiry'
const SMS_MAX = 153;
export function smsText({ kind, name, phone, car, pack, date, city, notes }) {
  const one = (s) => noPaidClaim(s).replace(/\s+/g, ' ').trim();
  const head = kind === 'booking' ? 'NEW BOOKING - A1 Customs PA' : 'NEW INQUIRY - A1 Customs PA';
  const paid = kind === 'booking' ? `DEPOSIT PAID $${DEPOSIT.dollars}` : 'NO DEPOSIT';
  // must-have lines, each kept to a sensible length
  const packText = one(pack).slice(0, 26);
  const dateText = one(date).slice(0, 22);
  // the name gets whatever the package line leaves, never under 16 characters
  const nameMax = Math.max(16, 42 - packText.length + (22 - dateText.length) + (17 - paid.length));
  const must = {
    name: `Name: ${one(name).slice(0, nameMax)}`,
    phone: `Phone: ${String(phone || '').replace(/\D/g, '').slice(-10)}`,
    pack: `Package: ${paid}${packText ? ` - ${packText}` : ''}`,
    date: `Date: ${dateText}`,
  };
  const used = () => [head, must.name, must.phone, must.pack, must.date].join('\n').length;
  // optional lines share what is left: car first, then city, then notes
  let room = SMS_MAX - used();
  const fit = (label, value) => {
    const v = one(value);
    const cost = label.length + 2; // the line break and the space after the label
    if (!v || room < cost + Math.min(v.length, 12)) return ''; // no room for a useful amount: leave the line out
    const line = `${label} ${v.slice(0, room - cost)}`;
    room -= line.length + 1;
    return line;
  };
  const carLine = fit('Car:', car);
  const cityLine = fit('City:', city);
  const notesLine = fit('Notes:', notes);
  // same order as the text has always used
  return [head, must.name, must.phone, carLine, must.pack, must.date, cityLine, notesLine].filter(Boolean).join('\n');
}

// Customer-typed text can never claim a deposit was paid
export const noPaidClaim = (s) => String(s || '').replace(/deposit\s*(is\s*|was\s*|has\s*been\s*)?paid|paid\s*(in\s*full|\$\s*\d+)/gi, '[customer wrote: paid]');

export async function sendToBookingForm(fields) {
  const site = process.env.URL;
  if (!site || /localhost|127\.0\.0\.1/.test(site)) return; // local preview: no form backend
  try {
    const res = await fetch(`${site}/book.html`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'x-alert-key': alertKey() },
      body: new URLSearchParams({ 'form-name': 'booking', ...fields }).toString(),
    });
    if (!res.ok) console.warn('booking form alert failed:', res.status);
  } catch (e) {
    console.warn('booking form alert failed:', e.message); // never fail a paid booking on the alert
  }
}
