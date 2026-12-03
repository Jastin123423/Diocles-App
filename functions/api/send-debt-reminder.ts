// functions/api/send-debt-reminder.ts
import {
  D1Database,
  PagesHandler,
  json,
  optionsResponse,
  normalizePhone,
  isValidPhone,
  requireAuth,
} from './_helpers';

type Env = {
  DB?: D1Database;
  BEEM_API_KEY?: string;
  BEEM_KEY?: string;
  BEEM_SECRET_KEY?: string;
  BEEM_SECRET?: string;
  BEEM_API_SECRET?: string;
};

export const onRequestOptions: PagesHandler = async ({ request }) => optionsResponse(request);

const VALID_SENDERS = ['DIOCLES L', 'P HARDWARE', 'GOBA STNARY'];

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
        ? parsed?.message || parsed?.error_description || 'SMS gateway rejected request'
        : null,
    };
  } catch (err: any) {
    return { success: false, status: 0, data: null, error: err?.message || 'Network error' };
  }
}

export const onRequestPost: PagesHandler<Env> = async ({ request, env }) => {
  try {
    const auth = await requireAuth(request, env);
    if (auth.response) return auth.response;

    const apiKey = (env.BEEM_API_KEY || env.BEEM_KEY || '').trim();
    const secretKey = (env.BEEM_SECRET_KEY || env.BEEM_SECRET || env.BEEM_API_SECRET || '').trim();
    if (!apiKey || !secretKey) {
      const missing = [
        !apiKey ? 'BEEM_API_KEY' : null,
        !secretKey ? 'BEEM_SECRET_KEY' : null,
      ]
        .filter(Boolean)
        .join(' and ');
      return json(
        {
          success: false,
          error: `SMS gateway is not configured on the server: missing ${missing}. Add them in Cloudflare Pages -> Settings -> Variables and Secrets, then redeploy.`,
        },
        503,
        request
      );
    }

    const body: any = await request.json().catch(() => null);

    const phone = normalizePhone(body?.phone);
    const message = String(body?.message || '').trim();
    const sender = String(body?.sender || '').trim();

    if (!phone || !isValidPhone(phone)) {
      return json({ success: false, error: 'Namba ya simu batili' }, 400, request);
    }
    if (!message) {
      return json({ success: false, error: 'Ujumbe hauwezi kuwa mtupu' }, 400, request);
    }
    if (message.length > 1000) {
      return json({ success: false, error: 'Ujumbe ni mrefu mno' }, 400, request);
    }
    if (!VALID_SENDERS.includes(sender)) {
      return json({ success: false, error: `Sender "${sender}" hauruhusiwi` }, 400, request);
    }

    const result = await sendSingleSMS({
      apiKey,
      secretKey,
      message,
      phone,
      source_addr: sender,
    });

    return json(
      {
        success: result.success,
        error: result.error,
        data: result.data,
        sender,
        phone,
      },
      200,
      request
    );
  } catch (error: any) {
    console.error('POST /api/send-debt-reminder error:', error);
    return json({ success: false, error: 'Imeshindikana kutuma ujumbe.' }, 500, request);
  }
};
