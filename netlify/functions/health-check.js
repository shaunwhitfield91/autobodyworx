// health-check.js — scheduled every 15 minutes (see netlify.toml).
// If the enquiry importer has not completed a clean run for 20+ minutes, texts you once
// (and again if still broken after 6 hours). Texts "back to normal" when it recovers.
// Needs the same Netlify variables as send-ready-sms (SUPABASE_SERVICE_KEY, TWILIO_*).
// Optional: ALERT_PHONE = the mobile to text (defaults to the business number).

const SUPABASE_URL = 'https://isxycoxqlummscxmdckj.supabase.co';
const DEFAULT_ALERT_PHONE = '07548841212';
const STALE_MINUTES = 20;
const REALERT_HOURS = 6;

async function sendText(body) {
  const sid = process.env.TWILIO_ACCOUNT_SID, token = process.env.TWILIO_AUTH_TOKEN, from = process.env.TWILIO_FROM_NUMBER;
  if (!sid || !token || !from) throw new Error('Twilio is not configured in Netlify');
  let phone = (process.env.ALERT_PHONE || DEFAULT_ALERT_PHONE).replace(/\s/g, '').replace(/^0/, '+44');
  if (!phone.startsWith('+')) phone = '+44' + phone;
  const r = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
    method: 'POST',
    headers: { Authorization: 'Basic ' + Buffer.from(`${sid}:${token}`).toString('base64'), 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ To: phone, From: from, Body: body }).toString()
  });
  const j = await r.json();
  if (j.error_code || !j.sid) throw new Error('Text failed: ' + (j.message || j.error_code));
}

exports.handler = async () => {
  const key = process.env.SUPABASE_SERVICE_KEY;
  if (!key) return { statusCode: 500, body: 'SUPABASE_SERVICE_KEY missing' };
  const H = { apikey: key, Authorization: `Bearer ${key}` };
  const r = await fetch(`${SUPABASE_URL}/rest/v1/system_health?key=eq.enquiry-import&select=*`, { headers: H });
  const rows = await r.json();
  const row = Array.isArray(rows) ? rows[0] : null;
  if (!row) { console.log('health-check: importer has not reported yet — nothing to compare'); return { statusCode: 200, body: 'no heartbeat yet' }; }

  const now = Date.now();
  const lastOk = row.last_ok_at ? new Date(row.last_ok_at).getTime() : 0;
  const stale = !lastOk || (now - lastOk) > STALE_MINUTES * 60000;
  const alertedAt = row.alerted_at ? new Date(row.alerted_at).getTime() : 0;
  const patch = async (obj) => fetch(`${SUPABASE_URL}/rest/v1/system_health?key=eq.enquiry-import`, {
    method: 'PATCH', headers: { ...H, 'Content-Type': 'application/json', Prefer: 'return=minimal' }, body: JSON.stringify(obj)
  });

  try {
    if (stale && (!alertedAt || (now - alertedAt) > REALERT_HOURS * 3600000)) {
      const since = lastOk ? new Date(lastOk).toLocaleString('en-GB', { timeZone: 'Europe/London', weekday: 'short', hour: '2-digit', minute: '2-digit' }) : 'ever';
      const why = row.last_error ? ' Error: ' + String(row.last_error).slice(0, 90) : '';
      await sendText(`PanelPro ALERT: new HubSpot enquiries are NOT reaching PanelPro. Last good check: ${since}.${why} Look in Netlify > Logs > Functions > enquiry-import.`);
      await patch({ alerted_at: new Date().toISOString() });
      return { statusCode: 200, body: 'alert sent' };
    }
    if (!stale && alertedAt) {
      await sendText('PanelPro: enquiry import is working again. Any enquiries that arrived meanwhile are being imported now.');
      await patch({ alerted_at: null });
      return { statusCode: 200, body: 'recovery sent' };
    }
  } catch (e) {
    console.error('health-check:', e.message);
    return { statusCode: 500, body: e.message };
  }
  return { statusCode: 200, body: stale ? 'stale, already alerted' : 'ok' };
};
