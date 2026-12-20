// netlify/functions/waitlist.js
// "I'm interested" sign-ups for sold-out Things, saved to the Google Sheet.
//   POST { email, name, product }  adds a row (the same email for the same product is only added once)
//   GET  ?product=swearbook        returns { interested: N }, the number of different people waiting for it
// Sheet columns: A date · B email · C name · D extra (old swear word suggestions) · E product
// Rows from before column E existed count as the swear book.

const { google } = require('googleapis');

const headers = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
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

// everyone (by email) waiting for this product
async function waiting(sheets, sheetId, product) {
  const res = await sheets.spreadsheets.values.get({ spreadsheetId: sheetId, range: 'Sheet1!B2:E' });
  const emails = new Set();
  for (const row of res.data.values || []) {
    const email = String(row[0] || '').trim().toLowerCase();
    const prod = String(row[3] || 'swearbook').trim();
    if (email && prod === product) emails.add(email);
  }
  return emails;
}

const cleanProduct = p => String(p || 'swearbook').trim().slice(0, 60).replace(/[^A-Za-z0-9_\-]/g, '') || 'swearbook';

exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') return { statusCode: 204, headers, body: '' };
  const sheetId = process.env.GOOGLE_SHEET_ID;

  if (event.httpMethod === 'GET') {
    const product = cleanProduct(event.queryStringParameters && event.queryStringParameters.product);
    try {
      const set = await waiting(sheetsClient(), sheetId, product);
      return reply(200, { interested: set.size });
    } catch (err) {
      console.error('Sheets error:', err);
      return reply(200, { interested: null }); // the page just leaves the count out
    }
  }
  if (event.httpMethod !== 'POST') return reply(405, { error: 'Method not allowed' });

  let email, name, extra, product;
  try {
    const body = JSON.parse(event.body || '{}');
    email   = String(body.email || '').trim().toLowerCase().slice(0, 200);
    name    = String(body.name || '').trim().slice(0, 120);
    extra   = String(body.swear || body.extra || '').trim().slice(0, 200);
    product = cleanProduct(body.product);
  } catch {
    return reply(400, { error: 'Invalid JSON' });
  }
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return reply(400, { error: 'Valid email required' });
  // a cell starting with = + - @ could be read as a formula by the sheet: make it plain text
  const safe = v => (/^[=+\-@]/.test(v) ? "'" + v : v);

  try {
    const sheets = sheetsClient();
    const set = await waiting(sheets, sheetId, product);
    if (set.has(email)) return reply(200, { success: true, already: true, interested: set.size });

    await sheets.spreadsheets.values.append({
      spreadsheetId: sheetId,
      range: 'Sheet1!A:E',
      valueInputOption: 'USER_ENTERED',
      requestBody: { values: [[new Date().toISOString(), safe(email), safe(name), safe(extra), product]] },
    });
    return reply(200, { success: true, interested: set.size + 1 });
  } catch (err) {
    console.error('Sheets error:', err);
    return reply(500, { error: 'Failed to save. Please try again.' });
  }
};
