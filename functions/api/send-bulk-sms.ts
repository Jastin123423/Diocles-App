// functions/api/send-bulk-sms.ts
// POST /api/send-bulk-sms
// Body: { projectId, sender, body }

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
  DB: D1Database;
  BEEM_API_KEY?: string;
  BEEM_SECRET_KEY?: string;
};

const VALID_SENDERS = ['DIOCLES L', 'P HARDWARE', 'GOBA STNARY'];
const BEEM_ENDPOINT = 'https://apisms.beem.africa/v1/send';

export const onRequestOptions: PagesHandler = async ({ request }) => optionsResponse(request);

const toBase64 = (v: string) => btoa(v);

const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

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

    if (isSuccess) {
      console.log(`[send-bulk-sms] OK → ${params.phone} via "${params.sourceAddr}"`, {
        httpStatus: res.status,
        beemCode: parsed?.code,
        beemMessage: parsed?.message,
        requestId: parsed?.request_id,
      });
    } else {
      console.error(`[send-bulk-sms] FAIL → ${params.phone} via "${params.sourceAddr}"`, {
        httpStatus: res.status,
        beemResponse: parsed,
      });
    }

    return {
      ok: isSuccess,
      error: !isSuccess
        ? parsed?.message || parsed?.error_description || parsed?.raw || `HTTP ${res.status}`
        : undefined,
    };
  } catch (err: any) {
    console.error(`[send-bulk-sms] NETWORK ERROR → ${params.phone}:`, err?.message);
    return { ok: false, error: err?.message || 'Network error' };
  }
}

export const onRequestPost: PagesHandler<Env> = async ({ request, env }) => {
  let stage = 'start';
  try {
    // ── Stage 1: auth ──
    stage = 'requireAuth';
    const auth = await requireAuth(request, env, { requireProjectsPermission: true });
    if (auth.response) return auth.response;

    // ── Stage 2: env check ──
    stage = 'env-check';
    const apiKey = env.BEEM_API_KEY?.trim();
    const secretKey = env.BEEM_SECRET_KEY?.trim();
    if (!apiKey || !secretKey) {
      return json(
        {
          success: false,
          error: 'SMS gateway is not configured. Set BEEM_API_KEY and BEEM_SECRET_KEY in Cloudflare secrets.',
          stage,
        },
        500,
        request
      );
    }

    // ── Stage 3: parse body ──
    stage = 'parse-body';
    const body: any = await request.json().catch(() => null);
    if (!body) return json({ success: false, error: 'No data provided', stage }, 400, request);

    stage = 'validate';
    const projectId = String(body.projectId || '').trim();
    const sender = String(body.sender || '').trim();
    const template = String(body.body || '').trim();

    if (!projectId) return json({ success: false, error: 'Missing projectId', stage }, 400, request);
    if (!VALID_SENDERS.includes(sender)) {
      return json({ success: false, error: `Sender "${sender}" not allowed`, stage }, 400, request);
    }
    if (!template) return json({ success: false, error: 'Message body is empty', stage }, 400, request);
    if (template.length > 1000) {
      return json({ success: false, error: 'Message body exceeds maximum allowed length', stage }, 400, request);
    }

    // ── Stage 4: DB access check ──
    stage = 'db-binding-check';
    if (!env.DB) {
      return json(
        {
          success: false,
          error: 'D1 database binding "DB" is not configured for this function. Check Cloudflare Pages → Settings → Functions → D1 bindings.',
          stage,
        },
        500,
        request
      );
    }

    // ── Stage 5: load project ──
    stage = 'db-query-project';
    const project = await env.DB
      .prepare(`SELECT id, name FROM projects WHERE id = ?`)
      .bind(projectId)
      .first<any>();
    if (!project) return json({ success: false, error: 'Project not found', stage }, 404, request);

    // ── Stage 6: load contacts ──
    stage = 'db-query-contacts';
    const { results: contacts } = await env.DB
      .prepare(`SELECT id, name, phone FROM project_contacts WHERE project_id = ? ORDER BY created_at ASC`)
      .bind(projectId)
      .all<any>();

    if (!contacts || contacts.length === 0) {
      return json({ success: false, error: 'Project has no contacts', stage }, 400, request);
    }

    // ── Stage 7: send loop ──
    stage = 'beem-send-loop';
    const results: Array<{
      contactId: string;
      name: string;
      phone: string;
      success: boolean;
      ok: boolean;
      error?: string;
    }> = [];

    let sentCount = 0;
    let failedCount = 0;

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
          error: 'Invalid phone',
        });
        failedCount++;
        continue;
      }

      const firstName = String(c.name || '').trim().split(' ')[0] || '';
      const personalized = template.replace(/\{name\}/gi, firstName);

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
        error: r.error,
      });

      if (r.ok) sentCount++;
      else failedCount++;

      if (i < contacts.length - 1) await delay(1000);
    }

    const status =
      failedCount === 0 ? 'SENT' : sentCount === 0 ? 'FAILED' : 'PARTIAL';

    stage = 'done';
    return json(
      {
        success: true,
        stats: {
          total: contacts.length,
          sent: sentCount,
          failed: failedCount,
        },
        status,
        results,
        message: `Sent ${sentCount}/${contacts.length} via "${sender}" — ${failedCount} failed`,
      },
      200,
      request
    );
  } catch (err: any) {
    // ── Reveal the REAL error so we can fix it ──
    console.error(`[send-bulk-sms] CRASH at stage="${stage}":`, err);
    return json(
      {
        success: false,
        error: err?.message || 'Failed to dispatch bulk SMS.',
        stage,
        stack: String(err?.stack || '').slice(0, 800),
      },
      500,
      request
    );
  }
};
