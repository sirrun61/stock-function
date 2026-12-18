// netlify/functions/waitlist.js
// Adds a sign-up to the Google Sheet. Column E now records which product it was for,
// so one sheet works for every Thing. (Add the header "Product" in E1 of the sheet.)

const { google } = require('googleapis');

exports.handler = async (event) => {
  const headers = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
  };

  if (event.httpMethod === 'OPTIONS') return { statusCode: 204, headers, body: '' };
  if (event.httpMethod !== 'POST') return { statusCode: 405, headers, body: JSON.stringify({ error: 'Method not allowed' }) };

  let email, name, swear, product;
  try {
    const body = JSON.parse(event.body || '{}');
    email   = (body.email || '').trim().toLowerCase();
    name    = (body.name || '').trim();
    swear   = (body.swear || '').trim();
    product = (body.product || 'swearbook').trim().slice(0, 60);
  } catch {
    return { statusCode: 400, headers, body: JSON.stringify({ error: 'Invalid JSON' }) };
  }

  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { statusCode: 400, headers, body: JSON.stringify({ error: 'Valid email required' }) };
  }

  try {
    const privateKey = Buffer.from(process.env.GOOGLE_PRIVATE_KEY_B64, 'base64').toString('utf8');
    const auth = new google.auth.JWT({
      email: process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL,
      key: privateKey,
      scopes: ['https://www.googleapis.com/auth/spreadsheets'],
    });
    const sheets = google.sheets({ version: 'v4', auth });
    const sheetId = process.env.GOOGLE_SHEET_ID;

    await sheets.spreadsheets.values.append({
      spreadsheetId: sheetId,
      range: 'Sheet1!A:E',
      valueInputOption: 'USER_ENTERED',
      requestBody: { values: [[new Date().toISOString(), email, name, swear, product]] },
    });

    const countRes = await sheets.spreadsheets.values.get({ spreadsheetId: sheetId, range: 'Sheet1!A:A' });
    const total = Math.max(0, (countRes.data.values || []).length - 1);

    return { statusCode: 200, headers, body: JSON.stringify({ success: true, total }) };
  } catch (err) {
    console.error('Sheets error:', err);
    return { statusCode: 500, headers, body: JSON.stringify({ error: 'Failed to save. Please try again.' }) };
  }
};
