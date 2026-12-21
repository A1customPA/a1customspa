// Shared scheduling math for the booking page (browser) and the checkout
// functions (server). Day-based: a customer books a DAY, and each job takes
// some of that day's units (see BOOKING.dayUnits in catalog.mjs).

import { BOOKING, TIMEZONE, SERVICES } from './catalog.mjs';

export const isISODate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || '');

// Weekday of a calendar date, independent of the viewer's timezone
export const weekdayOf = (dateISO) => new Date(`${dateISO}T12:00:00Z`).getUTCDay();

export function addDays(dateISO, n) {
  const d = new Date(`${dateISO}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

// Today's date at the shop (server runs in UTC, customers anywhere)
export function shopToday() {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', { timeZone: TIMEZONE, year: 'numeric', month: '2-digit', day: '2-digit' })
      .formatToParts(new Date()).map((x) => [x.type, x.value])
  );
  return `${p.year}-${p.month}-${p.day}`;
}

export const firstBookableDate = () => addDays(shopToday(), BOOKING.leadDays);
export const lastBookableDate = () => addDays(shopToday(), BOOKING.windowDays);

// Is the shop taking online bookings for this date at all?
export function dateOpen(dateISO) {
  if (!isISODate(dateISO)) return false;
  if (dateISO < firstBookableDate() || dateISO > lastBookableDate()) return false;
  if (BOOKING.closedDates.includes(dateISO)) return false;
  return !BOOKING.closedWeekdays.includes(weekdayOf(dateISO));
}

export function jobFor(serviceId, vehicleIndex) {
  const service = SERVICES[serviceId];
  const vehicle = service?.vehicles[Number(vehicleIndex)];
  return service && vehicle ? { service, vehicle, units: vehicle.units } : null;
}

// Can a job needing `units` go on a day that already has `used` units taken?
export const fits = (units, used = 0) => used + units <= BOOKING.dayUnits;

export function dateLabel(dateISO, opts = { weekday: 'long', month: 'long', day: 'numeric' }) {
  return new Date(`${dateISO}T12:00:00Z`).toLocaleDateString('en-US', { ...opts, timeZone: 'UTC' });
}
