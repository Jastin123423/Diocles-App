import { getCallerId } from './_helpers';

export async function onRequestOptions() {
  return new Response(null, {
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Device-ID',
      'Access-Control-Max-Age': '86400',
    },
  });
}

export async function onRequestGet(context: any) {
  const { request, env } = context;
  const url = new URL(request.url);
  const shopId = url.searchParams.get('shopId');

  let query = 'SELECT * FROM products WHERE 1=1';
  const params: any[] = [];

  if (shopId && shopId !== 'ALL') {
    query += ' AND shop_id = ?';
    params.push(shopId);
  }

  query += ' ORDER BY created_at DESC';

  const { results } = await env.DB.prepare(query).bind(...params).all();
  return new Response(JSON.stringify(results), {
    headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' },
  });
}

export async function onRequestPost(context: any) {
  const { request, env } = context;
  const product = await request.json();
  const id = product.id || crypto.randomUUID();
  const now = new Date().toISOString();

  // Enforce seller permission & assigned-shop boundary if caller is a SELLER
  const callerId = getCallerId(request);
  if (callerId && env.DB) {
    const user = await env.DB.prepare(
      'SELECT id, role, status, permissions, assigned_shop_ids FROM users WHERE id = ?'
    )
      .bind(callerId)
      .first();

    if (user && user.role === 'SELLER') {
      if (user.status !== 'ACTIVE') {
        return new Response(JSON.stringify({ success: false, error: 'Account is inactive.' }), {
          status: 403,
          headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' },
        });
      }

      let perms: Record<string, any> = {};
      let assignedShopIds: string[] = [];
      try {
        perms = typeof user.permissions === 'string' ? JSON.parse(user.permissions || '{}') : user.permissions || {};
      } catch {
        perms = {};
      }
      try {
        assignedShopIds =
          typeof user.assigned_shop_ids === 'string'
            ? JSON.parse(user.assigned_shop_ids || '[]')
            : user.assigned_shop_ids || [];
      } catch {
        assignedShopIds = [];
      }

      if (!product.shopId || !assignedShopIds.includes(product.shopId)) {
        return new Response(
          JSON.stringify({
            success: false,
            error: 'Permission Denied: You can only manage products in your assigned shop(s).',
          }),
          {
            status: 403,
            headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' },
          }
        );
      }

      const existing = await env.DB.prepare('SELECT id, shop_id FROM products WHERE id = ?')
        .bind(id)
        .first();

      if (existing) {
        if (!perms.canEditProducts) {
          return new Response(
            JSON.stringify({
              success: false,
              error: 'Permission Denied: Edit products permission required.',
            }),
            {
              status: 403,
              headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' },
            }
          );
        }
        if (existing.shop_id && !assignedShopIds.includes(existing.shop_id)) {
          return new Response(
            JSON.stringify({
              success: false,
              error: 'Permission Denied: Cannot modify product in an unassigned shop.',
            }),
            {
              status: 403,
              headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' },
            }
          );
        }
      }
    }
  }

  const safeSku =
    (typeof product.sku === 'string' && product.sku.trim()) ||
    `SKU-${Date.now().toString(36).toUpperCase()}-${String(id).slice(0, 6)}`;
  const safeCategoryId = typeof product.categoryId === 'string' ? product.categoryId.trim() : '';

  await env.DB.prepare(`
    INSERT INTO products (
      id, shop_id, name, sku, barcode, category_id,
      selling_price, proposed_selling_price, purchase_price,
      current_stock, min_stock, unit, status, created_at, updated_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      shop_id = excluded.shop_id, name = excluded.name, sku = excluded.sku,
      barcode = excluded.barcode, category_id = excluded.category_id,
      selling_price = excluded.selling_price, purchase_price = excluded.purchase_price,
      current_stock = excluded.current_stock, min_stock = excluded.min_stock,
      unit = excluded.unit, status = excluded.status, updated_at = excluded.updated_at
  `).bind(
    id,
    String(product.shopId),
    String(product.name || '').trim(),
    safeSku,
    product.barcode ? String(product.barcode).trim() : null,
    safeCategoryId,
    Number(product.sellingPrice) || 0,
    product.proposedSellingPrice !== undefined && product.proposedSellingPrice !== null
      ? Number(product.proposedSellingPrice)
      : null,
    Number(product.purchasePrice) || 0,
    Number(product.currentStock) || 0,
    product.minStock !== undefined && product.minStock !== null ? Number(product.minStock) : 5,
    product.unit ? String(product.unit).trim() : 'pcs',
    product.status || 'ACTIVE',
    product.createdAt || now,
    now
  ).run();

  return new Response(JSON.stringify({ success: true, id }), {
    headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' },
  });
}
