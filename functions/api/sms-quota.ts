// functions/api/sms-quota.ts
// GET  /api/sms-quota  -> fetch global SMS balance, top-ups, and usage logs
// POST /api/sms-quota  -> add SMS credits (e.g. { amount: 100, note?: "Beem bundle" })

import {
  D1Database,
  PagesHandler,
  json,
  optionsResponse,
  genId,
  nowIso,
  requireAuth,
} from './_helpers';

type Env = { DB: D1Database };

const MAX_SINGLE_TOPUP = 1_000_000;
const MAX_HISTORY_ROWS = 40;

export const onRequestOptions: PagesHandler = async ({ request }) => optionsResponse(request);

async function ensureGlobalQuotaRow(db: D1Database): Promise<void> {
  await db
    .prepare(
      `INSERT OR IGNORE INTO sms_quota (id, total_added, total_used, failed_not_counted, updated_at)
       VALUES ('global', 0, 0, 0, ?)`
    )
    .bind(nowIso())
    .run();
}

export async function loadSmsQuotaSnapshot(db: D1Database) {
  await ensureGlobalQuotaRow(db);

  const row = await db
    .prepare(`SELECT id, total_added, total_used, failed_not_counted, updated_at FROM sms_quota WHERE id = 'global'`)
    .first<any>();

  const totalAdded = Math.max(0, Number(row?.total_added) || 0);
  const totalUsed = Math.max(0, Number(row?.total_used) || 0);
  const failedNotCounted = Math.max(0, Number(row?.failed_not_counted) || 0);
  const remaining = Math.max(0, totalAdded - totalUsed);
  const updatedAt = String(row?.updated_at || nowIso());

  const { results: topUpRows } = await db
    .prepare(
      `SELECT id, units, note, user_id, user_name, created_at
       FROM sms_quota_logs
       WHERE entry_type = 'TOPUP'
       ORDER BY created_at DESC
       LIMIT ?`
    )
    .bind(MAX_HISTORY_ROWS)
    .all<any>();

  const { results: usageRows } = await db
    .prepare(
      `SELECT id, source, units, recipients_sent, recipients_failed, parts_per_message, label, user_name, created_at
       FROM sms_quota_logs
       WHERE entry_type = 'USAGE'
       ORDER BY created_at DESC
       LIMIT ?`
    )
    .bind(MAX_HISTORY_ROWS)
    .all<any>();

  return {
    totalAdded,
    totalUsed,
    remaining,
    failedNotCounted,
    updatedAt,
    topUps: (topUpRows || []).map((r: any) => ({
      id: String(r.id),
      amount: Math.max(0, Number(r.units) || 0),
      addedAt: String(r.created_at),
      addedById: r.user_id ? String(r.user_id) : undefined,
      addedByName: r.user_name ? String(r.user_name) : undefined,
      note: r.note ? String(r.note) : undefined,
    })),
    recentUsage: (usageRows || []).map((r: any) => ({
      id: String(r.id),
      units: Math.max(0, Number(r.units) || 0),
      recipientsSent: Math.max(0, Number(r.recipients_sent) || 0),
      recipientsFailed: Math.max(0, Number(r.recipients_failed) || 0),
      partsPerMessage: Math.max(0, Number(r.parts_per_message) || 0),
      source: String(r.source || 'BULK_PROJECT'),
      label: String(r.label || 'SMS'),
      createdAt: String(r.created_at),
      byUserName: r.user_name ? String(r.user_name) : undefined,
    })),
  };
}

export const onRequestGet: PagesHandler<Env> = async ({ request, env }) => {
  try {
    const auth = await requireAuth(request, env);
    if (auth.response) return auth.response;

    if (!env.DB) {
      return json({ success: false, error: 'D1 database binding "DB" is not configured.' }, 500, request);
    }

    const quota = await loadSmsQuotaSnapshot(env.DB);
    return json({ success: true, quota }, 200, request);
  } catch (err: any) {
    console.error('GET /api/sms-quota error:', err);
    return json({ success: false, error: 'Failed to load SMS balance.' }, 500, request);
  }
};

export const onRequestPost: PagesHandler<Env> = async ({ request, env }) => {
  try {
    const auth = await requireAuth(request, env);
    if (auth.response) return auth.response;

    if (!env.DB) {
      return json({ success: false, error: 'D1 database binding "DB" is not configured.' }, 500, request);
    }

    const body: any = await request.json().catch(() => null);
    if (!body || typeof body !== 'object') {
      return json({ success: false, error: 'No data provided' }, 400, request);
    }

    const rawAmount = Number(body.amount);
    if (!Number.isFinite(rawAmount) || !Number.isInteger(rawAmount) || rawAmount <= 0 || rawAmount > MAX_SINGLE_TOPUP) {
      return json(
        {
          success: false,
          error: `Amount must be a whole number between 1 and ${MAX_SINGLE_TOPUP.toLocaleString()}.`,
        },
        400,
        request
      );
    }

    const note = typeof body.note === 'string' ? body.note.trim().slice(0, 120) : null;
    const userName = typeof body.userName === 'string' ? body.userName.trim().slice(0, 80) : null;
    const userId = auth.userId || null;
    const ts = nowIso();
    const logId = genId('topup');

    await ensureGlobalQuotaRow(env.DB);

    // Atomic top-up: if total_used ever exceeded total_added, rebase so adding N from 0 gives exact N remaining
    await env.DB
      .prepare(
        `UPDATE sms_quota
         SET total_added = MAX(total_added, total_used) + ?,
             updated_at = ?
         WHERE id = 'global'`
      )
      .bind(rawAmount, ts)
      .run();

    await env.DB
      .prepare(
        `INSERT INTO sms_quota_logs (
          id, entry_type, source, units, recipients_sent, recipients_failed,
          parts_per_message, label, note, user_id, user_name, created_at
        ) VALUES (?, 'TOPUP', 'TOPUP', ?, 0, 0, 0, 'SMS Credits Added', ?, ?, ?, ?)`
      )
      .bind(logId, rawAmount, note, userId, userName, ts)
      .run();

    const quota = await loadSmsQuotaSnapshot(env.DB);
    return json({ success: true, quota }, 200, request);
  } catch (err: any) {
    console.error('POST /api/sms-quota error:', err);
    return json({ success: false, error: 'Failed to add SMS credits.' }, 500, request);
  }
};
