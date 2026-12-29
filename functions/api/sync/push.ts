// functions/api/sync/push.ts
import { getCallerId } from '../_helpers';

interface CallerContext {
  id: string;
  role: string;
  status: string;
  permissions: Record<string, any>;
  assignedShopIds: string[];
}

async function resolveCaller(request: Request, db: any): Promise<CallerContext | null> {
  const userId = getCallerId(request);
  if (!userId || !db) return null;
  try {
    const row = await db
      .prepare('SELECT id, role, status, permissions, assigned_shop_ids FROM users WHERE id = ?')
      .bind(userId)
      .first();
    if (!row) return null;
    let permissions: Record<string, any> = {};
    let assignedShopIds: string[] = [];
    try {
      permissions =
        typeof row.permissions === 'string' ? JSON.parse(row.permissions || '{}') : row.permissions || {};
    } catch {
      permissions = {};
    }
    try {
      assignedShopIds =
        typeof row.assigned_shop_ids === 'string'
          ? JSON.parse(row.assigned_shop_ids || '[]')
          : row.assigned_shop_ids || [];
    } catch {
      assignedShopIds = [];
    }
    return {
      id: row.id,
      role: row.role,
      status: row.status,
      permissions,
      assignedShopIds,
    };
  } catch {
    return null;
  }
}

export async function onRequestOptions() {
  return new Response(null, {
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'POST, OPTIONS, GET',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Device-ID',
      'Access-Control-Max-Age': '86400',
    },
  });
}

export async function onRequestGet() {
  return new Response(JSON.stringify({ 
    success: true,
    message: 'Sync push endpoint. Use POST method.',
  }), {
    headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' },
  });
}

export async function onRequestPost(context: any) {
  const { request, env } = context;
  
  try {
    const { deviceId, operations } = await request.json();
    
    console.log('[Push] Received operations:', operations?.length || 0);
    
    if (!operations || !Array.isArray(operations)) {
      return new Response(JSON.stringify({ error: 'Invalid sync payload' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' },
      });
    }

    const caller = await resolveCaller(request, env.DB);
    const results = [];
    const errors = [];

    for (const op of operations) {
      console.log('[Push] Processing:', op.operation, 'ID:', op.entityId);
      
      try {
        const result = await processOperation(env.DB, op, caller);
        results.push({ id: op.id, success: true, ...result });
        console.log('[Push] Success:', op.operation);
      } catch (error: any) {
        console.error('[Push] Error:', op.operation, error.message);
        errors.push({ id: op.id, operation: op.operation, error: error.message });
      }
    }

    return new Response(JSON.stringify({
      success: errors.length === 0,
      processedCount: results.length,
      failedCount: errors.length,
      results,
      errors,
    }), {
      headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' },
    });
  } catch (error: any) {
    console.error('[Push] Request error:', error);
    return new Response(JSON.stringify({ error: error.message }), {
      status: 500,
      headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' },
    });
  }
}

async function assertSellerShopPermission(
  db: any,
  caller: CallerContext | null,
  operation: string,
  payload: any
) {
  if (!caller || caller.role === 'ADMIN') return;
  if (caller.status !== 'ACTIVE') {
    throw new Error('Account is inactive.');
  }

  const assigned = caller.assignedShopIds || [];
  const perms = caller.permissions || {};

  if (operation === 'CREATE_PRODUCT') {
    if (!payload?.shopId || !assigned.includes(payload.shopId)) {
      throw new Error('Permission Denied: You can only create products in your assigned shop(s).');
    }
    return;
  }

  if (operation === 'UPDATE_PRODUCT' || operation === 'TOGGLE_PRODUCT_STATUS') {
    if (!perms.canEditProducts) {
      throw new Error('Permission Denied: Edit products permission required.');
    }
    if (!payload?.shopId || !assigned.includes(payload.shopId)) {
      throw new Error('Permission Denied: You can only edit products in your assigned shop(s).');
    }
    if (payload?.id) {
      const existing = await db
        .prepare('SELECT shop_id FROM products WHERE id = ?')
        .bind(payload.id)
        .first();
      if (existing?.shop_id && !assigned.includes(existing.shop_id)) {
        throw new Error('Permission Denied: Cannot modify product belonging to an unassigned shop.');
      }
    }
    return;
  }

  if (operation === 'DELETE_PRODUCT') {
    if (!perms.canDeleteProducts) {
      throw new Error('Permission Denied: Delete products permission required.');
    }
    if (payload?.id) {
      const existing = await db
        .prepare('SELECT shop_id FROM products WHERE id = ?')
        .bind(payload.id)
        .first();
      if (existing?.shop_id && !assigned.includes(existing.shop_id)) {
        throw new Error('Permission Denied: Cannot delete product belonging to an unassigned shop.');
      }
    }
    return;
  }

  if (operation === 'CREATE_CATEGORY' || operation === 'UPDATE_CATEGORY') {
    if (!perms.canEditProducts) {
      throw new Error('Permission Denied: Edit products permission required to manage categories.');
    }
    if (!payload?.shopId || !assigned.includes(payload.shopId)) {
      throw new Error('Permission Denied: You can only manage categories in your assigned shop(s).');
    }
    if (operation === 'UPDATE_CATEGORY' && payload?.id) {
      const existing = await db
        .prepare('SELECT shop_id FROM categories WHERE id = ?')
        .bind(payload.id)
        .first();
      if (existing?.shop_id && !assigned.includes(existing.shop_id)) {
        throw new Error('Permission Denied: Cannot edit category belonging to an unassigned shop.');
      }
    }
    return;
  }

  if (operation === 'STOCK_ADJUSTMENT') {
    if (!perms.canManageInventory) {
      throw new Error('Permission Denied: Manage inventory permission required.');
    }
    if (payload?.shopId && !assigned.includes(payload.shopId)) {
      throw new Error('Permission Denied: You can only adjust inventory in your assigned shop(s).');
    }
  }
}

async function recordProductAuditLog(
  db: any,
  operation: string,
  payload: any,
  caller: CallerContext | null
) {
  try {
    const log = payload?._auditLog;
    const id = log?.id || crypto.randomUUID();
    const userId = log?.userId || caller?.id || 'unknown';
    let userName = log?.userName || '';
    if (!userName && caller?.id) {
      const u = await db.prepare('SELECT name FROM users WHERE id = ?').bind(caller.id).first();
      userName = u?.name || 'User';
    }
    if (!userName) userName = 'User';

    const action = log?.action || (operation === 'DELETE_PRODUCT' ? 'DELETE_PRODUCT' : 'UPDATE_PRODUCT');
    const details =
      log?.details ||
      (action === 'DELETE_PRODUCT'
        ? `Deleted product '${payload?.name || payload?.id || ''}'`
        : `Updated product '${payload?.name || payload?.id || ''}'`);
    const entityId = log?.entityId || payload?.id || '';
    const timestamp = log?.timestamp || new Date().toISOString();

    await db
      .prepare(`
        INSERT OR IGNORE INTO audit_logs (id, user_id, user_name, action, details, entity_type, entity_id, timestamp)
        VALUES (?, ?, ?, ?, ?, 'PRODUCT', ?, ?)
      `)
      .bind(id, userId, userName, action, details, entityId, timestamp)
      .run();
  } catch (err: any) {
    console.warn('[Push] Failed to record product audit log:', err?.message || err);
  }
}

async function processOperation(db: any, op: any, caller: CallerContext | null = null) {
  const { operation, payload } = op;

  await assertSellerShopPermission(db, caller, operation, payload);

  switch (operation) {
    case 'CREATE_SHOP':
    case 'UPDATE_SHOP':
    case 'TOGGLE_SHOP_STATUS':
      await upsertShop(db, payload);
      break;
    case 'DELETE_SHOP':
      await deleteShop(db, payload);
      break;
    case 'CREATE_PRODUCT':
      await upsertProduct(db, payload);
      break;
    case 'UPDATE_PRODUCT':
    case 'TOGGLE_PRODUCT_STATUS':
      await upsertProduct(db, payload);
      await recordProductAuditLog(db, operation, payload, caller);
      break;
    case 'DELETE_PRODUCT':
      await deleteProduct(db, payload);
      await recordProductAuditLog(db, operation, payload, caller);
      break;
    case 'CREATE_CATEGORY':
    case 'UPDATE_CATEGORY':
      await upsertCategory(db, payload);
      break;
    case 'CREATE_SALE':
      await createSale(db, payload);
      break;
    case 'UPDATE_SALE':
      await updateSale(db, payload);
      break;
    case 'VOID_SALE':
      await voidSale(db, payload);
      break;
    case 'CREATE_PURCHASE':
      await createPurchase(db, payload);
      break;
    case 'UPDATE_PURCHASE':
      await updatePurchase(db, payload);
      break;
    case 'CREATE_EXPENSE':
      await createExpense(db, payload);
      break;
    case 'CREATE_SELLER':
    case 'UPDATE_SELLER':
      await upsertUser(db, payload);
      break;
    case 'DELETE_SELLER':
      await deleteSeller(db, payload);
      break;
    case 'STOCK_ADJUSTMENT':
      await recordStockAdjustment(db, payload);
      break;
    case 'UPDATE_SETTINGS':
      await updateSettings(db, payload);
      break;
    case 'CREATE_DEBT':
      await createDebt(db, payload);
      break;
    case 'UPDATE_DEBT':
      await updateDebt(db, payload);
      break;
    case 'DELETE_DEBT':
      await deleteDebt(db, payload);
      break;
    case 'CREATE_SALE_EDIT_REQUEST':
      await createSaleEditRequest(db, payload);
      break;
    case 'REVIEW_SALE_EDIT_REQUEST':
      await reviewSaleEditRequest(db, payload);
      break;
    default:
      throw new Error(`Unknown operation: ${operation}`);
  }

  return { entityType: op.entityType, entityId: op.entityId };
}

async function deleteShop(db: any, payload: any) {
  await db.prepare('DELETE FROM product_images WHERE product_id IN (SELECT id FROM products WHERE shop_id = ?)').bind(payload.id).run();
  await db.prepare('DELETE FROM inventory_movements WHERE shop_id = ?').bind(payload.id).run();
  await db.prepare('DELETE FROM purchase_items WHERE purchase_id IN (SELECT id FROM purchases WHERE shop_id = ?)').bind(payload.id).run();
  await db.prepare('DELETE FROM purchases WHERE shop_id = ?').bind(payload.id).run();
  await db.prepare('DELETE FROM sale_items WHERE sale_id IN (SELECT id FROM sales WHERE shop_id = ?)').bind(payload.id).run();
  await db.prepare('DELETE FROM sales WHERE shop_id = ?').bind(payload.id).run();
  await db.prepare('DELETE FROM products WHERE shop_id = ?').bind(payload.id).run();
  await db.prepare('DELETE FROM categories WHERE shop_id = ?').bind(payload.id).run();
  await db.prepare('DELETE FROM expenses WHERE shop_id = ?').bind(payload.id).run();
  await db.prepare('DELETE FROM shops WHERE id = ?').bind(payload.id).run();
}

async function deleteProduct(db: any, payload: any) {
  await db.prepare('DELETE FROM product_images WHERE product_id = ?').bind(payload.id).run();
  await db.prepare('DELETE FROM inventory_movements WHERE product_id = ?').bind(payload.id).run();
  await db.prepare('DELETE FROM purchase_items WHERE product_id = ?').bind(payload.id).run();
  await db.prepare('DELETE FROM sale_items WHERE product_id = ?').bind(payload.id).run();
  await db.prepare('DELETE FROM products WHERE id = ?').bind(payload.id).run();
}

async function deleteSeller(db: any, payload: any) {
  await db.prepare('DELETE FROM users WHERE id = ? AND role = ?').bind(payload.id, 'SELLER').run();
}

async function deleteDebt(db: any, payload: any) {
  await db.prepare('DELETE FROM debt_payments WHERE debt_id = ?').bind(payload.id).run();
  await db.prepare('DELETE FROM debts WHERE id = ?').bind(payload.id).run();
}

async function upsertShop(db: any, shop: any) {
  await db.prepare(`
    INSERT INTO shops (id, name, code, description, address, phone, status, color, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      name = excluded.name,
      code = excluded.code,
      description = excluded.description,
      address = excluded.address,
      phone = excluded.phone,
      status = excluded.status,
      color = excluded.color,
      updated_at = excluded.updated_at
  `).bind(
    shop.id, shop.name, shop.code || null, shop.description || null,
    shop.address || null, shop.phone || null, shop.status || 'ACTIVE',
    shop.color || null, shop.createdAt || new Date().toISOString(),
    shop.updatedAt || new Date().toISOString()
  ).run();
}

async function upsertProduct(db: any, product: any) {
  if (!product?.id || !product?.shopId || !product?.name) {
    throw new Error('Invalid product payload: id, shopId, and name are required.');
  }

  const now = new Date().toISOString();
  const baseSku =
    (typeof product.sku === 'string' && product.sku.trim()) ||
    `SKU-${Date.now().toString(36).toUpperCase()}-${String(product.id).slice(0, 6)}`;
  const initialCategoryId =
    typeof product.categoryId === 'string' ? product.categoryId.trim() : '';

  const runUpsert = async (skuVal: string, categoryVal: string | null) => {
    await db.prepare(`
      INSERT INTO products (
        id, shop_id, name, sku, barcode, category_id,
        selling_price, proposed_selling_price, purchase_price,
        current_stock, min_stock, unit, status, image_url, created_at, updated_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        shop_id = excluded.shop_id,
        name = excluded.name,
        sku = excluded.sku,
        barcode = excluded.barcode,
        category_id = excluded.category_id,
        selling_price = excluded.selling_price,
        proposed_selling_price = excluded.proposed_selling_price,
        purchase_price = excluded.purchase_price,
        current_stock = excluded.current_stock,
        min_stock = excluded.min_stock,
        unit = excluded.unit,
        status = excluded.status,
        image_url = excluded.image_url,
        updated_at = excluded.updated_at
    `).bind(
      String(product.id),
      String(product.shopId),
      String(product.name).trim(),
      skuVal,
      product.barcode ? String(product.barcode).trim() : null,
      categoryVal,
      Number(product.sellingPrice) || 0,
      product.proposedSellingPrice !== undefined && product.proposedSellingPrice !== null
        ? Number(product.proposedSellingPrice)
        : null,
      Number(product.purchasePrice) || 0,
      Number(product.currentStock) || 0,
      product.minStock !== undefined && product.minStock !== null ? Number(product.minStock) : 5,
      product.unit ? String(product.unit).trim() : 'pcs',
      product.status || 'ACTIVE',
      product.imageUrl || product.image_url || null,
      product.createdAt || now,
      product.updatedAt || now
    ).run();
  };

  let currentSku = baseSku;
  let currentCategory: string | null = initialCategoryId;

  try {
    await runUpsert(currentSku, currentCategory);
  } catch (err: any) {
    const msg = String(err?.message || err || '');
    if (msg.toUpperCase().includes('UNIQUE')) {
      // Disambiguate SKU if another product already holds it in D1
      currentSku = `${baseSku}-${String(product.id).slice(0, 6)}`;
      await runUpsert(currentSku, currentCategory);
    } else if (msg.toUpperCase().includes('FOREIGN KEY')) {
      // Resolve an existing category in the target shop (or null if none exists)
      const fallbackCat = await db
        .prepare('SELECT id FROM categories WHERE shop_id = ? LIMIT 1')
        .bind(String(product.shopId))
        .first();
      currentCategory = fallbackCat?.id || null;
      await runUpsert(currentSku, currentCategory);
    } else {
      throw err;
    }
  }

  if (product.images && Array.isArray(product.images) && product.images.length > 0) {
    for (let i = 0; i < product.images.length; i++) {
      const img = product.images[i];
      await db.prepare(`
        INSERT INTO product_images (
          image_id, product_id, image_order, version, r2_key,
          filename, mime_type, file_size, width, height, hash,
          sync_status, created_at, updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(image_id) DO UPDATE SET
          image_order = excluded.image_order,
          version = excluded.version,
          r2_key = excluded.r2_key,
          filename = excluded.filename,
          mime_type = excluded.mime_type,
          file_size = excluded.file_size,
          sync_status = excluded.sync_status,
          updated_at = excluded.updated_at
      `).bind(
        img.imageId || crypto.randomUUID(),
        product.id,
        img.imageOrder !== undefined ? img.imageOrder : i,
        img.version || 1,
        img.dataUrl || img.thumbnailUrl || img.r2_key || null,
        img.filename || null,
        img.mimeType || 'image/jpeg',
        img.fileSize || 0,
        img.width || null,
        img.height || null,
        img.hash || null,
        img.syncStatus || 'SYNCED',
        img.createdAt || new Date().toISOString(),
        img.updatedAt || new Date().toISOString()
      ).run();
    }
  }
}

async function upsertCategory(db: any, category: any) {
  await db.prepare(`
    INSERT INTO categories (id, shop_id, name, icon, color, status, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      shop_id = excluded.shop_id,
      name = excluded.name,
      icon = excluded.icon,
      color = excluded.color,
      status = excluded.status,
      updated_at = excluded.updated_at
  `).bind(
    category.id, category.shopId, category.name, category.icon || null,
    category.color || null, category.status || 'ACTIVE',
    category.createdAt || new Date().toISOString(), category.updatedAt || new Date().toISOString()
  ).run();
}

async function createSale(db: any, sale: any) {
  const now = new Date().toISOString();
  await db.prepare(`
    INSERT INTO sales (
      id, receipt_number, shop_id, shop_name, seller_id, seller_name,
      subtotal, discount, tax, total, cost_of_goods, gross_profit,
      payment_method, amount_received, change, status, notes, created_at, updated_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO NOTHING
  `).bind(
    sale.id, sale.receiptNumber, sale.shopId, sale.shopName || null,
    sale.sellerId, sale.sellerName, sale.subtotal || 0, sale.discount || 0,
    sale.tax || 0, sale.total || 0, sale.costOfGoods || 0, sale.grossProfit || 0,
    sale.paymentMethod, sale.amountReceived || 0, sale.change || 0,
    sale.status || 'COMPLETED', sale.notes || null,
    sale.createdAt || now, now
  ).run();

  for (const item of (sale.items || [])) {
    await db.prepare(`
      INSERT INTO sale_items (
        id, sale_id, shop_id, product_id, product_name, sku,
        unit_price, purchase_price, quantity, discount, total,
        reference_price, reference_type
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO NOTHING
    `).bind(
      item.id || crypto.randomUUID(), sale.id, item.shopId || sale.shopId,
      item.productId, item.productName, item.sku, item.unitPrice || 0,
      item.purchasePrice || 0, item.quantity || 0, item.discount || 0, item.total || 0,
      item.referencePrice ?? null, item.referenceType ?? null
    ).run();

    await db.prepare(`
      UPDATE products SET current_stock = current_stock - ?, updated_at = ? WHERE id = ?
    `).bind(item.quantity || 0, new Date().toISOString(), item.productId).run();
  }
}

async function updateSale(db: any, sale: any) {
  console.log('[updateSale] Updating sale:', sale.id);

  const oldSaleItems = await db.prepare(
    'SELECT product_id, quantity FROM sale_items WHERE sale_id = ?'
  ).bind(sale.id).all();

  if (oldSaleItems.results) {
    for (const oldItem of oldSaleItems.results) {
      await db.prepare(`
        UPDATE products SET current_stock = current_stock + ?, updated_at = ? WHERE id = ?
      `).bind(oldItem.quantity || 0, new Date().toISOString(), oldItem.product_id).run();
    }
  }

  await db.prepare('DELETE FROM sale_items WHERE sale_id = ?').bind(sale.id).run();

  await db.prepare(`
    UPDATE sales SET
      subtotal = ?, discount = ?, total = ?, cost_of_goods = ?, gross_profit = ?,
      payment_method = ?, amount_received = ?, change = ?, notes = ?, updated_at = ?
    WHERE id = ?
  `).bind(
    sale.subtotal || 0, sale.discount || 0, sale.total || 0,
    sale.costOfGoods || 0, sale.grossProfit || 0,
    sale.paymentMethod || 'CASH',
    sale.amountReceived || 0, sale.change || 0, sale.notes || null,
    new Date().toISOString(), sale.id
  ).run();

  for (const item of (sale.items || [])) {
    await db.prepare(`
      INSERT INTO sale_items (
        id, sale_id, shop_id, product_id, product_name, sku,
        unit_price, purchase_price, quantity, discount, total,
        reference_price, reference_type
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO NOTHING
    `).bind(
      item.id || crypto.randomUUID(), sale.id, item.shopId || sale.shopId,
      item.productId, item.productName, item.sku, item.unitPrice || 0,
      item.purchasePrice || 0, item.quantity || 0, item.discount || 0, item.total || 0,
      item.referencePrice ?? null, item.referenceType ?? null
    ).run();

    await db.prepare(`
      UPDATE products SET current_stock = current_stock - ?, updated_at = ? WHERE id = ?
    `).bind(item.quantity || 0, new Date().toISOString(), item.productId).run();
  }
}

async function voidSale(db: any, payload: any) {
  const saleId = payload.saleId || payload.id;

  const saleItems = await db.prepare(
    'SELECT product_id, quantity FROM sale_items WHERE sale_id = ?'
  ).bind(saleId).all();

  if (saleItems.results) {
    for (const item of saleItems.results) {
      await db.prepare(`
        UPDATE products SET current_stock = current_stock + ?, updated_at = ? WHERE id = ?
      `).bind(item.quantity || 0, new Date().toISOString(), item.product_id).run();
    }
  }

  await db.prepare(`
    UPDATE sales SET
      status = 'VOIDED', void_reason = ?, voided_at = ?, voided_by = ?, updated_at = ?
    WHERE id = ?
  `).bind(
    payload.voidReason || '',
    payload.voidedAt || new Date().toISOString(),
    payload.voidedBy || '',
    new Date().toISOString(),
    saleId
  ).run();
}

async function createPurchase(db: any, purchase: any) {
  await db.prepare(`
    INSERT INTO purchases (
      id, purchase_number, shop_id, shop_name, supplier_name, date,
      total_amount, payment_status, notes, invoice_number,
      created_by_user_id, created_by_name, created_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO NOTHING
  `).bind(
    purchase.id, purchase.purchaseNumber, purchase.shopId, purchase.shopName || null,
    purchase.supplierName, purchase.date || new Date().toISOString().slice(0, 10),
    purchase.totalAmount || 0, purchase.paymentStatus || 'PAID', purchase.notes || null,
    purchase.invoiceNumber || null, purchase.createdByUserId, purchase.createdByName,
    purchase.createdAt || new Date().toISOString()
  ).run();

  for (const item of (purchase.items || [])) {
    await db.prepare(`
      INSERT INTO purchase_items (id, purchase_id, product_id, product_name, quantity, unit_cost, total)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO NOTHING
    `).bind(
      item.id || crypto.randomUUID(), purchase.id, item.productId, item.productName,
      item.quantity || 0, item.unitCost || 0, item.total || 0
    ).run();

    const product = await db.prepare(
      'SELECT current_stock FROM products WHERE id = ?'
    ).bind(item.productId).first();

    if (product) {
      const currentStock = Number(product.current_stock) || 0;
      const newPurchaseQty = Number(item.quantity) || 0;
      const newUnitCost = Number(item.unitCost) || 0;
      const newTotalStock = currentStock + newPurchaseQty;

      await db.prepare(`
        UPDATE products SET current_stock = ?, purchase_price = ?, updated_at = ? WHERE id = ?
      `).bind(newTotalStock, Number(newUnitCost.toFixed(2)), new Date().toISOString(), item.productId).run();

      await db.prepare(`
        INSERT INTO inventory_movements (
          id, shop_id, shop_name, product_id, product_name,
          previous_qty, change_qty, new_qty, type, reason, cost_value,
          reference_id, user_id, user_name, created_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO NOTHING
      `).bind(
        crypto.randomUUID(), purchase.shopId, purchase.shopName || null,
        item.productId, item.productName, currentStock, newPurchaseQty, newTotalStock,
        'PURCHASE', `Purchase from ${purchase.supplierName}`, newUnitCost,
        purchase.id, purchase.createdByUserId, purchase.createdByName,
        purchase.createdAt || new Date().toISOString()
      ).run();
    }
  }
}

async function updatePurchase(db: any, purchase: any) {
  const oldPurchase = await db.prepare(
    'SELECT * FROM purchase_items WHERE purchase_id = ?'
  ).bind(purchase.id).all();

  if (oldPurchase.results) {
    for (const oldItem of oldPurchase.results) {
      await db.prepare(`
        UPDATE products SET current_stock = current_stock - ?, updated_at = ? WHERE id = ?
      `).bind(oldItem.quantity || 0, new Date().toISOString(), oldItem.product_id).run();
    }
  }

  await db.prepare('DELETE FROM purchase_items WHERE purchase_id = ?').bind(purchase.id).run();

  await db.prepare(`
    UPDATE purchases SET supplier_name = ?, invoice_number = ?, payment_status = ?, notes = ?, total_amount = ? WHERE id = ?
  `).bind(
    purchase.supplierName, purchase.invoiceNumber || null,
    purchase.paymentStatus || 'PAID', purchase.notes || null,
    purchase.totalAmount || 0, purchase.id
  ).run();

  for (const item of (purchase.items || [])) {
    await db.prepare(`
      INSERT INTO purchase_items (id, purchase_id, product_id, product_name, quantity, unit_cost, total)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO NOTHING
    `).bind(
      item.id || crypto.randomUUID(), purchase.id, item.productId, item.productName,
      item.quantity || 0, item.unitCost || 0, item.total || 0
    ).run();

    const product = await db.prepare(
      'SELECT current_stock FROM products WHERE id = ?'
    ).bind(item.productId).first();

    if (product) {
      const currentStock = Number(product.current_stock) || 0;
      const newPurchaseQty = Number(item.quantity) || 0;
      const newUnitCost = Number(item.unitCost) || 0;
      const newTotalStock = currentStock + newPurchaseQty;

      await db.prepare(`
        UPDATE products SET current_stock = ?, purchase_price = ?, updated_at = ? WHERE id = ?
      `).bind(newTotalStock, Number(newUnitCost.toFixed(2)), new Date().toISOString(), item.productId).run();
    }
  }
}

async function createSaleEditRequest(db: any, request: any) {
  await db.prepare(`
    INSERT INTO sale_edit_requests (
      id, sale_id, requested_by_user_id, requested_by_name,
      original_values, new_values, reason, status,
      reviewed_by_user_id, reviewed_by_name, review_note,
      created_at, reviewed_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO NOTHING
  `).bind(
    request.id, request.saleId, request.requestedByUserId, request.requestedByName,
    JSON.stringify(request.originalValues), JSON.stringify(request.newValues),
    request.reason, request.status || 'PENDING',
    request.reviewedByUserId || null, request.reviewedByName || null,
    request.reviewNote || null,
    request.createdAt || new Date().toISOString(),
    request.reviewedAt || null
  ).run();
}

async function reviewSaleEditRequest(db: any, request: any) {
  console.log('[reviewSaleEditRequest] Reviewing:', request.id, 'status:', request.status);

  if (!request.id) {
    console.error('[reviewSaleEditRequest] ERROR: No ID');
    return;
  }

  // STEP 1: update request row
  await db.prepare(`
    UPDATE sale_edit_requests SET
      status = ?, reviewed_by_user_id = ?, reviewed_by_name = ?,
      review_note = ?, reviewed_at = ?
    WHERE id = ?
  `).bind(
    request.status || 'PENDING',
    request.reviewedByUserId || null,
    request.reviewedByName || null,
    request.reviewNote || null,
    request.reviewedAt || new Date().toISOString(),
    request.id
  ).run();

  // STEP 2: if approved, apply the new values to sale + items
  if (request.status === 'APPROVED') {
    const editRequest = await db.prepare(
      'SELECT * FROM sale_edit_requests WHERE id = ?'
    ).bind(request.id).first();

    if (editRequest) {
      const newValues =
        typeof editRequest.new_values === 'string'
          ? JSON.parse(editRequest.new_values)
          : editRequest.new_values;

      const saleId = editRequest.sale_id;
      const now = new Date().toISOString();

      // Reverse old stock
      const oldItems = await db.prepare(
        'SELECT product_id, quantity FROM sale_items WHERE sale_id = ?'
      ).bind(saleId).all();

      if (oldItems.results) {
        for (const oi of oldItems.results) {
          await db.prepare(`
            UPDATE products SET current_stock = current_stock + ?, updated_at = ? WHERE id = ?
          `).bind(oi.quantity || 0, now, oi.product_id).run();
        }
      }

      await db.prepare('DELETE FROM sale_items WHERE sale_id = ?').bind(saleId).run();

      // Insert new sale_items + subtract stock
      for (const item of newValues.items || []) {
        await db.prepare(`
          INSERT INTO sale_items (
            id, sale_id, shop_id, product_id, product_name, sku,
            unit_price, purchase_price, quantity, discount, total,
            reference_price, reference_type
          )
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).bind(
          item.id || crypto.randomUUID(), saleId, item.shopId || null,
          item.productId, item.productName, item.sku,
          item.unitPrice || 0, item.purchasePrice || 0,
          item.quantity || 0, item.discount || 0, item.total || 0,
          item.referencePrice ?? null, item.referenceType ?? null
        ).run();

        await db.prepare(`
          UPDATE products SET current_stock = current_stock - ?, updated_at = ? WHERE id = ?
        `).bind(item.quantity || 0, now, item.productId).run();
      }

      // Update sales row + new updated_at
      await db.prepare(`
        UPDATE sales SET
          subtotal = ?, discount = ?, total = ?,
          cost_of_goods = ?, gross_profit = ?,
          amount_received = ?, change = ?, updated_at = ?
        WHERE id = ?
      `).bind(
        newValues.subtotal || 0, newValues.discount || 0, newValues.total || 0,
        newValues.costOfGoods || 0, newValues.grossProfit || 0,
        newValues.amountReceived || 0, newValues.change || 0,
        now, saleId
      ).run();

      console.log('[reviewSaleEditRequest] ✅ Applied edit to sale:', saleId);
    }
  }
}

async function createExpense(db: any, expense: any) {
  await db.prepare(`
    INSERT INTO expenses (
      id, shop_id, shop_name, is_company_expense, category, description,
      title, amount, payment_method, date, reference, notes,
      created_by_user_id, created_by_name, created_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO NOTHING
  `).bind(
    expense.id, expense.shopId || null, expense.shopName || null,
    expense.isCompanyExpense ? 1 : 0, expense.category, expense.description || '',
    expense.title || null, expense.amount || 0, expense.paymentMethod || 'CASH',
    expense.date || new Date().toISOString().slice(0, 10), expense.reference || null,
    expense.notes || null, expense.createdByUserId, expense.createdByName,
    expense.createdAt || new Date().toISOString()
  ).run();
}

async function upsertUser(db: any, user: any) {
  await db.prepare(`
    INSERT INTO users (
      id, username, name, role, password_hash, color, status,
      assigned_shop_ids, avatar_url, permissions, created_at, updated_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      username = excluded.username, name = excluded.name, role = excluded.role,
      password_hash = excluded.password_hash, color = excluded.color,
      status = excluded.status, assigned_shop_ids = excluded.assigned_shop_ids,
      avatar_url = excluded.avatar_url, permissions = excluded.permissions,
      updated_at = excluded.updated_at
  `).bind(
    user.id, user.username || user.id, user.name, user.role || 'SELLER',
    user.passwordHash || user.password_hash || '',
    user.color || 'blue', user.status || 'ACTIVE',
    JSON.stringify(user.assignedShopIds || []),
    user.avatarUrl || user.avatar_url || null,
    JSON.stringify(user.permissions || {}),
    user.createdAt || new Date().toISOString(),
    user.updatedAt || new Date().toISOString()
  ).run();
}

async function recordStockAdjustment(db: any, movement: any) {
  if (!movement?.productId || !movement?.shopId) {
    throw new Error('Invalid stock adjustment payload: productId and shopId are required.');
  }

  const now = new Date().toISOString();
  await db.prepare(`
    INSERT INTO inventory_movements (
      id, shop_id, shop_name, product_id, product_name,
      previous_qty, change_qty, new_qty, type, reason, cost_value,
      reference_id, user_id, user_name, created_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO NOTHING
  `).bind(
    movement.id || crypto.randomUUID(),
    String(movement.shopId),
    movement.shopName || null,
    String(movement.productId),
    movement.productName || '',
    Number(movement.previousQty) || 0,
    Number(movement.changeQty) || 0,
    Number(movement.newQty) || 0,
    movement.type || 'ADJUSTMENT',
    movement.reason || '',
    movement.costValue ?? null,
    movement.referenceId || null,
    movement.userId || 'system',
    movement.userName || 'System',
    movement.createdAt || now
  ).run();

  await db.prepare(`
    UPDATE products SET current_stock = ?, updated_at = ? WHERE id = ?
  `).bind(Number(movement.newQty) || 0, now, String(movement.productId)).run();
}

let ensuredDebtSettingsSchema = false;

async function ensureDebtAndSettingsColumns(db: any) {
  if (ensuredDebtSettingsSchema) return;
  const statements = [
    `ALTER TABLE debts ADD COLUMN is_frozen INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE debts ADD COLUMN frozen_at TEXT`,
    `ALTER TABLE debts ADD COLUMN frozen_by TEXT`,
    `ALTER TABLE debts ADD COLUMN auto_notify_frequency TEXT`,
    `ALTER TABLE debts ADD COLUMN preferred_sender TEXT`,
    `ALTER TABLE debts ADD COLUMN last_reminder_sent_at TEXT`,
    `ALTER TABLE settings ADD COLUMN debt_auto_notify_frequency TEXT DEFAULT 'OFF'`,
    `ALTER TABLE settings ADD COLUMN debt_auto_notify_sender TEXT DEFAULT 'DIOCRES LTD'`,
    `ALTER TABLE settings ADD COLUMN debt_auto_notify_last_run_at TEXT`,
  ];
  for (const sql of statements) {
    try {
      await db.prepare(sql).run();
    } catch {
      // Ignore if column already exists
    }
  }
  ensuredDebtSettingsSchema = true;
}

async function updateSettings(db: any, settings: any) {
  await ensureDebtAndSettingsColumns(db);
  await db.prepare(`
    UPDATE settings SET
      business_name = ?, tagline = ?, address = ?, phone = ?, email = ?,
      currency_symbol = ?, currency_code = ?, tax_rate_percent = ?, enable_tax = ?,
      receipt_header_note = ?, receipt_footer_note = ?, receipt_paper_width = ?,
      low_stock_threshold_default = ?,
      debt_auto_notify_frequency = COALESCE(?, debt_auto_notify_frequency),
      debt_auto_notify_sender = COALESCE(?, debt_auto_notify_sender),
      debt_auto_notify_last_run_at = COALESCE(?, debt_auto_notify_last_run_at),
      updated_at = ?
    WHERE id = 'global'
  `).bind(
    settings.businessName || 'Diocres Hardware&Retail Solutions',
    settings.tagline || null, settings.address || null, settings.phone || null,
    settings.email || null, settings.currencySymbol || 'TSh',
    settings.currencyCode || 'TZS', settings.taxRatePercent || 0,
    settings.enableTax ? 1 : 0, settings.receiptHeaderNote || null,
    settings.receiptFooterNote || null, settings.receiptPaperWidth || '80mm',
    settings.lowStockThresholdDefault || 5,
    settings.debtAutoNotifyFrequency ?? null,
    settings.debtAutoNotifySender ?? null,
    settings.debtAutoNotifyLastRunAt ?? null,
    new Date().toISOString()
  ).run();
}

async function createDebt(db: any, debt: any) {
  await ensureDebtAndSettingsColumns(db);
  await db.prepare(`
    INSERT INTO debts (
      id, type, debtor_name, product_description, amount, paid_amount,
      remaining_amount, due_date, contact, notes, status,
      paid_at, paid_by_user_id, paid_by_name, payment_notes,
      is_frozen, frozen_at, frozen_by, auto_notify_frequency,
      preferred_sender, last_reminder_sent_at,
      created_by_user_id, created_by_name, shop_id, created_at, updated_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      type = excluded.type, debtor_name = excluded.debtor_name,
      product_description = excluded.product_description, amount = excluded.amount,
      paid_amount = excluded.paid_amount, remaining_amount = excluded.remaining_amount,
      due_date = excluded.due_date, contact = excluded.contact,
      notes = excluded.notes, status = excluded.status,
      paid_at = excluded.paid_at, paid_by_user_id = excluded.paid_by_user_id,
      paid_by_name = excluded.paid_by_name, payment_notes = excluded.payment_notes,
      is_frozen = excluded.is_frozen, frozen_at = excluded.frozen_at,
      frozen_by = excluded.frozen_by, auto_notify_frequency = excluded.auto_notify_frequency,
      preferred_sender = excluded.preferred_sender,
      last_reminder_sent_at = excluded.last_reminder_sent_at,
      updated_at = excluded.updated_at
  `).bind(
    debt.id, debt.type, debt.debtorName, debt.productDescription || null,
    debt.amount || 0, debt.paidAmount || 0, debt.remainingAmount ?? debt.amount ?? 0,
    debt.dueDate || null, debt.contact || null, debt.notes || null,
    debt.status || 'PENDING',
    debt.paidAt || null, debt.paidByUserId || null, debt.paidByName || null, debt.paymentNotes || null,
    debt.isFrozen ? 1 : 0, debt.frozenAt || null, debt.frozenBy || null,
    debt.autoNotifyFrequency || null, debt.preferredSender || null, debt.lastReminderSentAt || null,
    debt.createdByUserId, debt.createdByName,
    debt.shopId || null, debt.createdAt || new Date().toISOString(),
    debt.updatedAt || new Date().toISOString()
  ).run();
}

async function updateDebt(db: any, debt: any) {
  await ensureDebtAndSettingsColumns(db);
  await db.prepare(`
    UPDATE debts SET
      type = ?, debtor_name = ?, product_description = ?, amount = ?,
      paid_amount = ?, remaining_amount = ?, due_date = ?, contact = ?,
      notes = ?, status = ?,
      paid_at = ?, paid_by_user_id = ?, paid_by_name = ?, payment_notes = ?,
      is_frozen = ?, frozen_at = ?, frozen_by = ?, auto_notify_frequency = ?,
      preferred_sender = ?, last_reminder_sent_at = ?,
      updated_at = ?
    WHERE id = ?
  `).bind(
    debt.type, debt.debtorName, debt.productDescription || null,
    debt.amount || 0, debt.paidAmount || 0, debt.remainingAmount || 0,
    debt.dueDate || null, debt.contact || null, debt.notes || null,
    debt.status || 'PENDING',
    debt.paidAt || null, debt.paidByUserId || null, debt.paidByName || null, debt.paymentNotes || null,
    debt.isFrozen ? 1 : 0, debt.frozenAt || null, debt.frozenBy || null,
    debt.autoNotifyFrequency || null, debt.preferredSender || null, debt.lastReminderSentAt || null,
    new Date().toISOString(), debt.id
  ).run();
}
