// functions/api/_helpers.ts
// Shared helpers for project and SMS messaging endpoints

export interface D1PreparedStatement {
  bind(...values: any[]): D1PreparedStatement;
  first<T = any>(colName?: string): Promise<T | null>;
  all<T = any>(): Promise<{ results: T[] }>;
  run(): Promise<{ success?: boolean; meta?: { changes?: number } }>;
}

export interface D1Database {
  prepare(query: string): D1PreparedStatement;
}

export interface PagesContext<Env = Record<string, any>> {
  request: Request;
  env: Env;
  params: Record<string, string | string[]>;
}

export type PagesHandler<Env = Record<string, any>> = (
  context: PagesContext<Env>
) => Promise<Response> | Response;

const ALLOWED_ORIGIN_PATTERNS = [
  /^https:\/\/([a-z0-9-]+\.)?diocres\.jobsreport\.online$/i,
  /^https:\/\/[a-z0-9-]+\.pages\.dev$/i,
  /^https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.run\.app$/i,
  /^https:\/\/[a-z0-9-]+\.run\.app$/i,
  /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i,
  /^capacitor:\/\/localhost$/i,
];

export const buildCorsHeaders = (request?: Request): Record<string, string> => {
  const origin = request?.headers.get('Origin') || '';
  const allowedOrigin =
    origin && ALLOWED_ORIGIN_PATTERNS.some(re => re.test(origin))
      ? origin
      : 'https://diocres.jobsreport.online';

  return {
    'Access-Control-Allow-Origin': allowedOrigin,
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Device-ID',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
};

export const json = (data: any, status = 200, request?: Request) =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      ...buildCorsHeaders(request),
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
    },
  });

export const optionsResponse = (request?: Request) =>
  new Response(null, { status: 204, headers: buildCorsHeaders(request) });

export const normalizePhone = (value: any): string => {
  let v = String(value || '').trim().replace(/[^\d+]/g, '');
  if (!v) return '';
  if (v.startsWith('+')) v = v.slice(1);
  if (v.startsWith('00')) v = v.slice(2);
  if (v.startsWith('0')) v = '255' + v.slice(1);
  if (!v.startsWith('255')) v = '255' + v;
  return v;
};

export const isValidPhone = (v: string): boolean => {
  const n = normalizePhone(v);
  return n.length === 12 && n.startsWith('255');
};

export const genId = (prefix: string): string =>
  `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

export const nowIso = (): string => new Date().toISOString();

export const contactRowToObj = (row: any) => ({
  id: row.id,
  name: row.name,
  phone: row.phone,
  notes: row.notes || undefined,
  createdAt: row.created_at ?? row.createdAt,
});

// Convenience: convert D1 row -> Project with contacts array (accepts raw rows or mapped contacts)
export const projectRowToObj = (row: any, contacts: any[]) => ({
  id: row.id,
  name: row.name,
  description: row.description || undefined,
  color: row.color,
  createdBy: row.created_by ?? row.createdBy ?? undefined,
  createdAt: row.created_at ?? row.createdAt,
  updatedAt: row.updated_at ?? row.updatedAt,
  contacts: (contacts || []).map(contactRowToObj),
});

// Parse userId from issued Bearer token format `token_<userId>_<timestamp>`
export const getCallerId = (request: Request): string | null => {
  const auth = request.headers.get('Authorization') || '';
  if (!auth.startsWith('Bearer ')) return null;
  const token = auth.slice(7).trim();
  if (!token) return null;

  const match = token.match(/^token_(.+)_(\d+)$/);
  if (!match) return null;
  return match[1] || null;
};

export interface AuthResult {
  ok: boolean;
  userId: string;
  response?: Response;
}

// Verify authenticated active user before allowing sensitive mutations or paid SMS sends
export const requireAuth = async (
  request: Request,
  env: { DB?: D1Database },
  options: { requireProjectsPermission?: boolean } = {}
): Promise<AuthResult> => {
  const userId = getCallerId(request);
  if (!userId) {
    return {
      ok: false,
      userId: '',
      response: json({ success: false, error: 'Authentication required. Please sign in again.' }, 401, request),
    };
  }

  if (env.DB) {
    try {
      const user = await env.DB
        .prepare(`SELECT id, role, status, permissions FROM users WHERE id = ? AND status = ?`)
        .bind(userId, 'ACTIVE')
        .first<{ id: string; role?: string; status: string; permissions?: string | Record<string, any> }>();

      if (!user) {
        return {
          ok: false,
          userId: '',
          response: json({ success: false, error: 'Unauthorized or inactive account.' }, 401, request),
        };
      }

      if (options.requireProjectsPermission && user.role !== 'ADMIN') {
        let perms: Record<string, any> = {};
        if (typeof user.permissions === 'string') {
          try {
            perms = JSON.parse(user.permissions);
          } catch {
            perms = {};
          }
        } else if (user.permissions && typeof user.permissions === 'object') {
          perms = user.permissions;
        }

        if (!perms.canManageProjects) {
          return {
            ok: false,
            userId: '',
            response: json({ success: false, error: 'Permission denied: Projects & Broadcast access required.' }, 403, request),
          };
        }
      }
    } catch (err) {
      console.error('Auth lookup failed:', err);
      return {
        ok: false,
        userId: '',
        response: json({ success: false, error: 'Authentication verification failed.' }, 500, request),
      };
    }
  }

  return { ok: true, userId };
};
