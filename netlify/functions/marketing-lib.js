// marketing-lib.js — shared helpers for the Marketing texts and the opt-out page.
const crypto = require('crypto');

const BUSINESS_NAME = 'Auto Bodyworx';

// UK mobile only (07… / +447… / 00447…). Anything else returns null (landlines can't take marketing texts).
function normalisePhone(raw) {
  if (raw === null || raw === undefined) return null;
  let s = String(raw).trim().replace(/\(0\)/g, '').replace(/[^\d+]/g, '');
  if (s.startsWith('+')) s = s.slice(1);
  else if (s.startsWith('00')) s = s.slice(2);
  else if (s.startsWith('0')) s = '44' + s.slice(1);
  else if (!s.startsWith('44')) s = '44' + s;
  const e164 = '+' + s;
  return /^\+447\d{9}$/.test(e164) ? e164 : null;
}

function firstName(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  while (parts.length && /^(mr|mrs|ms|miss|mx|dr|prof|sir)\.?$/i.test(parts[0])) parts.shift();
  if (!parts.length) return 'there';
  const f = parts[0].replace(/[^A-Za-z'’-]/g, '');
  if (f.length < 2) return 'there';
  return (f === f.toUpperCase() || f === f.toLowerCase()) ? f[0].toUpperCase() + f.slice(1).toLowerCase() : f;
}

// Replace {first_name} and {vehicle}; swap curly quotes/dashes so the text stays cheap plain-SMS
function render(template, contact) {
  const c = contact || {};
  const veh = String(c.vehicle || '').trim() || 'vehicle';
  return String(template || '')
    .replace(/\{\s*first_?name\s*\}/gi, firstName(c.name))
    .replace(/\{\s*vehicle\s*\}/gi, veh)
    .replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-').replace(/…/g, '...')
    .trim();
}

function unsubToken(phone, secret) {
  const id = Buffer.from(String(phone).replace('+', '')).toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update('unsub:' + phone).digest('base64url').slice(0, 22);
  return id + '.' + sig;
}
function readUnsubToken(token, secret) {
  const [id, sig] = String(token || '').split('.');
  if (!id || !sig) return null;
  let digits; try { digits = Buffer.from(id, 'base64url').toString(); } catch (e) { return null; }
  if (!/^447\d{9}$/.test(digits)) return null;
  const phone = '+' + digits;
  const good = crypto.createHmac('sha256', secret).update('unsub:' + phone).digest('base64url').slice(0, 22);
  const a = Buffer.from(sig), b = Buffer.from(good);
  return (a.length === b.length && crypto.timingSafeEqual(a, b)) ? phone : null;
}

function footer(siteUrl, token) { return `\n${BUSINESS_NAME}. Opt out: ${siteUrl}/u/${token}`; }

const GSM = /^[A-Za-z0-9 \r\n@£$¥èéùìòÇØøÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ!"#¤%&'()*+,\-.\/:;<=>?¡ÄÖÑÜ§¿äöñüà^{}\\\[~\]|€]*$/;
function smsInfo(text) {
  const gsm = GSM.test(text);
  const len = gsm ? text.replace(/[\^{}\\\[~\]|€]/g, '$&$&').length : [...text].length;
  const segments = gsm ? (len <= 160 ? 1 : Math.ceil(len / 153)) : (len <= 70 ? 1 : Math.ceil(len / 67));
  return { gsm, chars: len, segments };
}

// Marketing texts only between 8am and 8pm UK time
function ukHour(d) { return parseInt(new Date(d || Date.now()).toLocaleString('en-GB', { timeZone: 'Europe/London', hour: 'numeric', hour12: false }), 10) % 24; }
function withinSendingHours(d) { const h = ukHour(d); return h >= 8 && h < 20; }

module.exports = { BUSINESS_NAME, normalisePhone, firstName, render, unsubToken, readUnsubToken, footer, smsInfo, withinSendingHours, ukHour };
