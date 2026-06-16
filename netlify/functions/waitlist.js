// netlify/functions/waitlist.js
// Appends waitlist signups to a Google Sheet via the Sheets API v4
// Required env vars (set in Netlify UI → Site settings → Environment variables):
//   GOOGLE_SERVICE_ACCOUNT_EMAIL  — from your service account JSON
//   GOOGLE_PRIVATE_KEY            — from your service account JSON (include the full -----BEGIN...END----- block)
//   GOOGLE_SHEET_ID               — the long ID from your Sheet URL

const { google } = require('googleapis');

exports.handler = async (event) => {
  const headers = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
  };

  if (event.httpMethod === 'OPTIONS') {
    return { statusCode: 204, headers, body: '' };
  }

  if (event.httpMethod !== 'POST') {
    return { statusCode: 405, headers, body: JSON.stringify({ error: 'Method not allowed' }) };
  }

  let email, name;
  try {
    const body = JSON.parse(event.body || '{}');
    email = (body.email || '').trim().toLowerCase();
    name  = (body.name  || '').trim();
  } catch {
    return { statusCode: 400, headers, body: JSON.stringify({ error: 'Invalid JSON' }) };
  }

  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { statusCode: 400, headers, body: JSON.stringify({ error: 'Valid email required' }) };
  }

  try {
    const auth = new google.auth.JWT({
      email: process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL,
      key:   process.env.GOOGLE_PRIVATE_KEY.replace(/\\n/g, '\n'),
      scopes: ['https://www.googleapis.com/auth/spreadsheets'],
    });

    const sheets = google.sheets({ version: 'v4', auth });
    const sheetId = process.env.GOOGLE_SHEET_ID;

    // Append a new row: timestamp | email | name
    await sheets.spreadsheets.values.append({
      spreadsheetId: sheetId,
      range: 'Sheet1!A:C',
      valueInputOption: 'USER_ENTERED',
      requestBody: {
        values: [[new Date().toISOString(), email, name]],
      },
    });

    // Count total signups (rows minus header)
    const countRes = await sheets.spreadsheets.values.get({
      spreadsheetId: sheetId,
      range: 'Sheet1!A:A',
    });
    const total = Math.max(0, (countRes.data.values || []).length - 1);

    return {
      statusCode: 200,
      headers,
      body: JSON.stringify({ success: true, total }),
    };
  } catch (err) {
    console.error('Sheets error:', err);
    return {
      statusCode: 500,
      headers,
      body: JSON.stringify({ error: 'Failed to save. Please try again.' }),
    };
  }
};