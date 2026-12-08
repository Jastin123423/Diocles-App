// functions/api/send-debt-reminder.ts
import {
  D1Database,
  PagesHandler,
  json,
  optionsResponse,
  normalizePhone,
  isValidPhone,
  requireAuth,
  genId,
  nowIso,
} from './_helpers';
import { loadSmsQuotaSnapshot } from './sms-quota';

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

const calculateSmsParts = (message: string): number => {
  const len = String(message || '').length;
  if (len === 0) return 0;
  if (len <= 160) return 1;
  return Math.ceil(len / 153);
};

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

    const beemExplicitFailure =
      parsed?.successful === false ||
      parsed?.success === false ||
      Boolean(parsed?.error) ||
      (typeof parsed?.code === 'number' && parsed.code >= 400);

    const isSuccess = response.ok && !beemExplicitFailure;

    return {
      success: isSuccess,
      status: response.status,
      data: parsed,
      error: !isSuccess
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
    const quotaSource = body?.source === 'DEBT_AUTO' ? 'DEBT_AUTO' : 'DEBT_MANUAL';
    const recipientLabel =
      typeof body?.recipientLabel === 'string' && body.recipientLabel.trim()
        ? body.recipientLabel.trim().slice(0, 120)
        : phone;
    const byUserName =
      typeof body?.byUserName === 'string' && body.byUserName.trim()
        ? body.byUserName.trim().slice(0, 80)
        : null;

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

    const smsParts = calculateSmsParts(message);

    // Server-side D1 SMS balance check before dispatching
    if (env.DB) {
      const currentQuota = await loadSmsQuotaSnapshot(env.DB);
      if (currentQuota.remaining <= 0) {
        return json(
          {
            success: false,
            quotaBlocked: true,
            quota: currentQuota,
            error:
              'Remaining SMS messages reached 0. All system messaging is paused until you click Add Messages.',
          },
          402,
          request
        );
      }
      if (currentQuota.remaining < smsParts) {
        return json(
          {
            success: false,
            quotaBlocked: true,
            quota: currentQuota,
            error: `Not enough SMS credits: this message requires ${smsParts} SMS parts, but only ${currentQuota.remaining} remain.`,
          },
          402,
          request
        );
      }
    }

    const result = await sendSingleSMS({
      apiKey,
      secretKey,
      message,
      phone,
      source_addr: sender,
    });

    // Server-side D1 atomic deduction (ONLY when delivered; failed sends deduct 0)
    let updatedQuota: any = undefined;
    if (env.DB) {
      const ts = nowIso();
      const logId = genId('usage');

      if (result.success) {
        await env.DB
          .prepare(
            `UPDATE sms_quota
             SET total_used = total_used + ?,
                 updated_at = ?
             WHERE id = 'global'`
          )
          .bind(smsParts, ts)
          .run();

        await env.DB
          .prepare(
            `INSERT INTO sms_quota_logs (
              id, entry_type, source, units, recipients_sent, recipients_failed,
              parts_per_message, label, note, user_id, user_name, created_at
            ) VALUES (?, 'USAGE', ?, ?, 1, 0, ?, ?, NULL, ?, ?, ?)`
          )
          .bind(logId, quotaSource, smsParts, smsParts, recipientLabel, auth.userId || null, byUserName, ts)
          .run();
      } else {
        await env.DB
          .prepare(
            `UPDATE sms_quota
             SET failed_not_counted = failed_not_counted + 1,
                 updated_at = ?
             WHERE id = 'global'`
          )
          .bind(ts)
          .run();

        await env.DB
          .prepare(
            `INSERT INTO sms_quota_logs (
              id, entry_type, source, units, recipients_sent, recipients_failed,
              parts_per_message, label, note, user_id, user_name, created_at
            ) VALUES (?, 'USAGE', ?, 0, 0, 1, ?, ?, NULL, ?, ?, ?)`
          )
          .bind(logId, quotaSource, smsParts, recipientLabel, auth.userId || null, byUserName, ts)
          .run();
      }

      updatedQuota = await loadSmsQuotaSnapshot(env.DB);
    }

    return json(
      {
        success: result.success,
        error: result.error,
        data: result.data,
        sender,
        phone,
        smsParts: result.success ? smsParts : 0,
        ...(updatedQuota ? { quota: updatedQuota } : {}),
      },
      200,
      request
    );
  } catch (error: any) {
    console.error('POST /api/send-debt-reminder error:', error);
    return json({ success: false, error: 'Imeshindikana kutuma ujumbe.' }, 500, request);
  }
};
