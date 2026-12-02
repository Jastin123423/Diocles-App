// functions/api/projects/[id]/contacts.ts
// POST   /api/projects/:id/contacts         { name, phone, notes? } -> add contact
// PUT    /api/projects/:id/contacts         { contactId, name?, phone?, notes? } -> update
// DELETE /api/projects/:id/contacts         ?contactId=xxx -> delete

import {
  D1Database,
  PagesHandler,
  json,
  optionsResponse,
  genId,
  nowIso,
  normalizePhone,
  isValidPhone,
  requireAuth,
} from '../../_helpers';

type Env = { DB: D1Database };

export const onRequestOptions: PagesHandler = async ({ request }) => optionsResponse(request);

// POST - add contact
export const onRequestPost: PagesHandler<Env> = async ({ params, request, env }) => {
  try {
    const auth = await requireAuth(request, env, { requireProjectsPermission: true });
    if (auth.response) return auth.response;

    const projectId = String(params.id || '');
    if (!projectId) return json({ success: false, error: 'Missing project id' }, 400, request);

    const body: any = await request.json().catch(() => null);
    if (!body) return json({ success: false, error: 'No data provided' }, 400, request);

    const name = String(body.name || '').trim();
    const phoneRaw = String(body.phone || '').trim();
    const notes = body.notes ? String(body.notes).trim() : null;
    const createdBy = auth.userId;

    if (!name) return json({ success: false, error: 'Contact name is required' }, 400, request);
    if (!phoneRaw) return json({ success: false, error: 'Phone is required' }, 400, request);
    if (!isValidPhone(phoneRaw)) {
      return json({ success: false, error: 'Invalid phone. Use 0712345678 or 255712345678' }, 400, request);
    }

    const phone = normalizePhone(phoneRaw);

    const project = await env.DB
      .prepare(`SELECT id FROM projects WHERE id = ?`)
      .bind(projectId)
      .first<any>();
    if (!project) return json({ success: false, error: 'Project not found' }, 404, request);

    const dup = await env.DB
      .prepare(`SELECT id, name FROM project_contacts WHERE project_id = ? AND phone = ?`)
      .bind(projectId, phone)
      .first<any>();
    if (dup) {
      return json(
        {
          success: false,
          error: `Phone already exists for "${dup.name}" in this project`,
        },
        409,
        request
      );
    }

    const requestedId = typeof body.id === 'string' ? body.id.trim() : '';
    const id = /^[a-zA-Z0-9_-]{3,80}$/.test(requestedId) ? requestedId : genId('ct');
    const ts = nowIso();

    await env.DB
      .prepare(
        `INSERT INTO project_contacts (id, project_id, name, phone, notes, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(id, projectId, name, phone, notes, createdBy, ts)
      .run();

    await env.DB
      .prepare(`UPDATE projects SET updated_at = ? WHERE id = ?`)
      .bind(ts, projectId)
      .run();

    return json(
      {
        success: true,
        contact: { id, name, phone, notes: notes || undefined, createdAt: ts },
      },
      200,
      request
    );
  } catch (err: any) {
    console.error('POST /api/projects/:id/contacts error:', err);
    return json({ success: false, error: 'Failed to add contact.' }, 500, request);
  }
};

// PUT - update contact
export const onRequestPut: PagesHandler<Env> = async ({ params, request, env }) => {
  try {
    const auth = await requireAuth(request, env, { requireProjectsPermission: true });
    if (auth.response) return auth.response;

    const projectId = String(params.id || '');
    if (!projectId) return json({ success: false, error: 'Missing project id' }, 400, request);

    const body: any = await request.json().catch(() => null);
    if (!body) return json({ success: false, error: 'No data provided' }, 400, request);

    const contactId = String(body.contactId || '');
    if (!contactId) return json({ success: false, error: 'Missing contactId' }, 400, request);

    const existing = await env.DB
      .prepare(`SELECT * FROM project_contacts WHERE id = ? AND project_id = ?`)
      .bind(contactId, projectId)
      .first<any>();
    if (!existing) return json({ success: false, error: 'Contact not found' }, 404, request);

    const name = body.name !== undefined ? String(body.name).trim() : existing.name;
    if (!name) return json({ success: false, error: 'Contact name is required' }, 400, request);

    let phone = existing.phone;
    if (body.phone !== undefined) {
      const phoneRaw = String(body.phone).trim();
      if (!isValidPhone(phoneRaw)) {
        return json({ success: false, error: 'Invalid phone' }, 400, request);
      }
      phone = normalizePhone(phoneRaw);

      const dup = await env.DB
        .prepare(`SELECT id, name FROM project_contacts WHERE project_id = ? AND phone = ? AND id != ?`)
        .bind(projectId, phone, contactId)
        .first<any>();
      if (dup) {
        return json(
          {
            success: false,
            error: `Phone already exists for "${dup.name}" in this project`,
          },
          409,
          request
        );
      }
    }

    const notes =
      body.notes !== undefined ? (body.notes ? String(body.notes).trim() : null) : existing.notes;

    await env.DB
      .prepare(`UPDATE project_contacts SET name = ?, phone = ?, notes = ? WHERE id = ?`)
      .bind(name, phone, notes, contactId)
      .run();

    const ts = nowIso();
    await env.DB
      .prepare(`UPDATE projects SET updated_at = ? WHERE id = ?`)
      .bind(ts, projectId)
      .run();

    return json(
      {
        success: true,
        contact: {
          id: contactId,
          name,
          phone,
          notes: notes || undefined,
          createdAt: existing.created_at,
        },
      },
      200,
      request
    );
  } catch (err: any) {
    console.error('PUT /api/projects/:id/contacts error:', err);
    return json({ success: false, error: 'Failed to update contact.' }, 500, request);
  }
};

// DELETE - remove contact
export const onRequestDelete: PagesHandler<Env> = async ({ params, request, env }) => {
  try {
    const auth = await requireAuth(request, env, { requireProjectsPermission: true });
    if (auth.response) return auth.response;

    const projectId = String(params.id || '');
    if (!projectId) return json({ success: false, error: 'Missing project id' }, 400, request);

    const url = new URL(request.url);
    const contactId = url.searchParams.get('contactId');
    if (!contactId) return json({ success: false, error: 'Missing contactId' }, 400, request);

    const res = await env.DB
      .prepare(`DELETE FROM project_contacts WHERE id = ? AND project_id = ?`)
      .bind(contactId, projectId)
      .run();

    const changes = res.meta?.changes ?? 0;
    if (changes === 0) return json({ success: false, error: 'Contact not found' }, 404, request);

    const ts = nowIso();
    await env.DB
      .prepare(`UPDATE projects SET updated_at = ? WHERE id = ?`)
      .bind(ts, projectId)
      .run();

    return json({ success: true }, 200, request);
  } catch (err: any) {
    console.error('DELETE /api/projects/:id/contacts error:', err);
    return json({ success: false, error: 'Failed to delete contact.' }, 500, request);
  }
};
