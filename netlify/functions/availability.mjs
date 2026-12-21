// GET /api/availability → { used: { 'YYYY-MM-DD': unitsTaken }, taken: { 'YYYY-MM-DD': [timeIndex…] }, dayUnits, times }
// The booking page turns this into which days and drop-off times a given job
// still fits on (js/booking-core.mjs). Netlify Functions v2 (ESM) is required for Blobs.

import { json, store, takenByDay } from '../lib/server.mjs';
import { BOOKING } from '../../js/catalog.mjs';
import { shopToday } from '../../js/booking-core.mjs';

export default async () => {
  try {
    const { taken, limited, dayShop } = await takenByDay(store(), shopToday());
    const used = Object.fromEntries(Object.entries(taken).map(([d, list]) => [d, list.length]));
    return json({ used, taken, limited, dayShop, dayUnits: BOOKING.dayUnits, times: BOOKING.times });
  } catch (e) {
    console.error('availability read failed:', e.message);
    return json({ error: 'Availability unavailable' }, 503);
  }
};

export const config = { path: '/api/availability' };
