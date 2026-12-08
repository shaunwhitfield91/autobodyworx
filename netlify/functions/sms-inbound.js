// sms-inbound.js — Twilio calls this whenever someone texts your Twilio number.
//  - checks the request really came from Twilio (signature)
//  - STOP / UNSUBSCRIBE etc  -> adds the number to the marketing opt-out list and confirms
//  - START / UNSTOP          -> removes them from the opt-out list
//  - anything else           -> saved to the PanelPro inbox (Marketing tab > Replies)
//                               AND added to the customer's job (the "New reply" badge + message log on the job)
// Twilio setting (one-off): Phone Numbers > your number > Messaging > "A message comes in"
//   = Webhook, HTTP POST, https://panelprocrm.netlify.app/.netlify/functions/sms-inbound
const crypto = require('crypto');
const L = require('./marketing-lib');
const SUPABASE_URL = 'https://isxycoxqlummscxmdckj.supabase.co';

const twiml = (msg) => ({
  statusCode: 200, headers: { 'Content-Type': 'text/xml' },
  body: '<?xml version="1.0" encoding="UTF-8"?><Response>' + (msg ? `<Message>${msg.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</Message>` : '') + '</Response>'
});

function validSignature(event, params, authToken) {
  const sig = event.headers['x-twilio-signature'] || event.headers['X-Twilio-Signature'];
  if (!sig || !authToken) return false;
  const site = (process.env.URL || 'https://panelprocrm.netlify.app').replace(/\/$/, '');
  const host = event.headers['x-forwarded-host'] || event.headers.host;
  const urls = new Set([process.env.SMS_INBOUND_URL, event.rawUrl, `${site}/.netlify/functions/sms-inbound`,
    host ? `https://${host}/.netlify/functions/sms-inbound` : null].filter(Boolean));
  const data = Object.keys(params).sort().reduce((acc, k) => acc + k + params[k], '');
  const a = Buffer.from(sig);
  for (const u of urls) {
    const good = Buffer.from(crypto.createHmac('sha1', authToken).update(u + data).digest('base64'));
    if (a.length === good.length && crypto.timingSafeEqual(a, good)) return true;
  }
  return false;
}

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return { statusCode: 405, body: 'POST only' };
  const key = process.env.SUPABASE_SERVICE_KEY;
  if (!key) return { statusCode: 500, body: 'Not configured' };
  const raw = event.isBase64Encoded ? Buffer.from(event.body || '', 'base64').toString() : (event.body || '');
  const params = Object.fromEntries(new URLSearchParams(raw));
  if (!validSignature(event, params, process.env.TWILIO_AUTH_TOKEN)) return { statusCode: 403, body: 'Invalid signature' };

  const H = { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' };
  const from = String(params.From || '');
  const phone = L.normalisePhone(from) || from;      // non-UK numbers are kept as Twilio sent them
  const body = String(params.Body || '').slice(0, 1600);
  const kind = L.replyKind(body);
  const sid = params.MessageSid || params.SmsSid || null;
  if (!phone) return twiml('');

  // Save first. If Twilio retries, the unique message id makes the second copy a no-op.
  const ins = await fetch(`${SUPABASE_URL}/rest/v1/sms_inbox?on_conflict=twilio_sid`, {
    method: 'POST', headers: { ...H, Prefer: 'resolution=ignore-duplicates,return=representation' },
    body: JSON.stringify({ direction: 'in', phone, body, kind, twilio_sid: sid, read_at: kind === 'reply' ? null : new Date().toISOString() })
  });
  if (!ins.ok) return { statusCode: 500, body: 'Could not save' };      // Twilio will retry
  const saved = await ins.json().catch(() => []);
  const duplicate = Array.isArray(saved) && saved.length === 0;
  if (duplicate) return twiml('');

  if (kind === 'stop') {
    await fetch(`${SUPABASE_URL}/rest/v1/marketing_optouts`, {
      method: 'POST', headers: { ...H, Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify({ phone, source: 'reply', opted_out_at: new Date().toISOString() })
    });
    return twiml("You've been unsubscribed from Auto Bodyworx marketing texts. No more will be sent.");
  }
  if (kind === 'start') {
    await fetch(`${SUPABASE_URL}/rest/v1/marketing_optouts?phone=eq.${encodeURIComponent(phone)}`, { method: 'DELETE', headers: H });
    return twiml("You're back on the Auto Bodyworx list. Text STOP at any time to opt out.");
  }

  // Also file it on the customer's most recent booked/quoted/completed job, as the original version of this function did
  try {
    const local = phone.startsWith('+447') ? '0' + phone.slice(3) : null;      // 07700900123
    const variants = new Set([phone, phone.replace('+', ''), local, local && local.replace(/^(\d{5})(\d{6})$/, '$1 $2')].filter(Boolean));
    const or = [...variants].map(v => `customer_phone.eq.${encodeURIComponent(v)}`).join(',');
    const jr = await fetch(`${SUPABASE_URL}/rest/v1/jobs?or=(${or})&status=in.(booked,quoted,completed)&order=created_at.desc&limit=1`, { headers: H });
    const jobs = jr.ok ? await jr.json() : [];
    if (Array.isArray(jobs) && jobs.length) {
      const job = jobs[0], now = new Date().toISOString();
      const entry = `[${now.slice(0, 16).replace('T', ' ')}] Customer: ${body}`;
      await fetch(`${SUPABASE_URL}/rest/v1/jobs?id=eq.${job.id}`, {
        method: 'PATCH', headers: { ...H, Prefer: 'return=minimal' },
        body: JSON.stringify({ sms_inbox: job.sms_inbox ? job.sms_inbox + '\n' + entry : entry, sms_unread: true })
      });
    }
  } catch (e) { /* the reply is already saved in the inbox; the job note is a bonus */ }

  // Optional "ding" to your own phone for real replies: set REPLY_ALERT=on in Netlify (costs one text part each)
  if ((process.env.REPLY_ALERT || '').toLowerCase() === 'on' && process.env.TWILIO_ACCOUNT_SID) {
    try {
      const to = process.env.ALERT_PHONE || '07548841212';
      const sidT = process.env.TWILIO_ACCOUNT_SID;
      await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sidT}/Messages.json`, {
        method: 'POST',
        headers: { Authorization: 'Basic ' + Buffer.from(`${sidT}:${process.env.TWILIO_AUTH_TOKEN}`).toString('base64'), 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ To: L.normalisePhone(to) || to, From: process.env.TWILIO_FROM_NUMBER, Body: `PanelPro: text from ${phone}: ${body.slice(0, 100)}` }).toString()
      });
    } catch (e) { /* the reply is already saved; the alert is a nice-to-have */ }
  }
  return twiml('');
};
