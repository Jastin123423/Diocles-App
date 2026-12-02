// functions/api/projects/[id].ts
// GET    /api/projects/:id    -> single project with contacts
// PUT    /api/projects/:id    -> update name/description/color
// DELETE /api/projects/:id    -> delete project + contacts (cascade)

import {
  D1Database,
  PagesHandler,
  json,
  optionsResponse,
  nowIso,
  projectRowToObj,
  requireAuth,
} from '../_helpers';

type Env = { DB: D1Database };

export const onRequestOptions: PagesHandler = async ({ request }) => optionsResponse(request);

export const onRequestGet: PagesHandler<Env> = async ({ params, request, env }) => {
  try {
    const auth = await requireAuth(request, env, { requireProjectsPermission: true });
    if (auth.response) return auth.response;

    const id = String(params.id || '');
    if (!id) return json({ success: false, error: 'Missing id' }, 400, request);

    const projectRow = await env.DB
      .prepare(`SELECT * FROM projects WHERE id = ?`)
      .bind(id)
      .first<any>();

    if (!projectRow) return json({ success: false, error: 'Project not found' }, 404, request);

    const { results: contacts } = await env.DB
      .prepare(`SELECT * FROM project_contacts WHERE project_id = ? ORDER BY created_at ASC`)
      .bind(id)
      .all<any>();

    return json(
      {
        success: true,
        project: projectRowToObj(projectRow, contacts || []),
      },
      200,
      request
    );
  } catch (err: any) {
    console.error('GET /api/projects/:id error:', err);
    return json({ success: false, error: 'Failed to load project.' }, 500, request);
  }
};

export const onRequestPut: PagesHandler<Env> = async ({ params, request, env }) => {
  try {
    const auth = await requireAuth(request, env, { requireProjectsPermission: true });
    if (auth.response) return auth.response;

    const id = String(params.id || '');
    if (!id) return json({ success: false, error: 'Missing id' }, 400, request);

    const body: any = await request.json().catch(() => null);
    if (!body) return json({ success: false, error: 'No data provided' }, 400, request);

    const existing = await env.DB
      .prepare(`SELECT * FROM projects WHERE id = ?`)
      .bind(id)
      .first<any>();
    if (!existing) return json({ success: false, error: 'Project not found' }, 404, request);

    const name =
      body.name !== undefined ? String(body.name).trim() : existing.name;
    if (!name) return json({ success: false, error: 'Project name is required' }, 400, request);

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

    const { results: contacts } = await env.DB
      .prepare(`SELECT * FROM project_contacts WHERE project_id = ? ORDER BY created_at ASC`)
      .bind(id)
      .all<any>();

    return json(
      {
        success: true,
        project: projectRowToObj(
          { ...existing, name, description, color, updated_at: ts },
          contacts || []
        ),
      },
      200,
      request
    );
  } catch (err: any) {
    console.error('PUT /api/projects/:id error:', err);
    return json({ success: false, error: 'Failed to update project.' }, 500, request);
  }
};

export const onRequestDelete: PagesHandler<Env> = async ({ params, request, env }) => {
  try {
    const auth = await requireAuth(request, env, { requireProjectsPermission: true });
    if (auth.response) return auth.response;

    const id = String(params.id || '');
    if (!id) return json({ success: false, error: 'Missing id' }, 400, request);

    await env.DB.prepare(`DELETE FROM project_contacts WHERE project_id = ?`).bind(id).run();
    const res = await env.DB.prepare(`DELETE FROM projects WHERE id = ?`).bind(id).run();

    const changes = res.meta?.changes ?? 0;
    if (changes === 0) return json({ success: false, error: 'Project not found' }, 404, request);

    return json({ success: true }, 200, request);
  } catch (err: any) {
    console.error('DELETE /api/projects/:id error:', err);
    return json({ success: false, error: 'Failed to delete project.' }, 500, request);
  }
};
