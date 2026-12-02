import { D1Database, PagesHandler, json, optionsResponse } from './_helpers';

type Env = { DB: D1Database };

async function hashPassword(plainText: string): Promise<string> {
  const encoder = new TextEncoder();
  const data = encoder.encode(plainText + '_omnibiz_salt_v1');
  const hashBuffer = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(hashBuffer))
    .map(b => b.toString(16).padStart(2, '0'))
    .join('');
}

export const onRequestOptions: PagesHandler = async ({ request }) => optionsResponse(request);

export const onRequestPost: PagesHandler<Env> = async ({ request, env }) => {
  try {
    const body: any = await request.json().catch(() => null);
    const username = String(body?.username || '').trim();
    const password = String(body?.password || '');

    if (!username || !password) {
      return json({ success: false, error: 'Username and password required' }, 400, request);
    }

    const user = await env.DB.prepare(
      'SELECT * FROM users WHERE LOWER(username) = LOWER(?) AND status = ?'
    )
      .bind(username, 'ACTIVE')
      .first<any>();

    if (!user) {
      return json({ success: false, error: 'Invalid credentials' }, 401, request);
    }

    if (user.password_hash) {
      const computedHash = await hashPassword(password);
      if (computedHash !== user.password_hash) {
        return json({ success: false, error: 'Invalid credentials' }, 401, request);
      }
    }

    let assignedShopIds: string[] = [];
    try {
      assignedShopIds =
        typeof user.assigned_shop_ids === 'string'
          ? JSON.parse(user.assigned_shop_ids || '[]')
          : user.assigned_shop_ids || [];
    } catch {
      assignedShopIds = [];
    }

    let permissions: Record<string, any> = {};
    try {
      permissions =
        typeof user.permissions === 'string'
          ? JSON.parse(user.permissions || '{}')
          : user.permissions || {};
    } catch {
      permissions = {};
    }

    return json(
      {
        success: true,
        user: {
          id: user.id,
          username: user.username,
          name: user.name,
          role: user.role,
          color: user.color,
          status: user.status,
          assignedShopIds,
          permissions,
          avatarUrl: user.avatar_url || null,
        },
        token: `token_${user.id}_${Date.now()}`,
      },
      200,
      request
    );
  } catch (error: any) {
    console.error('POST /api/login error:', error);
    return json({ success: false, error: 'Authentication failed.' }, 500, request);
  }
};
