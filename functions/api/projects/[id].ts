// functions/api/projects/[id].ts
// GET    /api/projects/:id    → single project with contacts
// PUT    /api/projects/:id    → update name/description/color
// DELETE /api/projects/:id    → delete project + contacts (cascade)

import type { PagesFunction } from '@cloudflare/workers-types';
import {
  json, optionsResponse, nowIso, projectRowToObj, contactRowToObj,
} from '../_helpers';

type Env = { DB: D1Database };

export const onRequestOptions: PagesFunction = async () => optionsResponse();

export const onRequestGet: PagesFunction<Env> = async ({ params, env }) => {
  try {
    const id = String(params.id || '');
    if (!id) return json({ success: false, error: 'Missing id' }, 400);

    const projectRow = await env.DB
      .prepare(`SELECT * FROM projects WHERE id = ?`)
      .bind(id)
      .first<any>();

    if (!projectRow) return json({ success: false, error: 'Project not found' }, 404);

    const { results: contacts } = await env.DB
      .prepare(`SELECT * FROM project_contacts WHERE project_id = ? ORDER BY created_at ASC`)
      .bind(id)
      .all<any>();

    return json({
      success: true,
      project: projectRowToObj(projectRow, (contacts || []).map(contactRowToObj)),
    });
  } catch (err: any) {
    console.error('GET /api/projects/:id error:', err);
    return json({ success: false, error: err?.message || 'Server error' }, 500);
  }
};

export const onRequestPut: PagesFunction<Env> = async ({ params, request, env }) => {
  try {
    const id = String(params.id || '');
    if (!id) return json({ success: false, error: 'Missing id' }, 400);

    const body: any = await request.json().catch(() => null);
    if (!body) return json({ success: false, error: 'No data provided' }, 400);

    const existing = await env.DB
      .prepare(`SELECT * FROM projects WHERE id = ?`)
      .bind(id)
      .first<any>();
    if (!existing) return json({ success: false, error: 'Project not found' }, 404);

    const name =
      body.name !== undefined ? String(body.name).trim() : existing.name;
    if (!name) return json({ success: false, error: 'Project name is required' }, 400);

    const VALID_COLORS = ['emerald', 'blue', 'amber', 'violet', 'rose', 'cyan'];
    const color = body.color && VALID_COLORS.includes(body.color) ? body.color : existing.color;

    const description =
      body.description !== undefined
        ? body.description ? String(body.description).trim() : null
        : existing.description;

    const ts = nowIso();

    await env.DB
      .prepare(
        `UPDATE projects SET name = ?, description = ?, color = ?, updated_at = ? WHERE id = ?`
      )
      .bind(name, description, color, ts, id)
      .run();

    // Return updated project (with contacts)
    const { results: contacts } = await env.DB
      .prepare(`SELECT * FROM project_contacts WHERE project_id = ? ORDER BY created_at ASC`)
      .bind(id)
      .all<any>();

    return json({
      success: true,
      project: projectRowToObj(
        { ...existing, name, description, color, updated_at: ts },
        (contacts || []).map(contactRowToObj)
      ),
    });
  } catch (err: any) {
    console.error('PUT /api/projects/:id error:', err);
    return json({ success: false, error: err?.message || 'Server error' }, 500);
  }
};

export const onRequestDelete: PagesFunction<Env> = async ({ params, env }) => {
  try {
    const id = String(params.id || '');
    if (!id) return json({ success: false, error: 'Missing id' }, 400);

    // Explicit delete (D1 foreign keys may not cascade if not enforced)
    await env.DB.prepare(`DELETE FROM project_contacts WHERE project_id = ?`).bind(id).run();
    const res = await env.DB.prepare(`DELETE FROM projects WHERE id = ?`).bind(id).run();

    const changes = res.meta?.changes ?? 0;
    if (changes === 0) return json({ success: false, error: 'Project not found' }, 404);

    return json({ success: true });
  } catch (err: any) {
    console.error('DELETE /api/projects/:id error:', err);
    return json({ success: false, error: err?.message || 'Server error' }, 500);
  }
};
