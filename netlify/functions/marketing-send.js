// marketing-send.js — sends marketing texts to past customers. Owner (admin) only.
// The browser sends small batches of people; everything is re-checked HERE before a text goes out:
//  - caller must be the admin   - number must belong to a past customer in the CRM
//  - not opted out              - not texted by marketing in the last N days
//  - only 8am-8pm UK time       - every text carries the business name + "Txt STOP to opt out"
const L = require('./marketing-lib');

const SUPABASE_URL = 'https://isxycoxqlummscxmdckj.supabase.co';
const MAX_BATCH = 15;
const json = (statusCode, obj) => ({ statusCode, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(obj) });

let _validCache = { at: 0, set: null };
async function pagedJobs(H, query) {
  const out = [];
  for (let off = 0; off < 50000; off += 1000) {
    const r = await fetch(`${SUPABASE_URL}/rest/v1/jobs?${query}&order=id.asc&limit=1000&offset=${off}`, { headers: H });
    const rows = await r.json();
    if (!Array.isArray(rows)) throw new Error('Could not read customers');
    out.push(...rows);
    if (rows.length < 1000) break;
  }
  return out;
}
async function pastCustomerPhones(H) {
  if (_validCache.set && Date.now() - _validCache.at < 5 * 60000) return _validCache.set;
  const rows = await pagedJobs(H, 'select=customer_phone&status=eq.completed&archived=eq.false');
  const set = new Set(rows.map(r => L.normalisePhone(r.customer_phone)).filter(Boolean));
  _validCache = { at: Date.now(), set };
  return set;
}

async function requireAdmin(event, key) {
  const tok = (event.headers.authorization || event.headers.Authorization || '').replace(/^Bearer\s+/i, '');
  if (!tok) return null;
  const u = await fetch(`${SUPABASE_URL}/auth/v1/user`, { headers: { apikey: key, Authorization: `Bearer ${tok}` } });
  if (!u.ok) return null;
  const user = await u.json();
  const p = await fetch(`${SUPABASE_URL}/rest/v1/profiles?id=eq.${user.id}&select=role`, { headers: { apikey: key, Authorization: `Bearer ${key}` } });
  const rows = await p.json();
  return (Array.isArray(rows) && rows[0] && rows[0].role === 'admin') ? user : null;
}

async function twilioSend(to, body) {
  const sid = process.env.TWILIO_ACCOUNT_SID, token = process.env.TWILIO_AUTH_TOKEN, from = process.env.TWILIO_FROM_NUMBER;
  const r = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
    method: 'POST',
    headers: { Authorization: 'Basic ' + Buffer.from(`${sid}:${token}`).toString('base64'), 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ To: to, From: from, Body: body }).toString()
  });
  const j = await r.json();
  if (j.error_code || !j.sid) throw new Error(j.message || ('Twilio error ' + j.error_code));
  return j.sid;
}

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return json(405, { error: 'POST only' });
  const key = process.env.SUPABASE_SERVICE_KEY;
  if (!key || !process.env.TWILIO_ACCOUNT_SID || !process.env.TWILIO_AUTH_TOKEN || !process.env.TWILIO_FROM_NUMBER) {
    return json(500, { error: 'Twilio / Supabase credentials are not configured in Netlify' });
  }
  const H = { apikey: key, Authorization: `Bearer ${key}` };
  const HJ = { ...H, 'Content-Type': 'application/json' };
  const site = (process.env.URL || 'https://panelprocrm.netlify.app').replace(/\/$/, '');

  const user = await requireAdmin(event, key);
  if (!user) return json(403, { error: 'Marketing is for the owner only (or your login has expired — refresh and try again)' });

  let body; try { body = JSON.parse(event.body || '{}'); } catch (e) { return json(400, { error: 'Bad request' }); }
  // ── Reply to someone who texted in (owner only; only to numbers that have texted us, never to opted-out numbers) ──
  if (body.action === 'reply') {
    const to = L.normalisePhone(body.to) || String(body.to || '');
    const text = String(body.text || '').trim();
    if (!to || !text) return json(400, { error: 'Write a reply first' });
    if (text.length > 480) return json(400, { error: 'Reply is too long (480 characters max)' });
    const had = await (await fetch(`${SUPABASE_URL}/rest/v1/sms_inbox?phone=eq.${encodeURIComponent(to)}&direction=eq.in&select=id&limit=1`, { headers: H })).json();
    if (!Array.isArray(had)) return json(502, { error: 'Could not check the inbox — has sms-inbox.sql been run?' });
    if (!had.length) return json(400, { error: 'You can only reply to numbers that have texted in' });
    const oo = await (await fetch(`${SUPABASE_URL}/rest/v1/marketing_optouts?phone=eq.${encodeURIComponent(to)}&select=phone`, { headers: H })).json();
    if (!Array.isArray(oo)) return json(502, { error: 'Could not check opt-outs — nothing was sent.' });
    if (oo.length) return json(400, { error: 'That number has opted out of texts, so no reply was sent. Phone them instead.' });
    let sid;
    try { sid = await twilioSend(to, text); } catch (e) { return json(502, { error: 'Reply failed: ' + e.message }); }
    await fetch(`${SUPABASE_URL}/rest/v1/sms_inbox`, { method: 'POST', headers: { ...HJ, Prefer: 'return=minimal' },
      body: JSON.stringify({ direction: 'out', phone: to, body: text, kind: 'reply', twilio_sid: sid, read_at: new Date().toISOString() }) });
    return json(200, { success: true });
  }

  const template = String(body.template || '').trim();
  if (!template) return json(400, { error: 'Write a message first' });
  if (template.length > 600) return json(400, { error: 'Message is too long (600 characters max, before the opt-out line)' });

  // ── Test text to one number (the owner's own phone) ──
  if (body.action === 'test') {
    const to = L.normalisePhone(body.to);
    if (!to) return json(400, { error: 'Enter a UK mobile number for the test' });
    const text = '[TEST] ' + L.render(template, body.sample) + L.footer();
    try { await twilioSend(to, text); return json(200, { success: true, sent: text }); }
    catch (e) { return json(502, { error: 'Test failed: ' + e.message }); }
  }

  // ── Real send (small batch) ──
  if (!L.withinSendingHours()) return json(403, { error: 'Marketing texts only go out between 8am and 8pm UK time. Try again then.' });
  const gapDays = Math.min(365, Math.max(7, parseInt(body.minGapDays, 10) || 30));
  const people = (Array.isArray(body.recipients) ? body.recipients : []).slice(0, MAX_BATCH);
  if (!people.length) return json(400, { error: 'No recipients' });

  let valid;
  try { valid = await pastCustomerPhones(H); } catch (e) { return json(502, { error: e.message }); }

  const results = [], eligible = [], seen = new Set();
  for (const p of people) {
    const phone = L.normalisePhone(p.phone);
    const name = String(p.name || '').slice(0, 80);
    if (!phone) { results.push({ phone: p.phone, name, status: 'skipped', reason: 'Not a UK mobile number' }); continue; }
    if (seen.has(phone)) continue;
    seen.add(phone);
    if (!valid.has(phone)) { results.push({ phone, name, status: 'skipped', reason: 'Not a past customer in the CRM' }); continue; }
    eligible.push({ phone, name, vehicle: String(p.vehicle || '').slice(0, 60) });
  }

  const list = eligible.map(e => encodeURIComponent(e.phone)).join(',');
  let optedOut = new Set(), recent = new Set();
  if (eligible.length) {
    const o = await (await fetch(`${SUPABASE_URL}/rest/v1/marketing_optouts?phone=in.(${list})&select=phone`, { headers: H })).json();
    if (!Array.isArray(o)) return json(502, { error: 'Could not check opt-outs — nothing was sent. Has marketing.sql been run?' });
    optedOut = new Set(o.map(x => x.phone));
    const since = new Date(Date.now() - gapDays * 86400000).toISOString();
    const rc = await (await fetch(`${SUPABASE_URL}/rest/v1/marketing_sends?phone=in.(${list})&status=in.(sent,sending)&sent_at=gte.${since}&select=phone`, { headers: H })).json();
    if (!Array.isArray(rc)) return json(502, { error: 'Could not check recent texts — nothing was sent.' });
    recent = new Set(rc.map(x => x.phone));
  }
  const toSend = [];
  for (const e of eligible) {
    if (optedOut.has(e.phone)) results.push({ phone: e.phone, name: e.name, status: 'skipped', reason: 'Opted out' });
    else if (recent.has(e.phone)) results.push({ phone: e.phone, name: e.name, status: 'skipped', reason: `Already texted in the last ${gapDays} days` });
    else toSend.push(e);
  }

  let campaignId = parseInt(body.campaignId, 10) || null;
  if (toSend.length && !campaignId) {
    const c = await fetch(`${SUPABASE_URL}/rest/v1/marketing_campaigns`, {
      method: 'POST', headers: { ...HJ, Prefer: 'return=representation' },
      body: JSON.stringify({ name: String(body.name || 'Campaign').slice(0, 100), template, created_by: user.id })
    });
    const cj = await c.json();
    if (!Array.isArray(cj) || !cj[0]) return json(502, { error: 'Could not start the campaign — nothing was sent.' });
    campaignId = cj[0].id;
  }

  const sendOne = async (e) => {
    const text = L.render(template, e) + L.footer();
    // log first as 'sending' so a retry/double-click can never text the same person twice
    const lr = await fetch(`${SUPABASE_URL}/rest/v1/marketing_sends`, {
      method: 'POST', headers: { ...HJ, Prefer: 'return=representation' },
      body: JSON.stringify({ campaign_id: campaignId, phone: e.phone, customer_name: e.name, body: text, status: 'sending' })
    });
    const lj = await lr.json();
    const logId = Array.isArray(lj) && lj[0] ? lj[0].id : null;
    if (!logId) { results.push({ phone: e.phone, name: e.name, status: 'failed', reason: 'Could not log the text, so it was not sent' }); return; }
    try {
      const sid = await twilioSend(e.phone, text);
      await fetch(`${SUPABASE_URL}/rest/v1/marketing_sends?id=eq.${logId}`, { method: 'PATCH', headers: HJ, body: JSON.stringify({ status: 'sent', twilio_sid: sid }) });
      results.push({ phone: e.phone, name: e.name, status: 'sent' });
    } catch (err) {
      await fetch(`${SUPABASE_URL}/rest/v1/marketing_sends?id=eq.${logId}`, { method: 'PATCH', headers: HJ, body: JSON.stringify({ status: 'failed', error: String(err.message).slice(0, 300) }) });
      results.push({ phone: e.phone, name: e.name, status: 'failed', reason: err.message });
    }
  };
  for (let i = 0; i < toSend.length; i += 5) await Promise.all(toSend.slice(i, i + 5).map(sendOne));

  return json(200, { success: true, campaignId, results });
};
