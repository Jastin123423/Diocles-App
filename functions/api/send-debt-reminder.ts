// functions/api/send-debt-reminder.ts
import type { PagesFunction } from '@cloudflare/workers-types';

type Env = {
  BEEM_API_KEY?: string;
  BEEM_SECRET_KEY?: string;
};

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

const json = (data: any, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });

export const onRequestOptions: PagesFunction = async () =>
  new Response(null, { status: 204, headers: cors });

const VALID_SENDERS = ['DIOCLES L', 'P HARDWARE', 'GOBA STNARY'];

const normalizePhone = (value: any) => {
  let v = String(value || '').trim().replace(/[^\d+]/g, '');
  if (!v) return '';
  if (v.startsWith('+')) v = v.slice(1);
  if (v.startsWith('00')) v = v.slice(2);
  if (v.startsWith('0')) v = '255' + v.slice(1);
  if (!v.startsWith('255')) v = '255' + v;
  return v;
};

const toBase64 = (value: string) => btoa(value);

async function sendSingleSMS(params: {
  apiKey: string;
  secretKey: string;
  message: string;
  phone: string;
  source_addr: string;
}) {
  const payload = {
    source_addr: params.source_addr,
    schedule_time: '',
    encoding: 0,
    message: params.message,
    recipients: [{ recipient_id: 1, dest_addr: params.phone }],
  };

  const auth = toBase64(`${params.apiKey}:${params.secretKey}`);

  try {
    const response = await fetch('https://apisms.beem.africa/v1/send', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Basic ${auth}`,
      },
      body: JSON.stringify(payload),
    });

    const rawText = await response.text();
    let parsed: any = null;
    try { parsed = JSON.parse(rawText); } catch { parsed = { raw: rawText }; }

    return {
      success: response.ok && !parsed?.error,
      status: response.status,
      data: parsed,
      error: !response.ok
        ? parsed?.message || parsed?.error_description || rawText
        : null,
    };
  } catch (err: any) {
    return { success: false, status: 0, data: null, error: err.message };
  }
}

export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  try {
    const body = await request.json().catch(() => null);

    const phone = normalizePhone(body?.phone);
    const message = String(body?.message || '').trim();
    const sender = String(body?.sender || '').trim();

    if (!phone) return json({ success: false, error: 'Namba ya simu batili' }, 400);
    if (!message) return json({ success: false, error: 'Ujumbe hauwezi kuwa mtupu' }, 400);
    if (!VALID_SENDERS.includes(sender)) {
      return json({ success: false, error: `Sender "${sender}" hauruhusiwi` }, 400);
    }

    const BEEM_API_KEY = env.BEEM_API_KEY || '4594d67f9df36874';
    const BEEM_SECRET_KEY =
      env.BEEM_SECRET_KEY ||
      'YzRmMjU0OTlhZmFlNTdkODI2ZDAyNWY1YmJkMWYyMWNmZDQ0MDllZGI5MTg2YzE1ZTg5YmE4YTI4NmI1ZTY2Mw==';

    const result = await sendSingleSMS({
      apiKey: BEEM_API_KEY,
      secretKey: BEEM_SECRET_KEY,
      message,
      phone,
      source_addr: sender,
    });

    return json({
      success: result.success,
      error: result.error,
      data: result.data,
      sender,
      phone,
    });
  } catch (error: any) {
    console.error('Error:', error);
    return json({ success: false, error: error?.message }, 500);
  }
};
