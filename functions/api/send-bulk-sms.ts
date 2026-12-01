// functions/api/send-bulk-sms.ts
// POST /api/send-bulk-sms
// Body: { projectId, sender, body }
// - Loads project + contacts from D1
// - Replaces {name} per recipient
// - Sends via Beem, 1s delay between sends
// - Returns { success, stats, results }

import type { PagesFunction } from '@cloudflare/workers-types';
import {
  json, optionsResponse, normalizePhone, isValidPhone,
} from './_helpers';

type Env = {
  DB: D1Database;
  BEEM_API_KEY?: string;
  BEEM_SECRET_KEY?: string;
};

const VALID_SENDERS = ['DIOCLES L', 'P HARDWARE', 'GOBA STNARY'];
const BEEM_ENDPOINT = 'https://apisms.beem.africa/v1/send';

export const onRequestOptions: PagesFunction = async () => optionsResponse();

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
    return {
      ok: res.ok && !parsed?.error,
      error: !res.ok ? parsed?.message || parsed?.error_description || raw : undefined,
    };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'Network error' };
  }
}

export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  try {
    const body: any = await request.json().catch(() => null);
    if (!body) return json({ success: false, error: 'No data provided' }, 400);

    const projectId = String(body.projectId || '').trim();
    const sender = String(body.sender || '').trim();
    const template = String(body.body || '').trim();

    if (!projectId) return json({ success: false, error: 'Missing projectId' }, 400);
    if (!VALID_SENDERS.includes(sender)) {
      return json({ success: false, error: `Sender "${sender}" not allowed` }, 400);
    }
    if (!template) return json({ success: false, error: 'Message body is empty' }, 400);

    // Load project
    const project = await env.DB
      .prepare(`SELECT id, name FROM projects WHERE id = ?`)
      .bind(projectId)
      .first<any>();
    if (!project) return json({ success: false, error: 'Project not found' }, 404);

    // Load contacts
    const { results: contacts } = await env.DB
      .prepare(`SELECT id, name, phone FROM project_contacts WHERE project_id = ? ORDER BY created_at ASC`)
      .bind(projectId)
      .all<any>();

    if (!contacts || contacts.length === 0) {
      return json({ success: false, error: 'Project has no contacts' }, 400);
    }

    const apiKey = env.BEEM_API_KEY || '4594d67f9df36874';
    const secretKey =
      env.BEEM_SECRET_KEY ||
      'YzRmMjU0OTlhZmFlNTdkODI2ZDAyNWY1YmJkMWYyMWNmZDQ0MDllZGI5MTg2YzE1ZTg5YmE4YTI4NmI1ZTY2Mw==';

    const results: Array<{
      contactId: string;
      name: string;
      phone: string;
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
          ok: false,
          error: 'Invalid phone',
        });
        failedCount++;
        continue;
      }

      // Replace {name} placeholder (case-insensitive) with first name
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
        ok: r.ok,
        error: r.error,
      });

      if (r.ok) sentCount++;
      else failedCount++;

      // 1s delay between sends (skip after last)
      if (i < contacts.length - 1) await delay(1000);
    }

    const status =
      failedCount === 0 ? 'SENT' : sentCount === 0 ? 'FAILED' : 'PARTIAL';

    return json({
      success: true,
      stats: {
        total: contacts.length,
        sent: sentCount,
        failed: failedCount,
      },
      status,
      results,
      message: `Sent ${sentCount}/${contacts.length} via "${sender}" — ${failedCount} failed`,
    });
  } catch (err: any) {
    console.error('POST /api/send-bulk-sms error:', err);
    return json({ success: false, error: err?.message || 'Server error' }, 500);
  }
};
