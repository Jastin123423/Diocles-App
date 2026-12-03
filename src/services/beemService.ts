// src/services/beemService.ts
// Client-side SMS service that proxies all SMS sends through the authenticated backend API
// (never embeds Beem credentials in the client bundle).
import {
  DebtRecord,
  DebtReminderLog,
  BeemSender,
  BEEM_SENDERS,
  ScheduledMessageResult,
  ScheduledMessageStatus,
} from '../types';
import { CloudflareApi } from './cloudflareApi';

// Phone normalizer (Tanzania 255XXXXXXXXX format)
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

function buildAuthHeaders(): Record<string, string> {
  const token = CloudflareApi.getToken();
  return {
    'Content-Type': 'application/json',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
}

// Single SMS send via backend proxy (/api/send-debt-reminder)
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

  try {
    const res = await fetch(`${CloudflareApi.getBaseUrl()}/api/send-debt-reminder`, {
      method: 'POST',
      headers: buildAuthHeaders(),
      body: JSON.stringify({
        phone,
        message: params.message,
        sender: params.sourceAddr,
      }),
    });

    const parsed: any = await res.json().catch(() => null);

    if (!res.ok || !parsed?.success) {
      return {
        success: false,
        error: parsed?.error || `API Error: ${res.status}`,
        data: parsed,
      };
    }

    return {
      success: true,
      data: parsed?.data ?? parsed,
    };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Mtandao umeshindikana' };
  }
}

// Bulk SMS broadcast via backend proxy (/api/send-bulk-sms)
export async function sendBulkSms(params: {
  projectId: string;
  sender: BeemSender;
  body: string;
  onlyContactIds?: string[];
  onlyPhones?: string[];
}): Promise<{
  success: boolean;
  status?: ScheduledMessageStatus;
  stats?: { total: number; sent: number; failed: number };
  results?: ScheduledMessageResult[];
  message?: string;
  error?: string;
}> {
  if (!isValidSender(params.sender)) {
    return { success: false, error: `Sender "${params.sender}" si sahihi` };
  }

  try {
    const payload: Record<string, unknown> = {
      projectId: params.projectId,
      sender: params.sender,
      body: params.body,
    };
    if (params.onlyContactIds && params.onlyContactIds.length > 0) {
      payload.onlyContactIds = params.onlyContactIds;
    }
    if (params.onlyPhones && params.onlyPhones.length > 0) {
      payload.onlyPhones = params.onlyPhones;
    }

    const res = await fetch(`${CloudflareApi.getBaseUrl()}/api/send-bulk-sms`, {
      method: 'POST',
      headers: buildAuthHeaders(),
      body: JSON.stringify(payload),
    });

    const parsed: any = await res.json().catch(() => null);
    if (!res.ok || !parsed?.success) {
      return {
        success: false,
        error: parsed?.error || `API Error: ${res.status}`,
      };
    }

    const mappedResults: ScheduledMessageResult[] = (parsed.results || []).map((r: any) => ({
      contactId: r.contactId,
      name: r.name,
      phone: r.phone,
      success: Boolean(r.success ?? r.ok),
      ok: Boolean(r.ok ?? r.success),
      error: r.error,
    }));

    return {
      success: true,
      status: parsed.status,
      stats: parsed.stats,
      results: mappedResults,
      message: parsed.message,
    };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Mtandao umeshindikana' };
  }
}

// Build Swahili reminder message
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

// Send reminder for ONE debt record (manual click)
export async function sendDebtReminder(
  debt: DebtRecord,
  opts: { currencySymbol?: string; senderOverride?: BeemSender; sentById?: string } = {}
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
    sentBy: opts.sentById || '',
  };

  return { success: res.success, log, error: res.error };
}
