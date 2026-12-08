// functions/api/send-bulk-sms.ts
// POST /api/send-bulk-sms
// Body: { projectId, sender, body, onlyContactIds?: string[], onlyPhones?: string[], byUserName?: string }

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
  DB: D1Database;
  BEEM_API_KEY?: string;
  BEEM_KEY?: string;
  BEEM_SECRET_KEY?: string;
  BEEM_SECRET?: string;
  BEEM_API_SECRET?: string;
};

const VALID_SENDERS = ['DIOCLES L', 'P HARDWARE', 'GOBA STNARY'];
const BEEM_ENDPOINT = 'https://apisms.beem.africa/v1/send';
const MAX_TARGET_FILTERS = 500;

export const onRequestOptions: PagesHandler = async ({ request }) => optionsResponse(request);

const toBase64 = (v: string) => btoa(v);

const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

const calculateSmsParts = (message: string): number => {
  const len = String(message || '').length;
  if (len === 0) return 0;
  if (len <= 160) return 1;
  return Math.ceil(len / 153);
};

async function sendOne(params: {
  apiKey: string;
  secretKey: string;
  sourceAddr: string;
  message: string;
  phone: string;
}): Promise<{ ok: boolean; error?: string }> {
  const payload = {
    source_addr: params.sourceAddr,
    schedule_time: '',
    encoding: 0,
    message: params.message,
    recipients: [{ recipient_id: 1, dest_addr: params.phone }],
  };
  const auth = toBase64(`${params.apiKey}:${params.secretKey}`);

  try {
    const res = await fetch(BEEM_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Basic ${auth}`,
      },
      body: JSON.stringify(payload),
    });

    const raw = await res.text();
    let parsed: any = null;
    try { parsed = JSON.parse(raw); } catch { parsed = { raw }; }

    const httpOk = res.ok;
    const beemExplicitFailure =
      parsed?.successful === false ||
      parsed?.success === false ||
      (typeof parsed?.code === 'number' && parsed.code >= 400);

    const isSuccess = httpOk && !beemExplicitFailure;

    return {
      ok: isSuccess,
      error: !isSuccess
        ? parsed?.message || parsed?.error_description || parsed?.raw || `HTTP ${res.status}`
        : undefined,
    };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'Network error' };
  }
}

export const onRequestPost: PagesHandler<Env> = async ({ request, env }) => {
  try {
    const auth = await requireAuth(request, env, { requireProjectsPermission: true });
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
    if (!body) return json({ success: false, error: 'No data provided' }, 400, request);

    const projectId = String(body.projectId || '').trim();
    const sender = String(body.sender || '').trim();
    const template = String(body.body || '').replace(/\r\n/g, '\n').replace(/\s+$/, '');
    const byUserName =
      typeof body.byUserName === 'string' && body.byUserName.trim()
        ? body.byUserName.trim().slice(0, 80)
        : null;

    if (!projectId) return json({ success: false, error: 'Missing projectId' }, 400, request);
    if (!VALID_SENDERS.includes(sender)) {
      return json({ success: false, error: `Sender "${sender}" not allowed` }, 400, request);
    }
    if (!template.trim()) return json({ success: false, error: 'Message body is empty' }, 400, request);
    if (template.length > 1000) {
      return json({ success: false, error: 'Message body exceeds maximum allowed length' }, 400, request);
    }

    const onlyContactIds = Array.isArray(body.onlyContactIds)
      ? body.onlyContactIds
          .slice(0, MAX_TARGET_FILTERS)
          .map((id: unknown) => String(id || '').trim())
          .filter(Boolean)
      : [];

    const onlyPhones = Array.isArray(body.onlyPhones)
      ? body.onlyPhones
          .slice(0, MAX_TARGET_FILTERS)
          .map((p: unknown) => normalizePhone(p))
          .filter(Boolean)
      : [];

    const hasTargetFilter = onlyContactIds.length > 0 || onlyPhones.length > 0;

    if (!env.DB) {
      return json(
        {
          success: false,
          error: 'D1 database binding "DB" is not configured.',
        },
        500,
        request
      );
    }

    const project = await env.DB
      .prepare(`SELECT id, name FROM projects WHERE id = ?`)
      .bind(projectId)
      .first<any>();
    if (!project) return json({ success: false, error: 'Project not found' }, 404, request);

    const { results: allContacts } = await env.DB
      .prepare(`SELECT id, name, phone FROM project_contacts WHERE project_id = ? ORDER BY created_at ASC`)
      .bind(projectId)
      .all<any>();

    if (!allContacts || allContacts.length === 0) {
      return json({ success: false, error: 'Project has no contacts' }, 400, request);
    }

    let contacts = allContacts;
    if (hasTargetFilter) {
      const idSet = new Set(onlyContactIds);
      const phoneSet = new Set(onlyPhones);
      contacts = allContacts.filter((c: any) => {
        const cid = String(c.id || '').trim();
        const normPhone = normalizePhone(c.phone);
        return (cid && idSet.has(cid)) || (normPhone && phoneSet.has(normPhone));
      });
      if (contacts.length === 0) {
        return json(
          { success: false, error: 'No matching target contacts found in this project' },
          400,
          request
        );
      }
    }

    // Pre-calculate exact multi-part SMS units required across all valid contacts
    let estimatedTotalUnits = 0;
    for (const c of contacts) {
      if (!isValidPhone(c.phone)) continue;
      const firstName = String(c.name || '').trim().split(' ')[0] || '';
      const personalized = template.replace(/\{name\}/gi, firstName);
      estimatedTotalUnits += calculateSmsParts(personalized);
    }

    // Server-side D1 SMS balance enforcement before sending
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
    if (estimatedTotalUnits > 0 && currentQuota.remaining < estimatedTotalUnits) {
      const shortfall = estimatedTotalUnits - currentQuota.remaining;
      return json(
        {
          success: false,
          quotaBlocked: true,
          quota: currentQuota,
          error: `Not enough SMS credits: this broadcast requires ${estimatedTotalUnits} SMS units, but only ${currentQuota.remaining} remain. Add at least ${shortfall} more messages.`,
        },
        402,
        request
      );
    }

    const results: Array<{
      contactId: string;
      name: string;
      phone: string;
      success: boolean;
      ok: boolean;
      smsParts: number;
      error?: string;
    }> = [];

    let sentCount = 0;
    let failedCount = 0;
    let deliveredSmsUnits = 0;
    let maxPartsDelivered = 0;

    for (let i = 0; i < contacts.length; i++) {
      const c = contacts[i];
      const phone = normalizePhone(c.phone);

      if (!isValidPhone(c.phone)) {
        results.push({
          contactId: c.id,
          name: c.name,
          phone: c.phone,
          success: false,
          ok: false,
          smsParts: 0,
          error: 'Invalid phone number',
        });
        failedCount++;
        continue;
      }

      const firstName = String(c.name || '').trim().split(' ')[0] || '';
      const personalized = template.replace(/\{name\}/gi, firstName);
      const parts = calculateSmsParts(personalized);

      // Guard mid-batch so balance never goes below 0
      if (deliveredSmsUnits + parts > currentQuota.remaining) {
        results.push({
          contactId: c.id,
          name: c.name,
          phone,
          success: false,
          ok: false,
          smsParts: 0,
          error: 'SMS balance reached 0',
        });
        failedCount++;
        continue;
      }

      const r = await sendOne({
        apiKey,
        secretKey,
        sourceAddr: sender,
        message: personalized,
        phone,
      });

      results.push({
        contactId: c.id,
        name: c.name,
        phone,
        success: r.ok,
        ok: r.ok,
        smsParts: r.ok ? parts : 0,
        error: r.error,
      });

      if (r.ok) {
        sentCount++;
        deliveredSmsUnits += parts;
        if (parts > maxPartsDelivered) maxPartsDelivered = parts;
      } else {
        failedCount++;
      }

      if (i < contacts.length - 1) await delay(300);
    }

    // Server-side D1 atomic deduction (ONLY delivered SMS parts; failed sends deduct 0)
    const ts = nowIso();
    await env.DB
      .prepare(
        `UPDATE sms_quota
         SET total_used = total_used + ?,
             failed_not_counted = failed_not_counted + ?,
             updated_at = ?
         WHERE id = 'global'`
      )
      .bind(deliveredSmsUnits, failedCount, ts)
      .run();

    if (deliveredSmsUnits > 0 || failedCount > 0) {
      await env.DB
        .prepare(
          `INSERT INTO sms_quota_logs (
            id, entry_type, source, units, recipients_sent, recipients_failed,
            parts_per_message, label, note, user_id, user_name, created_at
          ) VALUES (?, 'USAGE', 'BULK_PROJECT', ?, ?, ?, ?, ?, NULL, ?, ?, ?)`
        )
        .bind(
          genId('usage'),
          deliveredSmsUnits,
          sentCount,
          failedCount,
          maxPartsDelivered || calculateSmsParts(template),
          String(project.name || 'Project Broadcast').slice(0, 120),
          auth.userId || null,
          byUserName,
          ts
        )
        .run();
    }

    const updatedQuota = await loadSmsQuotaSnapshot(env.DB);

    const status =
      failedCount === 0 ? 'SENT' : sentCount === 0 ? 'FAILED' : 'PARTIAL';

    return json(
      {
        success: true,
        stats: {
          total: contacts.length,
          sent: sentCount,
          failed: failedCount,
          deliveredSmsUnits,
        },
        status,
        results,
        quota: updatedQuota,
        message: `Sent ${sentCount}/${contacts.length} via "${sender}" — ${failedCount} failed`,
      },
      200,
      request
    );
  } catch (err: any) {
    console.error('[send-bulk-sms] Error:', err);
    return json(
      {
        success: false,
        error: 'Failed to dispatch bulk SMS.',
      },
      500,
      request
    );
  }
};
