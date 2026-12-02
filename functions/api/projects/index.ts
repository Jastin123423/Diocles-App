// functions/api/projects/index.ts
// GET  /api/projects      -> list all projects (with contacts)
// POST /api/projects      -> create new project

import {
  D1Database,
  PagesHandler,
  json,
  optionsResponse,
  genId,
  nowIso,
  projectRowToObj,
  requireAuth,
} from '../_helpers';

type Env = { DB: D1Database };

export const onRequestOptions: PagesHandler = async ({ request }) => optionsResponse(request);

export const onRequestGet: PagesHandler<Env> = async ({ request, env }) => {
  try {
    const auth = await requireAuth(request, env, { requireProjectsPermission: true });
    if (auth.response) return auth.response;

    const { results: projectRows } = await env.DB
      .prepare(`SELECT * FROM projects ORDER BY updated_at DESC`)
      .all<any>();

    if (!projectRows || projectRows.length === 0) {
      return json({ success: true, projects: [] }, 200, request);
    }

    const { results: contactRows } = await env.DB
      .prepare(`SELECT * FROM project_contacts ORDER BY created_at ASC`)
      .all<any>();

    const contactsByProject = new Map<string, any[]>();
    for (const c of contactRows || []) {
      if (!contactsByProject.has(c.project_id)) contactsByProject.set(c.project_id, []);
      contactsByProject.get(c.project_id)!.push(c);
    }

    const projects = projectRows.map(p =>
      projectRowToObj(p, contactsByProject.get(p.id) || [])
    );

    return json({ success: true, projects }, 200, request);
  } catch (err: any) {
    console.error('GET /api/projects error:', err);
    return json({ success: false, error: 'Failed to load projects.' }, 500, request);
  }
};

export const onRequestPost: PagesHandler<Env> = async ({ request, env }) => {
  try {
    const auth = await requireAuth(request, env, { requireProjectsPermission: true });
    if (auth.response) return auth.response;

    const body: any = await request.json().catch(() => null);
    if (!body) return json({ success: false, error: 'No data provided' }, 400, request);

    const name = String(body.name || '').trim();
    if (!name) return json({ success: false, error: 'Project name is required' }, 400, request);

    const VALID_COLORS = ['emerald', 'blue', 'amber', 'violet', 'rose', 'cyan'];
    const color = VALID_COLORS.includes(body.color) ? body.color : 'emerald';
    const description = body.description ? String(body.description).trim() : null;
    const createdBy = auth.userId;

    const requestedId = typeof body.id === 'string' ? body.id.trim() : '';
    const id = /^[a-zA-Z0-9_-]{3,80}$/.test(requestedId) ? requestedId : genId('proj');
    const ts = nowIso();

    await env.DB
      .prepare(
        `INSERT INTO projects (id, name, description, color, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name,
           description = excluded.description,
           color = excluded.color,
           updated_at = excluded.updated_at`
      )
      .bind(id, name, description, color, createdBy, ts, ts)
      .run();

    const { results: existingContacts } = await env.DB
      .prepare(`SELECT * FROM project_contacts WHERE project_id = ? ORDER BY created_at ASC`)
      .bind(id)
      .all<any>();

    return json(
      {
        success: true,
        project: projectRowToObj(
          {
            id,
            name,
            description,
            color,
            created_by: createdBy,
            created_at: ts,
            updated_at: ts,
          },
          existingContacts || []
        ),
      },
      200,
      request
    );
  } catch (err: any) {
    console.error('POST /api/projects error:', err);
    return json({ success: false, error: 'Failed to create project.' }, 500, request);
  }
};
