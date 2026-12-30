// The owner's private schedule tools, used by the schedule page. Password = ADMIN_KEY env var.
//   GET  /api/admin?from=YYYY-MM-DD&days=30          → { items: [...] } bookings + blocked days
//   POST /api/admin { action: 'cancel', dateISO, id }     frees the day
//   POST /api/admin { action: 'block', dateISO, note }    closes whatever is left of a day
//
// Cancelling never refunds anything; refund the deposit in Square if it applies.

import crypto from 'node:crypto';
import { json, store, readDay, claimUnits, releaseUnits } from '../lib/server.mjs';
import { removeFromSquareCalendar } from '../lib/square-calendar.mjs';
import { BOOKING, FOUND_US } from '../../js/catalog.mjs';
import { isISODate, addDays, shopToday } from '../../js/booking-core.mjs';

function authorized(req) {
  // spaces around the saved or typed password are ignored (easy to paste one by accident)
  const want = (process.env.ADMIN_KEY || '').trim();
  const got = (req.headers.get('x-admin-key') || '').trim();
  if (!want || got.length !== want.length) return false;
  return crypto.timingSafeEqual(Buffer.from(got), Buffer.from(want));
}

export default async (req) => {
  if (!process.env.ADMIN_KEY) return json({ error: 'Schedule page is not set up yet (ADMIN_KEY missing).' }, 503);
  if (!authorized(req)) return json({ error: 'Wrong password' }, 401);
  const st = store();

  if (req.method === 'GET') {
    const url = new URL(req.url);
    const from = isISODate(url.searchParams.get('from')) ? url.searchParams.get('from') : shopToday();
    const days = Math.min(Math.max(Number(url.searchParams.get('days')) || 30, 1), 92);
    const to = addDays(from, days - 1);
    const { blobs = [] } = await st.list({ prefix: 'appt/' });
    const all = (await Promise.all(blobs.map((b) => st.get(b.key, { type: 'json', consistency: 'strong' })))).filter(Boolean);

    // Where clients came from: every paid booking that wasn't cancelled, by the
    // day it was made (all time, and the last 30 days)
    const since = new Date(Date.now() - 30 * 86400000).toISOString();
    const tally = () => Object.fromEntries(FOUND_US.map((s) => [s, 0]));
    const sources = { allTime: tally(), last30: tally(), other: [] };
    for (const a of all) {
      if (a.type !== 'booking' || a.status === 'cancelled' || !(a.foundUs in sources.allTime)) continue;
      sources.allTime[a.foundUs]++;
      if (a.createdAt >= since) sources.last30[a.foundUs]++;
      if (a.foundUs === 'Other' && a.foundUsOther) sources.other.push(a.foundUsOther);
    }

    const items = all.filter((a) => a.dateISO >= from && a.dateISO <= to)
      .sort((a, b) => (a.dateISO + (a.timeIndex ?? 9) + a.createdAt).localeCompare(b.dateISO + (b.timeIndex ?? 9) + b.createdAt));
    // Inquiries (no deposit): newest first, open ones before handled ones
    const inq = await st.list({ prefix: 'inq/' });
    const allInquiries = (await Promise.all((inq.blobs || []).map((b) => st.get(b.key, { type: 'json', consistency: 'strong' }))))
      .filter(Boolean);
    const inquiries = [...allInquiries]
      .sort((a, b) => (a.status === 'done') - (b.status === 'done') || b.createdAt.localeCompare(a.createdAt))
      .slice(0, 100);

    // Website tracking: which ad or link brought each booking and inquiry
    // (recorded automatically; cancelled bookings aren't counted)
    const tracking = { allTime: {}, last30: {} };
    const count = (rec, kind) => {
      if (!rec.track?.channel) return; // made before tracking existed
      const name = rec.track.channel + (rec.track.campaign ? ` · ${rec.track.campaign}` : '');
      for (const range of rec.createdAt >= since ? ['allTime', 'last30'] : ['allTime']) {
        const row = (tracking[range][name] ||= { bookings: 0, inquiries: 0 });
        row[kind]++;
      }
    };
    for (const a of all) if (a.type === 'booking' && a.status !== 'cancelled') count(a, 'bookings');
    for (const q of allInquiries) count(q, 'inquiries');

    return json({ items, sources, inquiries, tracking, dayUnits: BOOKING.dayUnits });
  }

  if (req.method !== 'POST') return new Response('Method Not Allowed', { status: 405 });
  let p;
  try { p = await req.json(); } catch { return json({ error: 'Bad request' }, 400); }

  if (p.action === 'cancel') {
    if (!isISODate(p.dateISO) || !/^[\w-]{8,64}$/.test(p.id || '')) return json({ error: 'Bad request' }, 400);
    const key = `appt/${p.dateISO}/${p.id}`;
    const rec = await st.get(key, { type: 'json', consistency: 'strong' });
    if (!rec) return json({ error: 'Not found' }, 404);
    await releaseUnits(st, rec.dateISO, rec.units || [], rec.id);
    if (rec.type === 'blocked') await st.delete(key);
    else {
      // take it off the Square calendar too (if it was on it)
      const off = rec.squareBookingId ? await removeFromSquareCalendar(rec.squareBookingId) : null;
      await st.setJSON(key, {
        ...rec, status: 'cancelled', cancelledAt: new Date().toISOString(),
        ...(off ? { squareCalendar: off.ok ? 'removed' : `still on Square calendar: ${off.reason}`.slice(0, 300) } : {}),
      });
      if (off && !off.ok) return json({ ok: true, warning: 'Cancelled here, but it could not be removed from the Square calendar. Cancel it in Square too.' });
    }
    return json({ ok: true });
  }

  // Inquiries: mark handled / reopen / remove
  if (p.action === 'inquiry') {
    if (!/^[\w-]{8,64}$/.test(p.id || '') || !['done', 'new', 'delete'].includes(p.set)) return json({ error: 'Bad request' }, 400);
    const key = `inq/${p.id}`;
    const rec = await st.get(key, { type: 'json', consistency: 'strong' });
    if (!rec) return json({ error: 'Not found' }, 404);
    if (p.set === 'delete') await st.delete(key);
    else await st.setJSON(key, { ...rec, status: p.set, handledAt: p.set === 'done' ? new Date().toISOString() : null });
    return json({ ok: true });
  }

  if (p.action === 'block') {
    if (!isISODate(p.dateISO)) return json({ error: 'Pick a date.' }, 400);
    const dayKey = p.dateISO; // closes the day for both shops (one crew)
    const free = (await readDay(st, dayKey)).filter((v) => !v).length;
    if (!free) return json({ error: 'That day is already full.' }, 409);
    const id = crypto.randomUUID();
    const units = await claimUnits(st, dayKey, free, id);
    if (!units) return json({ error: 'Could not block that day. Try again.' }, 409);
    await st.setJSON(`appt/${p.dateISO}/${id}`, {
      id, type: 'blocked', status: 'blocked', dateISO: p.dateISO, units,
      note: String(p.note || '').slice(0, 200), createdAt: new Date().toISOString(),
    });
    return json({ ok: true });
  }

  return json({ error: 'Unknown action' }, 400);
};

// At most 20 tries a minute per visitor, so the password can't be guessed by brute force
export const config = {
  path: '/api/admin',
  rateLimit: { windowLimit: 20, windowSize: 60, aggregateBy: ['ip', 'domain'] },
};
