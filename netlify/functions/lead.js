// netlify/functions/lead.js
// "Book a call!" leads from make.html, saved to the same Google Sheet as the waitlist, in a tab called "Leads".
// The tab (with its headings) is created automatically the first time someone sends the form.
// Columns: A date · B name · C company · D email · E phone · F package · G total (A$, before GST) · H page
// Uses the same Netlify settings as waitlist.js: GOOGLE_PRIVATE_KEY_B64, GOOGLE_SERVICE_ACCOUNT_EMAIL, GOOGLE_SHEET_ID.

const { google } = require('googleapis');

const TAB = 'Leads';
const HEADINGS = ['Date', 'Name', 'Company', 'Email', 'Phone', 'Package', 'Total (A$ ex GST)', 'Page'];

const headers = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Cache-Control': 'no-store',
};
const reply = (code, body) => ({ statusCode: code, headers, body: JSON.stringify(body) });

function sheetsClient() {
  const privateKey = Buffer.from(process.env.GOOGLE_PRIVATE_KEY_B64, 'base64').toString('utf8');
  const auth = new google.auth.JWT({
    email: process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL,
    key: privateKey,
    scopes: ['https://www.googleapis.com/auth/spreadsheets'],
  });
  return google.sheets({ version: 'v4', auth });
}

// 21/12/2026 8:44 in Melbourne time (24-hour, no seconds)
function melbourneTime(d = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-AU', { timeZone: 'Australia/Melbourne', day: 'numeric', month: 'numeric',
    year: 'numeric', hour: 'numeric', minute: '2-digit', hourCycle: 'h23' }).formatToParts(d).map(x => [x.type, x.value]));
  return `${p.day}/${p.month}/${p.year} ${Number(p.hour)}:${p.minute}`;
}

// make the "Leads" tab with headings if it isn't there yet
async function ensureTab(sheets, sheetId) {
  const meta = await sheets.spreadsheets.get({ spreadsheetId: sheetId, fields: 'sheets.properties.title' });
  const exists = (meta.data.sheets || []).some(s => s.properties && s.properties.title === TAB);
  if (exists) return;
  await sheets.spreadsheets.batchUpdate({ spreadsheetId: sheetId, requestBody: { requests: [{ addSheet: { properties: { title: TAB } } }] } });
  await sheets.spreadsheets.values.update({
    spreadsheetId: sheetId, range: `${TAB}!A1:H1`, valueInputOption: 'RAW', requestBody: { values: [HEADINGS] },
  });
}

const clean = (v, n) => String(v == null ? '' : v).replace(/[\r\n\t]+/g, ' ').trim().slice(0, n);

exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') return { statusCode: 204, headers, body: '' };
  if (event.httpMethod !== 'POST') return reply(405, { error: 'Method not allowed' });

  let b;
  try { b = JSON.parse(event.body || '{}'); } catch { return reply(400, { error: 'Invalid JSON' }); }
  const lead = {
    name: clean(b.name, 120), company: clean(b.company, 160), email: clean(b.email, 200).toLowerCase(),
    phone: clean(b.phone, 40), pack: clean(b.package, 60), total: Math.max(0, Math.round(Number(b.total) || 0)), page: clean(b.page, 120),
  };
  if (!lead.name || !lead.company || !lead.phone) return reply(400, { error: 'Name, company and phone are needed.' });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(lead.email)) return reply(400, { error: 'Valid email required' });

  try {
    const sheets = sheetsClient(), sheetId = process.env.GOOGLE_SHEET_ID;
    await ensureTab(sheets, sheetId);
    // next empty row (counts every row with anything in A–H)
    const all = await sheets.spreadsheets.values.get({ spreadsheetId: sheetId, range: `${TAB}!A:H` });
    const row = Math.max(2, (all.data.values || []).length + 1);
    await sheets.spreadsheets.values.update({
      spreadsheetId: sheetId,
      range: `${TAB}!A${row}:H${row}`,
      valueInputOption: 'RAW', // stored exactly as written: no formulas, no date guessing
      requestBody: { values: [[melbourneTime(), lead.name, lead.company, lead.email, lead.phone, lead.pack, lead.total, lead.page]] },
    });
    return reply(200, { success: true });
  } catch (err) {
    console.error('Sheets error:', err);
    return reply(500, { error: 'Failed to save. Please try again.' });
  }
};
