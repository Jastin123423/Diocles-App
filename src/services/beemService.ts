// services/beemService.ts
import { DebtRecord, DebtReminderLog, BeemSender, BEEM_SENDERS } from '../types';

// ─── Config — mirror your working backend defaults ───────────
const BEEM_API_KEY = '4594d67f9df36874';
const BEEM_SECRET_KEY =
  'YzRmMjU0OTlhZmFlNTdkODI2ZDAyNWY1YmJkMWYyMWNmZDQ0MDllZGI5MTg2YzE1ZTg5YmE4YTI4NmI1ZTY2Mw==';
const BEEM_ENDPOINT = 'https://apisms.beem.africa/v1/send';

// ─── Phone normalizer (same logic as your backend) ───────────
export const normalizePhone = (value: any): string => {
  let v = String(value || '').trim();
  v = v.replace(/[^\d+]/g, '');
  if (!v) return '';
  if (v.startsWith('+')) v = v.slice(1);
  if (v.startsWith('00')) v = v.slice(2);
  if (v.startsWith('0')) v = '255' + v.slice(1);
  if (!v.startsWith('255')) v = '255' + v;
  return v;
};

const isValidSender = (s?: string): s is BeemSender =>
  !!s && (BEEM_SENDERS as readonly string[]).includes(s);

const toBase64 = (v: string) =>
  typeof btoa !== 'undefined' ? btoa(v) : Buffer.from(v).toString('base64');

// ─── Single SMS send ─────────────────────────────────────────
export async function sendBeemSMS(params: {
  phone: string;
  message: string;
  sourceAddr: BeemSender;
}): Promise<{ success: boolean; error?: string; data?: any }> {
  const phone = normalizePhone(params.phone);
  if (!phone) return { success: false, error: 'Namba ya simu si sahihi' };

  if (!isValidSender(params.sourceAddr)) {
    return { success: false, error: `Sender "${params.sourceAddr}" si sahihi` };
  }

  const payload = {
    source_addr: params.sourceAddr,
    schedule_time: '',
    encoding: 0,
    message: params.message,
    recipients: [{ recipient_id: 1, dest_addr: phone }],
  };

  const auth = toBase64(`${BEEM_API_KEY}:${BEEM_SECRET_KEY}`);

  try {
    const res = await fetch(BEEM_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Basic ${auth}`,
      },
      body: JSON.stringify(payload),
    });

    const rawText = await res.text();
    let parsed: any = null;
    try { parsed = JSON.parse(rawText); } catch { parsed = { raw: rawText }; }

    return {
      success: res.ok && !parsed?.error,
      error: !res.ok
        ? parsed?.message || parsed?.error_description || rawText
        : undefined,
      data: parsed,
    };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Mtandao umeshindikana' };
  }
}

// ─── Build Swahili reminder message ──────────────────────────
export function buildReminderMessage(debt: DebtRecord, currencySymbol = 'TSh'): string {
  const firstName = (debt.debtorName || '').trim().split(' ')[0] || 'Mteja';
  const item = debt.productDescription?.trim() || 'Bidhaa';
  const remaining =
    debt.remainingAmount !== undefined
      ? debt.remainingAmount
      : Math.max(0, debt.amount - (debt.paidAmount || 0));

  const amount = Math.round(remaining).toLocaleString();

  return (
    `Habari ${firstName}, Tungependa kukumbusha Juu ya Deni la ${item}, ` +
    `${currencySymbol} ${amount}.\n\nAsante`
  );
}

// ─── Send reminder for ONE debt record (manual click) ────────
export async function sendDebtReminder(
  debt: DebtRecord,
  opts: { currencySymbol?: string; senderOverride?: BeemSender } = {}
): Promise<{
  success: boolean;
  log?: DebtReminderLog;
  error?: string;
}> {
  const sender = (opts.senderOverride || debt.preferredSender) as BeemSender;

  if (!isValidSender(sender)) {
    return { success: false, error: 'Chagua sender kabla ya kutuma ujumbe' };
  }

  if (!debt.contact || !normalizePhone(debt.contact)) {
    return { success: false, error: 'Deni hili halina namba ya simu' };
  }

  const remaining =
    debt.remainingAmount !== undefined
      ? debt.remainingAmount
      : Math.max(0, debt.amount - (debt.paidAmount || 0));

  if (remaining <= 0) {
    return { success: false, error: 'Deni tayari limelipwa kikamilifu' };
  }

  const message = buildReminderMessage(debt, opts.currencySymbol);

  const res = await sendBeemSMS({
    phone: debt.contact,
    message,
    sourceAddr: sender,
  });

  const log: DebtReminderLog = {
    id: `rem_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    sentAt: new Date().toISOString(),
    sender,
    phone: normalizePhone(debt.contact),
    message,
    success: res.success,
    error: res.error,
    sentBy: '', // filled by caller
  };

  return { success: res.success, log, error: res.error };
}
