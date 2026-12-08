// unsubscribe.js — the opt-out page every marketing text links to (/u/<token>).
// GET shows a confirm button (so link-scanners that merely "visit" the link don't opt anyone out);
// POST records the opt-out. The token is signed, so nobody can opt out numbers they weren't sent.
const L = require('./marketing-lib');
const SUPABASE_URL = 'https://isxycoxqlummscxmdckj.supabase.co';

const page = (title, inner) => ({
  statusCode: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' },
  body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${title}</title>
<style>body{font-family:system-ui,-apple-system,Segoe UI,sans-serif;background:#f4f5f7;margin:0;display:flex;min-height:100vh;align-items:center;justify-content:center;padding:16px}
.c{background:#fff;border-radius:14px;padding:28px 24px;max-width:380px;width:100%;box-shadow:0 2px 14px rgba(0,0,0,.08);text-align:center}
h1{font-size:19px;margin:0 0 10px}p{color:#555;font-size:14px;line-height:1.5;margin:0 0 18px}
button{background:#111;color:#fff;border:0;border-radius:10px;padding:12px 22px;font-size:15px;font-weight:600;cursor:pointer;width:100%}</style></head><body><div class="c">${inner}</div></body></html>`
});

exports.handler = async (event) => {
  const key = process.env.SUPABASE_SERVICE_KEY;
  const token = (event.queryStringParameters && event.queryStringParameters.t) || '';
  const phone = key ? L.readUnsubToken(token, key) : null;
  if (!phone) return page('Link not valid', '<h1>This link isn\'t valid</h1><p>It may have been copied incorrectly. To stop texts from Auto Bodyworx, call or text 07548841212 and we\'ll remove you.</p>');

  if (event.httpMethod === 'POST') {
    const r = await fetch(`${SUPABASE_URL}/rest/v1/marketing_optouts`, {
      method: 'POST',
      headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify({ phone, source: 'link', opted_out_at: new Date().toISOString() })
    });
    if (!r.ok) return page('Something went wrong', '<h1>Something went wrong</h1><p>Please try again, or call 07548841212 and we\'ll remove you straight away.</p>');
    return page('Unsubscribed', '<h1>You\'re unsubscribed ✓</h1><p>You won\'t receive any more marketing texts from Auto Bodyworx. Messages about a job we\'re working on may still be sent.</p>');
  }
  const shown = phone.replace(/^\+44/, '0').replace(/^(.{5}).*(.{3})$/, '$1 ••• $2');
  return page('Stop texts', `<h1>Stop marketing texts?</h1><p>Confirm to stop texts from Auto Bodyworx to <b>${shown}</b>.</p><form method="POST"><button type="submit">Yes, unsubscribe me</button></form>`);
};
