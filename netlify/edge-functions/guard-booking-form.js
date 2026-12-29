// Guards the "booking" alert form.
//
// The owner's email + text alerts fire from a Netlify form. Netlify accepts a
// form post on any page of the site, from anyone, so without this a stranger
// could post the form directly and send the owner a fake "DEPOSIT PAID" alert.
//
// Every form-style POST to the site must carry a key that only the
// site's own server can work out. The checkout function sends it; nobody else
// can. Anything without it is refused before the form ever sees it.

const enc = new TextEncoder();

async function alertKey(secret) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode('a1-booking-alert'));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// Same time whether the first or the last character is wrong
function same(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export default async (req) => {
  // The site's own endpoints take JSON, which the form system never accepts,
  // so those pass. A form-style post to them is refused like any other.
  const { pathname } = new URL(req.url);
  const type = (req.headers.get('content-type') || '').toLowerCase();
  const formStyle = type.includes('urlencoded') || type.includes('multipart');
  if ((pathname.startsWith('/api/') || pathname.startsWith('/.netlify/')) && !formStyle) return;

  const secret = Netlify.env.get('SQUARE_ACCESS_TOKEN') || Netlify.env.get('ADMIN_KEY');
  const given = req.headers.get('x-alert-key') || '';
  if (secret && given && same(given, await alertKey(secret))) return; // the site's own server: let it through
  return new Response('Forbidden', { status: 403, headers: { 'cache-control': 'no-store' } });
};

export const config = {
  path: '/*',
  method: 'POST',
};
