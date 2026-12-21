// Public Square ids for the embedded card form (the secret token never leaves
// the server). 503 until configured → the booking page falls back to the
// plain "request my appointment" form instead of a broken card box.

import { json, squareReady } from '../lib/server.mjs';

export default async () => {
  if (!squareReady()) return json({ error: 'Payments not configured yet' }, 503);
  return json({
    appId: process.env.SQUARE_APPLICATION_ID,
    locationId: process.env.SQUARE_LOCATION_ID,
    env: process.env.SQUARE_ENV === 'sandbox' ? 'sandbox' : 'production',
  });
};

export const config = { path: '/api/square-config' };
