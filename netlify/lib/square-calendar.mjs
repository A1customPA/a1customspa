// Puts website bookings on the Square Appointments calendar (Square dashboard
// and the Square app), and takes them off again when one is cancelled.
//
// The website's own schedule stays the source of truth. Square is a copy, so
// nothing here may ever fail a paid booking: every function returns a result
// instead of throwing.
//
// Square Free only lets an app add bookings the way a customer would: ONE
// booking per time for the team member, inside the hours Square has for the
// shop. The site takes up to 3 cars per time slot, so the 2nd and 3rd car of a
// slot are refused by Square and stay on the website schedule only (the record
// says so in `squareCalendar`). Square Plus lifts that limit.

import crypto from 'node:crypto';
import { sq } from './server.mjs';
import { SERVICES, BOOKING, TIMEZONE } from '../../js/catalog.mjs';

// How long each job holds the calendar. Jobs without a stated length use this.
const DEFAULT_HOURS = 3;
const FULL_DAY_HOURS = 8;
const ITEM_NAME = 'Website Booking';

const hoursFor = (rec) => (rec.fullDay ? FULL_DAY_HOURS : rec.hours || SERVICES[rec.serviceId]?.hours || DEFAULT_HOURS);

// '2027-01-05' + '9:00 AM' in the shop's timezone → '2027-01-05T14:00:00Z'
export function startAtUTC(dateISO, time) {
  const m = /^(\d{1,2}):(\d{2})\s*(AM|PM)$/i.exec(time || '');
  if (!m) return null;
  const h = (Number(m[1]) % 12) + (m[3].toUpperCase() === 'PM' ? 12 : 0);
  const [y, mo, d] = dateISO.split('-').map(Number);
  const guess = Date.UTC(y, mo - 1, d, h, Number(m[2]));
  // what the shop's clock reads at `guess`, read back as if it were UTC
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: TIMEZONE, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric',
  }).formatToParts(new Date(guess)).map((p) => [p.type, Number(p.value)]));
  const shown = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute);
  return new Date(guess - (shown - guess)).toISOString().replace('.000Z', 'Z');
}

// One Square service ("Website Booking") with a variation per job length.
// Found by name, created the first time it's needed, remembered in the store.
async function serviceFor(st, hours, teamMemberId) {
  const label = `${hours} hours`;
  const saved = (await st.get('square/services', { type: 'json', consistency: 'strong' })) || {};
  if (saved[label]) return saved[label];

  const variation = (id) => ({
    type: 'ITEM_VARIATION', id,
    item_variation_data: {
      name: label, pricing_type: 'VARIABLE_PRICING', service_duration: hours * 3600000,
      available_for_booking: true, team_member_ids: [teamMemberId],
    },
  });
  const found = await sq('/v2/catalog/search-catalog-items', 'POST', { text_filter: ITEM_NAME, product_types: ['APPOINTMENTS_SERVICE'] });
  const item = (found.items || []).find((i) => i.item_data?.name === ITEM_NAME);
  let made;
  if (!item) {
    const res = await sq('/v2/catalog/object', 'POST', {
      idempotency_key: crypto.randomUUID(),
      object: {
        type: 'ITEM', id: '#item',
        item_data: {
          name: ITEM_NAME, product_type: 'APPOINTMENTS_SERVICE',
          description: 'Booked and deposit paid on a1customspa.com. The job is in the appointment note.',
          variations: [variation('#var')],
        },
      },
    });
    made = res.catalog_object.item_data.variations[0];
  } else {
    made = item.item_data.variations.find((v) => v.item_variation_data?.name === label);
    if (!made) {
      const res = await sq('/v2/catalog/object', 'POST', {
        idempotency_key: crypto.randomUUID(),
        object: { ...variation('#var'), item_variation_data: { ...variation('#var').item_variation_data, item_id: item.id } },
      });
      made = res.catalog_object;
    }
  }
  const out = { id: made.id, version: made.version };
  await st.setJSON('square/services', { ...saved, [label]: out });
  return out;
}

async function teamMember() {
  const res = await sq('/v2/bookings/team-member-booking-profiles?bookable_only=true', 'GET');
  return res.team_member_booking_profiles?.[0]?.team_member_id || null;
}

// → { ok: true, bookingId } or { ok: false, reason }
export async function addToSquareCalendar(st, rec) {
  try {
    const start = startAtUTC(rec.dateISO, rec.time || BOOKING.times[0]);
    if (!start) return { ok: false, reason: 'No drop-off time on the booking' };
    const member = await teamMember();
    if (!member) return { ok: false, reason: 'Square Appointments has no bookable team member' };
    const hours = hoursFor(rec);
    const build = async () => {
      const svc = await serviceFor(st, hours, member);
      return {
        idempotency_key: rec.id,
        booking: {
          location_id: process.env.SQUARE_LOCATION_ID,
          customer_id: rec.squareCustomerId,
          start_at: start,
          customer_note: [
            `${rec.serviceName} — ${rec.vehicleType}${rec.price ? ` (${rec.price})` : ''}`,
            rec.shop ? `${rec.shop.toUpperCase()} SHOP` : '',
            rec.vehicle,
            rec.mobileAddress ? `MOBILE INSTALL at ${rec.mobileAddress} (travel quote needed)` : '',
            `$${rec.deposit} deposit paid on the website`,
            rec.phone ? `Phone ${rec.phone}` : '',
            rec.notes ? `Notes: ${rec.notes}` : '',
          ].filter(Boolean).join(' · ').slice(0, 4000),
          appointment_segments: [{ team_member_id: member, service_variation_id: svc.id, service_variation_version: svc.version }],
        },
      };
    };
    let res;
    try {
      res = await sq('/v2/bookings', 'POST', await build());
    } catch (err) {
      // the service was edited in Square since we remembered it: look it up again, once
      if (!/version|variation/i.test(err.message)) throw err;
      await st.delete('square/services');
      res = await sq('/v2/bookings', 'POST', await build());
    }
    return { ok: true, bookingId: res.booking.id };
  } catch (err) {
    console.warn('Square calendar: not added:', err.square?.[0]?.code || '-', err.message);
    return { ok: false, reason: err.message, code: err.square?.[0]?.code || '' };
  }
}

// → { ok: true } or { ok: false, reason }
export async function removeFromSquareCalendar(bookingId) {
  try {
    const cur = (await sq(`/v2/bookings/${bookingId}`, 'GET')).booking;
    if (/^CANCELLED/.test(cur.status)) return { ok: true };
    await sq(`/v2/bookings/${bookingId}/cancel`, 'POST', { booking_version: cur.version });
    return { ok: true };
  } catch (err) {
    console.warn('Square calendar: not removed:', err.message);
    return { ok: false, reason: err.message };
  }
}
