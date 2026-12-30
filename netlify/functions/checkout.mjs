// POST /api/checkout: reserve the day and charge the $100 deposit.
//
// Order matters: claim the day first (cheap, reversible), then charge the
// card. If the charge fails, the day is released and nothing is owed.

import crypto from 'node:crypto';
import {
  json, squareReady, sq, findOrCreateCustomer, store, claimUnits, releaseUnits, sendToBookingForm, noPaidClaim, trackFrom, smsText,
} from '../lib/server.mjs';
import { addToSquareCalendar } from '../lib/square-calendar.mjs';
import { DEPOSIT, FOUND_US, INSTALL_LOCATIONS, BOOKING, SHOPS, shopFor } from '../../js/catalog.mjs';
import { dateOpen, jobFor, dateLabel } from '../../js/booking-core.mjs';

const clean = (s, n) => String(s || '').trim().slice(0, n);
// "Via: Google ad (campaign)" for the alert, so the text shows which ad it came from
const via = (t) => (t?.channel && t.channel !== 'Unknown' ? `Via: ${noPaidClaim(t.channel)}${t.campaign ? ` (${noPaidClaim(t.campaign)})` : ''}` : '');

export default async (req) => {
  if (req.method !== 'POST') return new Response('Method Not Allowed', { status: 405 });
  let p;
  try { p = await req.json(); } catch { return json({ error: 'Bad request' }, 400); }
  if (p?.inquiry === true) return inquiry(p);
  if (!squareReady()) return json({ error: 'Online checkout is not switched on yet.' }, 503);

  const job = jobFor(p.serviceId, p.vehicleIndex);
  const name = clean(p.name, 100);
  const email = clean(p.email, 120).toLowerCase();
  const phone = clean(p.phone, 30).replace(/\D/g, '');
  const vehicle = clean(p.vehicle, 120);
  const city = clean(p.city, 120);
  const notes = clean(p.notes, 800);
  const location = INSTALL_LOCATIONS.includes(p.installLocation) ? p.installLocation : '';
  const mobile = location.startsWith('Mobile');
  const mobileAddress = mobile ? clean(p.mobileAddress, 200) : '';
  const foundUs = FOUND_US.includes(p.foundUs) ? p.foundUs : '';
  const foundUsOther = clean(p.foundUsOther, 200);

  if (!job) return json({ error: 'Please choose a service and vehicle type.' }, 400);
  if (!location) return json({ error: 'Please choose where you want the install: Allentown, Yonkers, or mobile.' }, 400);
  const shop = shopFor(location); // null for a mobile install
  const dayKey = p.dateISO;
  if (!name || !vehicle || phone.length < 10 || !/^\S+@\S+\.\S+$/.test(email)) {
    return json({ error: 'Please fill in your name, phone, email and vehicle.' }, 400);
  }
  if (mobile && mobileAddress.length < 5) {
    return json({ error: 'Please tell us where to come for your mobile install so we can quote the travel fee.' }, 400);
  }
  if (!foundUs || (foundUs === 'Other' && !foundUsOther)) {
    return json({ error: 'Please tell us how you found us.' }, 400);
  }
  // Drop-off time: a full-day job always starts at the first time of the day
  const fullDay = Boolean(job) && job.units >= BOOKING.dayUnits;
  const timeIndex = fullDay ? 0 : Number(p.timeIndex);
  if (!Number.isInteger(timeIndex) || !BOOKING.times[timeIndex]) {
    return json({ error: 'Please pick a drop-off time.' }, 400);
  }
  const time = BOOKING.times[timeIndex];
  if (p.policyAccepted !== true) return json({ error: 'Please accept the deposit policy.' }, 400);
  if (!p.sourceId) return json({ error: 'Missing card details.' }, 400);
  if (!dateOpen(p.dateISO)) {
    return json({ error: 'That date is not available online. Please pick another, or call us.' }, 409);
  }

  const id = crypto.randomUUID();
  const st = store();
  const units = await claimUnits(st, dayKey, job.units, id, fullDay ? null : timeIndex, job.vehicle.limit || null, shop);
  if (!units) {
    return json({ error: fullDay
      ? 'That day is no longer available. Please pick another day.'
      : job.vehicle.limit
        ? 'That time already has an SUV package booked, or it just filled up. Please pick another time or day.'
        : 'That time is no longer available. Our crew may be at the other shop that day, or it just filled up. Please pick another time or day.' }, 409);
  }

  const [first, ...rest] = name.split(/\s+/);
  const last = rest.join(' ');
  const jobLabel = `${job.service.name} — ${job.vehicle.v}`;
  const where = mobile ? 'Mobile install' : `${SHOPS[shop].name} shop`;
  const when = `${dateLabel(p.dateISO, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })} at ${time}`;

  let customer, payment;
  try {
    const source = `${foundUs}${foundUsOther ? ` (${foundUsOther})` : ''}`;
    customer = await findOrCreateCustomer({ first, last, email, phone: `+1${phone.slice(-10)}`, source });
    payment = (await sq('/v2/payments', 'POST', {
      idempotency_key: id,
      source_id: p.sourceId,
      verification_token: p.verificationToken || undefined,
      amount_money: { amount: DEPOSIT.cents, currency: DEPOSIT.currency },
      location_id: process.env.SQUARE_LOCATION_ID,
      customer_id: customer.id,
      buyer_email_address: email,
      reference_id: id.slice(0, 40),
      note: `Booking deposit: ${jobLabel}, ${when}, ${where}. ${vehicle}${mobile ? `. Mobile install at ${mobileAddress}` : ''}. Found us: ${source}`.slice(0, 500),
      autocomplete: true,
    })).payment;
    if (payment.status !== 'COMPLETED') throw new Error(`Payment ${payment.status || 'not completed'}`);
  } catch (err) {
    await releaseUnits(st, dayKey, units, id).catch((e) => console.error('release failed:', e.message));
    const category = err.square?.[0]?.category;
    console.error('Square error:', category || '-', err.message, err.square || '');
    if (category === 'AUTHENTICATION_ERROR' || category === 'AUTHORIZATION_ERROR') {
      return json({ error: 'Online checkout is temporarily unavailable. Please call or text us to book.' }, 503);
    }
    const code = err.square?.[0]?.code || '';
    const reason = {
      GENERIC_DECLINE: 'your bank declined it', CARD_DECLINED: 'your bank declined it',
      INSUFFICIENT_FUNDS: 'insufficient funds', CVV_FAILURE: 'the security code (CVV) is wrong',
      ADDRESS_VERIFICATION_FAILURE: 'the ZIP code does not match', INVALID_EXPIRATION: 'the expiry date is wrong',
      CARD_EXPIRED: 'the card is expired',
    }[code];
    const friendly = reason
      ? `Your card wasn't charged: ${reason}. Please try another card.`
      : "Your card wasn't charged. Please check the details and try again.";
    return json({ error: friendly }, 402);
  }

  const cardLabel = `${payment.card_details?.card?.card_brand || 'Card'} ending ${payment.card_details?.card?.last_4 || '????'}`;
  const record = {
    id, type: 'booking', status: 'booked', createdAt: new Date().toISOString(),
    dateISO: p.dateISO, shop, units, time, timeIndex, fullDay, hours: job.service.hours || null,
    serviceId: job.service.id, serviceName: job.service.name, vehicleType: job.vehicle.v,
    price: job.vehicle.price || job.vehicle.range || '',
    name, email, phone, vehicle, city, installLocation: location, mobileAddress, notes,
    foundUs, foundUsOther, track: trackFrom(p.track),
    deposit: DEPOSIT.dollars, squarePaymentId: payment.id, squareCustomerId: customer.id,
    receiptUrl: payment.receipt_url || '', cardLabel,
    policyAcceptedAt: new Date().toISOString(), termsVersion: '2026-12-20',
  };
  await st.setJSON(`appt/${p.dateISO}/${id}`, record);

  // Copy it onto the Square Appointments calendar. Never fails the booking:
  // if Square refuses (e.g. that time already has a car on Square's calendar),
  // the booking stays on the website schedule and the record says why.
  // Off unless SQUARE_CALENDAR=on (needs a Square plan/token that allows it).
  if (process.env.SQUARE_CALENDAR === 'on') {
    const cal = await addToSquareCalendar(st, record);
    record.squareBookingId = cal.ok ? cal.bookingId : null;
    record.squareCalendar = cal.ok ? 'added' : `not added: ${cal.reason}`.slice(0, 300);
    await st.setJSON(`appt/${p.dateISO}/${id}`, record);
  }

  // Fires the owner's email + text alerts (same form the booking requests used)
  await sendToBookingForm({
    service: `${jobLabel}${record.price ? ` (${record.price})` : ''}`,
    install_location: location,
    mobile_install_address: mobileAddress,
    vehicle, name, phone, email,
    // the text alert only carries "city", so the mobile address rides along in it
    city: mobile ? [city, `MOBILE INSTALL AT: ${mobileAddress} (travel quote needed)`].filter(Boolean).join(' | ') : city,
    // the text alert only carries the date field, so the time rides along in it
    preferred_date: `${p.dateISO} at ${time}${fullDay ? ' (full-day job)' : ''}`,
    preferred_time: time,
    how_did_you_find_us: foundUs,
    how_did_you_find_us_other: foundUsOther,
    // the text alert only carries the fields above plus "notes", so the deposit
    // and where they found us ride along at the front of it
    notes: [`DEPOSIT PAID $${DEPOSIT.dollars}`, via(record.track), `Found us: ${foundUs}${foundUsOther ? ` (${noPaidClaim(foundUsOther)})` : ''}`, noPaidClaim(notes)].filter(Boolean).join(' | '),
    deposit: `PAID $${DEPOSIT.dollars} online — ${cardLabel}`,
    // the whole text message, already sized to fit (the Zap sends this as is)
    sms_text: smsText({
      kind: 'booking', name, phone, car: vehicle, pack: `${job.service.name.replace('Package (Ambient + Starlight)', 'Ambient+Starlight').replace(/ (Lighting|Roof)$/, '')}, ${job.vehicle.v}`,
      date: `${dateLabel(p.dateISO, { month: 'short', day: 'numeric' })}, ${time}`,
      city: mobile ? `MOBILE: ${mobileAddress}` : city,
      notes: [via(record.track), `Found us: ${foundUs}${foundUsOther ? ` (${foundUsOther})` : ''}`, notes].filter(Boolean).join(' | '),
    }),
  });

  return json({
    ok: true, id, when, where: mobile ? 'Mobile install (we come to you)' : `${SHOPS[shop].name} shop · ${SHOPS[shop].address}`, job: jobLabel, price: record.price,
    deposit: DEPOSIT.dollars, cardLabel, receiptUrl: record.receiptUrl,
  });
};

// ---------- Inquiry (no deposit) ----------
// A question or quote request from /inquiry.html (or from the booking page when
// the card form can't load). Nothing is charged and no time is held. It is
// saved for the schedule page and sent to the owner as an alert that says,
// first thing, that nothing was paid.
async function inquiry(p) {
  if (clean(p.website, 50)) return json({ ok: true, inquiry: true }); // hidden field only bots fill in
  const name = clean(p.name, 100);
  const email = clean(p.email, 120).toLowerCase();
  const phone = clean(p.phone, 30).replace(/\D/g, '');
  const vehicle = clean(p.vehicle, 120);
  const interest = clean(p.interest, 120);
  const city = clean(p.city, 120);
  const preferred = clean(p.preferred, 80);
  const message = clean(p.message, 800);
  const foundUs = FOUND_US.includes(p.foundUs) ? p.foundUs : '';
  const foundUsOther = clean(p.foundUsOther, 200);

  if (!name || phone.length < 10 || !/^\S+@\S+\.\S+$/.test(email)) {
    return json({ error: 'Please fill in your name, phone and email.' }, 400);
  }
  if (!interest && !message) return json({ error: 'Please tell us what you are interested in.' }, 400);
  if (!foundUs || (foundUs === 'Other' && !foundUsOther)) {
    return json({ error: 'Please tell us how you found us.' }, 400);
  }

  const id = crypto.randomUUID();
  const record = {
    id, type: 'inquiry', status: 'new', createdAt: new Date().toISOString(),
    name, email, phone, vehicle, interest, city, preferred, message, foundUs, foundUsOther,
    track: trackFrom(p.track),
  };
  await store().setJSON(`inq/${id}`, record);

  const source = `${foundUs}${foundUsOther ? ` (${noPaidClaim(foundUsOther)})` : ''}`;
  await sendToBookingForm({
    service: `INQUIRY: ${noPaidClaim(interest) || 'see notes'}`,
    install_location: '',
    vehicle: noPaidClaim(vehicle), name: noPaidClaim(name), phone, email,
    city: noPaidClaim(city),
    preferred_date: preferred ? `Asked about: ${noPaidClaim(preferred)}` : 'No date held',
    how_did_you_find_us: foundUs,
    how_did_you_find_us_other: noPaidClaim(foundUsOther),
    notes: ['INQUIRY ONLY - NOTHING PAID, NO TIME HELD', via(record.track), `Found us: ${source}`, noPaidClaim(message)].filter(Boolean).join(' | '),
    deposit: 'NOT PAID (inquiry only)',
    sms_text: smsText({
      kind: 'inquiry', name, phone, car: vehicle, pack: interest, date: preferred || 'No date held', city,
      notes: [via(record.track), `Found us: ${source}`, message].filter(Boolean).join(' | '),
    }),
  });
  return json({ ok: true, inquiry: true });
}

// At most 10 checkout attempts a minute per visitor (stops card-testing bots and spot-holding)
export const config = {
  path: '/api/checkout',
  rateLimit: { windowLimit: 10, windowSize: 60, aggregateBy: ['ip', 'domain'] },
};
