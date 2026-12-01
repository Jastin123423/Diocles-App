// functions/api/_helpers.ts
// Shared helpers for all project-related endpoints

export const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

export const json = (data: any, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });

export const optionsResponse = () => new Response(null, { status: 204, headers: cors });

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

// Convenience: convert D1 row → Project with contacts array
export const projectRowToObj = (row: any, contacts: any[]) => ({
  id: row.id,
  name: row.name,
  description: row.description || undefined,
  color: row.color,
  createdBy: row.created_by,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  contacts: contacts.map(c => ({
    id: c.id,
    name: c.name,
    phone: c.phone,
    notes: c.notes || undefined,
    createdAt: c.created_at,
  })),
});

export const contactRowToObj = (row: any) => ({
  id: row.id,
  name: row.name,
  phone: row.phone,
  notes: row.notes || undefined,
  createdAt: row.created_at,
});

// Read the caller (best-effort; we're not enforcing auth yet)
export const getCallerId = (request: Request): string | null => {
  const auth = request.headers.get('Authorization') || '';
  if (!auth) return null;
  // If you add token decoding later, put it here.
  return null;
};
