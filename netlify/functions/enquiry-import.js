// enquiry-import.js — scheduled every 5 minutes (see netlify.toml).
// Imports new HubSpot enquiry emails from the Outlook/Microsoft 365 mailbox as pending jobs,
// then reports in to the system_health table so PanelPro (and health-check.js) can tell it is alive.
const { runImport } = require('./enquiry-lib');

const SUPABASE_URL = 'https://isxycoxqlummscxmdckj.supabase.co';

async function heartbeat(ok, error, detail) {
  const key = process.env.SUPABASE_SERVICE_KEY;
  if (!key) return;
  const now = new Date().toISOString();
  const row = { key: 'enquiry-import', last_run_at: now, last_error: ok ? null : String(error || 'unknown error').slice(0, 500), detail: detail || null };
  if (ok) row.last_ok_at = now;   // only moved forward on a clean run
  try {
    await fetch(`${SUPABASE_URL}/rest/v1/system_health`, {
      method: 'POST',
      headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify(row)
    });
  } catch (e) { console.error('heartbeat failed:', e.message); }
}

exports.handler = async () => {
  try {
    const report = await runImport(process.env, { dry: false });
    console.log('enquiry-import:', JSON.stringify(report));
    const ok = !!report.ok && !report.error;
    await heartbeat(ok, report.error, { checked: report.checked, created: (report.created || []).length, problems: (report.problems || []).length, imageShrink: report.imageShrink });
    return { statusCode: 200, body: JSON.stringify({ ok: report.ok, created: (report.created || []).length, error: report.error }) };
  } catch (e) {
    console.error('enquiry-import failed:', e.message);
    await heartbeat(false, e.message, null);
    return { statusCode: 500, body: e.message };
  }
};
