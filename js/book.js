// A1 Customs PA — booking page.
// Checkout mode (Square configured): pick install → pick a day → pay the $100
// deposit by card → the day is locked in.
// Request mode (Square not configured or unreachable): the same form is sent
// through the server as an inquiry (nothing paid) and the shop follows up.

import { SERVICES, DEPOSIT, BOOKING, SHOPS } from './catalog.mjs';
import {
  dateOpen, fits, jobFor, weekdayOf, firstBookableDate, lastBookableDate, dateLabel,
} from './booking-core.mjs';

const $ = (id) => document.getElementById(id);
const form = $('bookform');
const state = { serviceId: null, vehicleIndex: null, dateISO: null, timeIndex: null, used: {}, taken: {}, limited: {}, dayShop: {}, month: firstBookableDate().slice(0, 7) };
const sq = { ready: false, payments: null, card: null };

const job = () => (state.serviceId != null && state.vehicleIndex != null ? jobFor(state.serviceId, state.vehicleIndex) : null);
const unitsNeeded = () => job()?.units || 1;
const showError = (id, on, text) => { const el = $(id); if (text) el.textContent = text; el.style.display = on ? 'block' : 'none'; };

// ---------- Steps 1 + 2: service and vehicle ----------
function renderVehicles(serviceId) {
  $('veh-grid').innerHTML = SERVICES[serviceId].vehicles.map((o, i) =>
    `<label class="pick-card"><input type="radio" name="veh_pick" value="${i}" />` +
    `<span class="card"><span class="pc-name">${o.v}</span>` +
    (o.sub ? `<span class="pc-sub">${o.sub}</span>` : '') +
    (o.price ? `<span class="pc-price">from ${o.price}</span>` : '') +
    '</span></label>').join('');
}

function updateJob() {
  const j = job();
  if (j) {
    const price = j.vehicle.price || j.vehicle.range || '';
    $('service-field').value = `${j.service.name} — ${j.vehicle.v}${price ? ` (${price})` : ''}`;
    showError('pick-error', false);
    $('price-out').textContent = j.vehicle.price ? `from ${j.vehicle.price}` : j.vehicle.range || '';
    $('your-price').style.display = price ? 'block' : 'none';
  } else {
    $('service-field').value = '';
    $('your-price').style.display = 'none';
  }
  // a full-day job may not fit the day that was picked for a smaller one
  if (state.dateISO && !dayAvailable(state.dateISO)) pickDate(null);
  renderCalendar();
  renderTimes();
  updatePaySummary();
}

$('svc-grid').addEventListener('change', () => {
  state.serviceId = document.querySelector('input[name="svc_pick"]:checked').value;
  state.vehicleIndex = null;
  renderVehicles(state.serviceId);
  updateJob();
});
$('veh-grid').addEventListener('change', () => {
  const v = document.querySelector('input[name="veh_pick"]:checked');
  state.vehicleIndex = v ? Number(v.value) : null;
  updateJob();
});
renderVehicles('package');

// Mobile installs: ask where to come, so the travel fee can be quoted
// 'allentown' | 'yonkers' | null (mobile, or nothing picked yet)
const currentShop = () => Object.values(SHOPS).find((s) => s.choice === document.querySelector('input[name="install_location"]:checked')?.value)?.id || null;
// One crew covers both shops: a day that already has a drop-off at one shop
// is not offered for the other.
const crewElsewhere = (dateISO) => Boolean(currentShop() && state.dayShop[dateISO] && state.dayShop[dateISO] !== currentShop());
function useShopSchedule() {
  if (state.dateISO && !dayAvailable(state.dateISO)) pickDate(null);
  else if (state.dateISO && state.timeIndex != null && !slotOk(state.dateISO, state.timeIndex)) { state.timeIndex = null; $('time-field').value = ''; }
  renderCalendar();
  renderTimes();
}
const isMobile = () => document.querySelector('input[name="install_location"]:checked')?.value.startsWith('Mobile') || false;
document.querySelectorAll('input[name="install_location"]').forEach((r) => r.addEventListener('change', () => {
  showError('loc-error', false);
  $('mobile-wrap').style.display = isMobile() ? 'block' : 'none';
  $('mobile-address').required = isMobile();
  if (!isMobile()) $('mobile-address').value = '';
  useShopSchedule();
  updatePaySummary();
}));

// ---------- Step 3: pick a day ----------
// Spots left in a time slot, and whether this job may take one. Some jobs are
// one per slot (an SUV getting the full package), see `limit` in catalog.mjs.
const spotsIn = (dateISO, i) => BOOKING.slotCapacity - (state.taken[dateISO] || []).filter((n) => Math.floor(n / BOOKING.slotCapacity) === i).length;
const limitHit = (dateISO, i) => Boolean(job()?.vehicle.limit) && (state.limited[dateISO]?.[job().vehicle.limit] || []).includes(i);
const slotOk = (dateISO, i) => spotsIn(dateISO, i) > 0 && !limitHit(dateISO, i);
const dayAvailable = (dateISO) => dateOpen(dateISO) && !crewElsewhere(dateISO) && fits(unitsNeeded(), state.used[dateISO] || 0)
  && (unitsNeeded() >= BOOKING.dayUnits || BOOKING.times.some((_, i) => slotOk(dateISO, i)));

function renderCalendar() {
  const [y, m] = state.month.split('-').map(Number);
  const first = `${state.month}-01`;
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  $('cal-title').textContent = dateLabel(first, { month: 'long', year: 'numeric' });
  $('cal-prev').disabled = state.month <= firstBookableDate().slice(0, 7);
  $('cal-next').disabled = state.month >= lastBookableDate().slice(0, 7);
  let html = '<span></span>'.repeat(weekdayOf(first));
  for (let d = 1; d <= daysInMonth; d++) {
    const iso = `${state.month}-${String(d).padStart(2, '0')}`;
    const ok = dayAvailable(iso);
    const full = dateOpen(iso) && !ok;
    html += `<button type="button" class="cal-day${iso === state.dateISO ? ' picked' : ''}${full ? ' full' : ''}" data-date="${iso}"${ok ? '' : ' disabled'}${full ? ' title="Fully booked"' : ''}>${d}</button>`;
  }
  $('cal-grid').innerHTML = html;
}

// Drop-off times for the picked day. One regular job per time; a full-day
// job takes the whole day and always starts at the first time.
const isFullDay = () => unitsNeeded() >= BOOKING.dayUnits;
const spotsLeft = (i) => spotsIn(state.dateISO, i);
const timeFree = (i) => slotOk(state.dateISO, i);
const whenLabel = () => `${dateLabel(state.dateISO, { weekday: 'long', month: 'long', day: 'numeric' })}${state.timeIndex != null ? ` at ${BOOKING.times[state.timeIndex]}` : ''}`;

function renderTimes() {
  $('time-wrap').style.display = state.dateISO ? 'block' : 'none';
  if (!state.dateISO) { state.timeIndex = null; $('time-field').value = ''; return; }
  if (isFullDay()) state.timeIndex = 0;
  else if (state.timeIndex != null && !timeFree(state.timeIndex)) state.timeIndex = null;
  $('time-grid').innerHTML = BOOKING.times.map((t, i) => {
    if (isFullDay() && i > 0) return '';
    const ok = timeFree(i);
    return `<button type="button" class="time-btn${i === state.timeIndex ? ' picked' : ''}" data-time="${i}"${ok ? '' : ' disabled'}>${t}${isFullDay() ? '<small>Full-day install</small>' : ok ? (spotsLeft(i) < BOOKING.slotCapacity ? `<small>${spotsLeft(i)} spot${spotsLeft(i) === 1 ? '' : 's'} left</small>` : '') : `<small>${spotsLeft(i) > 0 ? 'SUV package spot taken' : 'Full'}</small>`}</button>`;
  }).join('');
  $('time-note').textContent = isFullDay()
    ? `This install takes the whole day, so drop-off is at ${BOOKING.times[0]}.`
    : `${job()?.service.hours ? `This install takes about ${job().service.hours} hours. ` : ''}Pick when you want to drop off (or when we should arrive for a mobile install).`;
  $('time-field').value = state.timeIndex != null ? BOOKING.times[state.timeIndex] : '';
  if (state.timeIndex != null) showError('time-error', false);
  $('cal-picked').textContent = `Your day: ${whenLabel()}`;
}
$('time-grid').addEventListener('click', (e) => {
  const b = e.target.closest('.time-btn');
  if (!b || b.disabled) return;
  state.timeIndex = Number(b.dataset.time);
  renderTimes();
  updatePaySummary();
});

function pickDate(dateISO) {
  state.dateISO = dateISO;
  state.timeIndex = null;
  $('date-field').value = dateISO || '';
  $('cal-picked').textContent = dateISO ? `Your day: ${dateLabel(dateISO, { weekday: 'long', month: 'long', day: 'numeric' })}` : 'No day picked yet.';
  $('cal-picked').classList.toggle('on', Boolean(dateISO));
  if (dateISO) showError('date-error', false);
  renderCalendar();
  renderTimes();
  updatePaySummary();
}

function shiftMonth(n) {
  const [y, m] = state.month.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  state.month = d.toISOString().slice(0, 7);
  renderCalendar();
}
$('cal-prev').addEventListener('click', () => shiftMonth(-1));
$('cal-next').addEventListener('click', () => shiftMonth(1));
$('cal-grid').addEventListener('click', (e) => {
  const b = e.target.closest('.cal-day');
  if (b && !b.disabled) pickDate(b.dataset.date);
});

async function loadAvailability() {
  try {
    const res = await fetch('/api/availability');
    if (res.ok) { const d = await res.json(); state.used = d.used || {}; state.taken = d.taken || {}; state.limited = d.limited || {}; state.dayShop = d.dayShop || {}; }
  } catch { /* request mode / offline: every open day stays selectable */ }
  useShopSchedule();
  updatePaySummary();
}
renderCalendar();
loadAvailability();

// ---------- Step 4: details ----------
const foundSel = $('found-us');
foundSel.addEventListener('change', () => {
  const other = foundSel.value === 'Other';
  $('found-other-wrap').style.display = other ? 'block' : 'none';
  $('found-other').required = other;
  if (!other) $('found-other').value = '';
});

// phone field: digits only, even on paste
const phoneInput = $('phone');
phoneInput.addEventListener('input', () => {
  const digits = phoneInput.value.replace(/\D/g, '');
  if (phoneInput.value !== digits) phoneInput.value = digits;
});

// ---------- Step 5: pay the deposit (checkout mode) ----------
function updatePaySummary() {
  const j = job();
  $('pay-summary').innerHTML = j && state.dateISO
    ? `<span>${j.service.name} — ${j.vehicle.v}<small>${whenLabel()}${isMobile() ? ' · mobile install, travel fee quoted by text' : (currentShop() ? ` · ${SHOPS[currentShop()].name} shop` : '')}</small></span><b>$${DEPOSIT.dollars} deposit</b>`
    : `<span>Pick your install and day above<small>Your deposit counts toward your total</small></span><b>$${DEPOSIT.dollars} deposit</b>`;
}

const CARD_STYLE = {
  input: { color: '#f4f1ea', fontSize: '16px', backgroundColor: '#07070a' },
  'input::placeholder': { color: '#8b8a93' },
  '.input-container': { borderColor: '#2a2a33', borderRadius: '12px' },
  '.input-container.is-focus': { borderColor: '#e8b64c' },
  '.input-container.is-error': { borderColor: '#ff7a7a' },
  '.message-text': { color: '#8b8a93' },
  '.message-icon': { color: '#8b8a93' },
  '.message-text.is-error': { color: '#ff7a7a' },
};

async function loadCard() {
  const res = await fetch('/api/square-config');
  if (!res.ok) throw new Error('unconfigured');
  const cfg = await res.json();
  if (!window.Square) {
    await new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = cfg.env === 'sandbox' ? 'https://sandbox.web.squarecdn.com/v1/square.js' : 'https://web.squarecdn.com/v1/square.js';
      s.onload = resolve; s.onerror = () => reject(new Error('sdk'));
      document.head.appendChild(s);
    });
  }
  sq.payments = window.Square.payments(cfg.appId, cfg.locationId);
  $('pay-box').style.display = 'block'; // the card form needs a visible box to mount in
  try { sq.card = await sq.payments.card({ style: CARD_STYLE }); }
  catch { sq.card = await sq.payments.card(); }
  await sq.card.attach('#card-container');
}

const PAY_LABEL = `Pay $${DEPOSIT.dollars} Deposit & Lock My Date`;
function enterCheckoutMode() {
  sq.ready = true;
  $('submit-btn').textContent = PAY_LABEL;
  $('submit-note').textContent = 'Secure card payment by Square · Your deposit counts toward your total.';
  $('book-intro').textContent = `Pick your install, pick your day, and pay your $${DEPOSIT.dollars} deposit — your date is locked in on the spot.`;
  $('how-1').textContent = '1 · Pick your install, day & drop-off time';
  $('how-2').textContent = '2 · Pay your deposit by card'; $('how-2a').textContent = `$${DEPOSIT.dollars}`;
  $('how-3').textContent = '3 · Your date is locked in'; $('how-3a').textContent = 'Instantly';
  $('how-4').textContent = '4 · Drop off — we call you when it\'s done'; $('how-4a').textContent = 'Same day';
  updatePaySummary();
}
loadCard().then(enterCheckoutMode).catch((e) => {
  $('pay-box').style.display = 'none'; // request mode: the plain form still works
  if (e.message !== 'unconfigured') console.warn('card form unavailable:', e.message);
});

// ---------- Submit ----------
form.addEventListener('submit', async (e) => {
  showError('form-error', false);
  if (!job()) {
    e.preventDefault();
    showError('pick-error', true);
    $('svc-grid').scrollIntoView({ behavior: 'smooth', block: 'center' });
    return;
  }
  if (!document.querySelector('input[name="install_location"]:checked')) {
    e.preventDefault();
    showError('loc-error', true);
    $('loc-error').scrollIntoView({ behavior: 'smooth', block: 'center' });
    return;
  }
  if (!state.dateISO) {
    e.preventDefault();
    showError('date-error', true);
    $('cal').scrollIntoView({ behavior: 'smooth', block: 'center' });
    return;
  }
  if (state.timeIndex == null) {
    e.preventDefault();
    showError('time-error', true);
    $('time-wrap').scrollIntoView({ behavior: 'smooth', block: 'center' });
    return;
  }
  e.preventDefault();
  if (!sq.ready) {
    // Card form couldn't load: send it as an inquiry (nothing paid, no time held)
    const r = Object.fromEntries(new FormData(form));
    const rb = $('submit-btn');
    rb.disabled = true;
    try {
      const res = await fetch('/api/checkout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          inquiry: true, interest: `${job().service.name} — ${job().vehicle.v}`, vehicle: r.vehicle, message: r.notes || 'Booking request (card form was unavailable)',
          name: r.name, phone: r.phone, email: r.email, city: r.city,
          preferred: `${state.dateISO} at ${BOOKING.times[state.timeIndex] || ''}`,
          foundUs: r.how_did_you_find_us, foundUsOther: r.how_did_you_find_us_other || '', track: window.A1_TRACK?.get() || null,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Something went wrong. Please call or text us.');
      try { sessionStorage.setItem('a1-inq-sent', '1'); } catch {}
      location.href = 'thanks.html?inquiry=1';
    } catch (err) {
      showError('form-error', true, err.message);
      rb.disabled = false;
    }
    return;
  }

  if (!$('policy').checked) return showError('form-error', true, 'Please tick the deposit policy box to continue.');

  const btn = $('submit-btn');
  const fail = (msg) => { showError('form-error', true, msg); btn.disabled = false; btn.textContent = PAY_LABEL; };
  btn.disabled = true;
  btn.textContent = 'Processing…';

  const f = Object.fromEntries(new FormData(form));
  const [given, ...rest] = f.name.trim().split(/\s+/);
  try {
    const result = await sq.card.tokenize();
    if (result.status !== 'OK') throw new Error(result.errors?.[0]?.message || 'Please check your card details.');

    // Bank verification for the charge (may show a quick check from the card's bank)
    let verificationToken;
    try {
      const v = await sq.payments.verifyBuyer(result.token, {
        intent: 'CHARGE', amount: (DEPOSIT.cents / 100).toFixed(2), currencyCode: DEPOSIT.currency,
        billingContact: { givenName: given, familyName: rest.join(' '), email: f.email, phone: f.phone },
      });
      verificationToken = v?.token;
    } catch { /* not required for most US cards; the server still validates */ }

    const res = await fetch('/api/checkout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        serviceId: state.serviceId, vehicleIndex: state.vehicleIndex, dateISO: state.dateISO, timeIndex: state.timeIndex,
        installLocation: f.install_location || '', mobileAddress: f.mobile_install_address || '', vehicle: f.vehicle, name: f.name, phone: f.phone,
        email: f.email, city: f.city, notes: f.notes,
        foundUs: f.how_did_you_find_us, foundUsOther: f.how_did_you_find_us_other || '',
        sourceId: result.token, verificationToken, policyAccepted: true, track: window.A1_TRACK?.get() || null,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 409) {
      pickDate(null);
      await loadAvailability();
      showError('date-error', true, data.error || 'That time was just taken. Please pick another.');
      $('cal').scrollIntoView({ behavior: 'smooth', block: 'center' });
      btn.disabled = false; btn.textContent = PAY_LABEL;
      return;
    }
    if (!res.ok) throw new Error(data.error || 'Something went wrong. Please try again.');
    try { sessionStorage.setItem('a1-booking', JSON.stringify(data)); } catch {}
    location.href = 'thanks.html?paid=1';
  } catch (err) {
    fail(err.message);
  }
});
