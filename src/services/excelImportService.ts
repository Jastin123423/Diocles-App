// src/services/excelImportService.ts
import * as XLSX from 'xlsx';
import { db } from '../db/storage';
import { generateUUID } from '../utils/crypto';
import { User, Product, InventoryMovement } from '../types';
import { SyncService } from './syncService';

export interface ExcelProductRow {
  productName: string;
  buyingPrice: number;
  sellingPrice: number;
  quantity: number;
  sku?: string;
  barcode?: string;
  categoryName?: string;
  unit?: string;
  minStock?: number;
}

export interface ExcelParseResult {
  success: boolean;
  totalRows: number;
  rows: ExcelProductRow[];
  errors: { rowNumber: number; message: string }[];
  sheetName?: string;
}

export interface ExcelCommitResult {
  success: boolean;
  created: number;
  updated: number;
  errors: string[];
  syncedToCloud: boolean;
  syncMessage?: string;
  pendingSyncCount: number;
}

export class ExcelImportService {
  /**
   * Parse an Excel (.xlsx / .xls) or CSV file into structured product rows.
   * Required columns: "Product Name", "Selling Price", "Quantity"
   * Optional columns: "Buying Price", "SKU", "Barcode", "Category", "Unit", "Min Stock"
   */
  public static async parseExcelFile(file: File): Promise<ExcelParseResult> {
    const errors: { rowNumber: number; message: string }[] = [];
    const rows: ExcelProductRow[] = [];

    try {
      const arrayBuffer = await file.arrayBuffer();
      const workbook = XLSX.read(arrayBuffer, { type: 'array' });

      const firstSheetName = workbook.SheetNames[0];
      if (!firstSheetName) {
        return {
          success: false,
          totalRows: 0,
          rows: [],
          errors: [{ rowNumber: 0, message: 'Excel file has no sheets.' }],
        };
      }

      const sheet = workbook.Sheets[firstSheetName];
      const jsonRows: any[] = XLSX.utils.sheet_to_json(sheet, { defval: '' });

      if (jsonRows.length === 0) {
        return {
          success: false,
          totalRows: 0,
          rows: [],
          errors: [{ rowNumber: 0, message: 'Sheet is empty.' }],
        };
      }

      // Flexible header matching
      const headerMap = this.detectHeaders(Object.keys(jsonRows[0]));
      if (!headerMap.productName || !headerMap.sellingPrice || !headerMap.quantity) {
        return {
          success: false,
          totalRows: jsonRows.length,
          rows: [],
          errors: [
            {
              rowNumber: 1,
              message:
                'Missing required columns. Need: "Product Name", "Selling Price", "Quantity". Optional: "Buying Price", "SKU", "Barcode", "Category", "Unit".',
            },
          ],
          sheetName: firstSheetName,
        };
      }

      jsonRows.forEach((row, idx) => {
        const rowNum = idx + 2;

        const name = String(row[headerMap.productName!] ?? '').trim();
        const rawBuying = headerMap.buyingPrice ? row[headerMap.buyingPrice] : '';
        const rawSelling = row[headerMap.sellingPrice!];
        const rawQty = row[headerMap.quantity!];

        const buyingPrice = this.isBlank(rawBuying) ? 0 : this.parseNumber(rawBuying);
        const sellingPrice = this.parseNumber(rawSelling);
        const quantity = this.isBlank(rawQty) ? 0 : this.parseNumber(rawQty);

        // Skip completely blank trailing rows
        if (!name && this.isBlank(rawSelling) && this.isBlank(rawQty) && this.isBlank(rawBuying)) {
          return;
        }

        if (!name) {
          errors.push({ rowNumber: rowNum, message: 'Product Name is required.' });
          return;
        }

        if (isNaN(buyingPrice) || buyingPrice < 0) {
          errors.push({ rowNumber: rowNum, message: `Invalid Buying Price for "${name}".` });
          return;
        }

        if (isNaN(sellingPrice) || sellingPrice < 0) {
          errors.push({ rowNumber: rowNum, message: `Invalid Selling Price for "${name}".` });
          return;
        }

        if (isNaN(quantity) || quantity < 0) {
          errors.push({ rowNumber: rowNum, message: `Invalid Quantity for "${name}".` });
          return;
        }

        const sku = headerMap.sku ? String(row[headerMap.sku] ?? '').trim() : '';
        const barcode = headerMap.barcode ? String(row[headerMap.barcode] ?? '').trim() : '';
        const categoryName = headerMap.category ? String(row[headerMap.category] ?? '').trim() : '';
        const unit = headerMap.unit ? String(row[headerMap.unit] ?? '').trim() : '';
        const rawMinStock = headerMap.minStock ? row[headerMap.minStock] : '';
        const minStockParsed = this.isBlank(rawMinStock) ? undefined : this.parseNumber(rawMinStock);

        rows.push({
          productName: name,
          buyingPrice,
          sellingPrice,
          quantity: Math.floor(quantity),
          sku: sku || undefined,
          barcode: barcode || undefined,
          categoryName: categoryName || undefined,
          unit: unit || undefined,
          minStock:
            minStockParsed !== undefined && !isNaN(minStockParsed) && minStockParsed >= 0
              ? Math.floor(minStockParsed)
              : undefined,
        });
      });

      return {
        success: errors.length === 0 && rows.length > 0,
        totalRows: rows.length + errors.length,
        rows,
        errors,
        sheetName: firstSheetName,
      };
    } catch (err: any) {
      return {
        success: false,
        totalRows: 0,
        rows: [],
        errors: [{ rowNumber: 0, message: err.message || 'Failed to read Excel file.' }],
      };
    }
  }

  private static detectHeaders(headers: string[]): {
    productName?: string;
    buyingPrice?: string;
    sellingPrice?: string;
    quantity?: string;
    sku?: string;
    barcode?: string;
    category?: string;
    unit?: string;
    minStock?: string;
  } {
    const normalize = (s: string) => s.toLowerCase().replace(/[\s_\-]/g, '');
    const map: any = {};

    headers.forEach(h => {
      const n = normalize(h);
      if (n === 'productname' || n === 'name' || n === 'product' || n === 'title' || n === 'itemname') {
        map.productName = h;
      } else if (
        n === 'buyingprice' ||
        n === 'buyprice' ||
        n === 'costprice' ||
        n === 'cost' ||
        n === 'purchaseprice'
      ) {
        map.buyingPrice = h;
      } else if (
        n === 'sellingprice' ||
        n === 'sellprice' ||
        n === 'price' ||
        n === 'retailprice' ||
        n === 'unitprice'
      ) {
        map.sellingPrice = h;
      } else if (n === 'quantity' || n === 'qty' || n === 'stock' || n === 'currentstock') {
        map.quantity = h;
      } else if (n === 'sku' || n === 'itemcode' || n === 'productcode') {
        map.sku = h;
      } else if (n === 'barcode' || n === 'ean' || n === 'upc') {
        map.barcode = h;
      } else if (n === 'category' || n === 'categoryid' || n === 'categoryname') {
        map.category = h;
      } else if (n === 'unit' || n === 'uom') {
        map.unit = h;
      } else if (n === 'minstock' || n === 'reorderpoint' || n === 'lowstock') {
        map.minStock = h;
      }
    });

    return map;
  }

  private static isBlank(val: any): boolean {
    return val === null || val === undefined || String(val).trim() === '';
  }

  private static parseNumber(val: any): number {
    if (val === null || val === undefined || val === '') return NaN;
    if (typeof val === 'number') return val;
    const cleaned = String(val).replace(/,/g, '').replace(/[^0-9.\-]/g, '');
    if (!cleaned || cleaned === '-' || cleaned === '.') return NaN;
    return parseFloat(cleaned);
  }

  private static generateUniqueSku(usedSkus: Set<string>, index: number): string {
    const stamp = Date.now().toString(36).toUpperCase().slice(-5);
    for (let attempt = 0; attempt < 20; attempt++) {
      const rand = Math.floor(1000 + Math.random() * 9000);
      const candidate = `SKU-${stamp}-${String(index + 1).padStart(3, '0')}-${rand}`;
      const key = candidate.toLowerCase();
      if (!usedSkus.has(key)) {
        usedSkus.add(key);
        return candidate;
      }
    }
    const fallback = `SKU-${generateUUID().slice(0, 8).toUpperCase()}`;
    usedSkus.add(fallback.toLowerCase());
    return fallback;
  }

  private static generateUniqueBarcode(usedBarcodes: Set<string>): string {
    for (let attempt = 0; attempt < 20; attempt++) {
      const candidate = `${Math.floor(100000000000 + Math.random() * 900000000000)}`;
      if (!usedBarcodes.has(candidate)) {
        usedBarcodes.add(candidate);
        return candidate;
      }
    }
    const fallback = `${Date.now()}${Math.floor(Math.random() * 90 + 10)}`.slice(0, 13);
    usedBarcodes.add(fallback);
    return fallback;
  }

  public static async commitImport(
    rows: ExcelProductRow[],
    shopId: string,
    currentUser: User,
    fileName?: string
  ): Promise<ExcelCommitResult> {
    if (currentUser.role !== 'ADMIN') {
      return {
        success: false,
        created: 0,
        updated: 0,
        errors: ['Permission Denied: Only administrators can import products.'],
        syncedToCloud: false,
        pendingSyncCount: SyncService.getPendingCount(),
      };
    }

    const shop = db.getShops().find(s => s.id === shopId);
    if (!shop) {
      return {
        success: false,
        created: 0,
        updated: 0,
        errors: ['Selected shop does not exist.'],
        syncedToCloud: false,
        pendingSyncCount: SyncService.getPendingCount(),
      };
    }

    if (!rows || rows.length === 0) {
      return {
        success: false,
        created: 0,
        updated: 0,
        errors: ['No valid product rows to import.'],
        syncedToCloud: false,
        pendingSyncCount: SyncService.getPendingCount(),
      };
    }

    const allProducts = [...db.getProducts()];
    const existingMovements = db.getMovements();
    const shopCategories = db
      .getCategories()
      .filter(c => c.shopId === shopId && c.status !== 'INACTIVE');
    const defaultCategoryId = shopCategories[0]?.id || '';

    const usedSkus = new Set<string>(
      allProducts.filter(p => p.sku).map(p => p.sku.toLowerCase().trim())
    );
    const usedBarcodes = new Set<string>(
      allProducts.filter(p => p.barcode).map(p => p.barcode.trim())
    );

    const now = new Date().toISOString();
    let created = 0;
    let updated = 0;
    const errors: string[] = [];

    const newMovements: InventoryMovement[] = [];
    // Track one final operation per product ID (handles duplicate names within the same Excel sheet cleanly)
    const productOps = new Map<string, { operation: 'CREATE_PRODUCT' | 'UPDATE_PRODUCT'; product: Product }>();
    const createdInBatchIds = new Set<string>();

    const resolveCategoryId = (categoryHint?: string): string => {
      if (!categoryHint) return defaultCategoryId;
      const hintLower = categoryHint.toLowerCase().trim();
      const matched = shopCategories.find(
        c => c.id.toLowerCase() === hintLower || c.name.toLowerCase().trim() === hintLower
      );
      return matched ? matched.id : defaultCategoryId;
    };

    rows.forEach((row, idx) => {
      try {
        const normalizedName = row.productName.toLowerCase().trim();
        const existingIndex = allProducts.findIndex(
          p =>
            p.shopId === shopId &&
            (p.name.toLowerCase().trim() === normalizedName ||
              (row.sku && p.sku && p.sku.toLowerCase().trim() === row.sku.toLowerCase().trim()))
        );

        if (existingIndex !== -1) {
          const existing = allProducts[existingIndex];
          const prevStock = Number(existing.currentStock) || 0;
          const newStock = prevStock + row.quantity;
          const productId = existing.id;

          const updatedProduct: Product = {
            ...existing,
            purchasePrice: row.buyingPrice > 0 ? row.buyingPrice : existing.purchasePrice,
            sellingPrice: row.sellingPrice,
            currentStock: newStock,
            categoryId: row.categoryName
              ? resolveCategoryId(row.categoryName)
              : existing.categoryId || defaultCategoryId,
            unit: row.unit || existing.unit || 'pcs',
            minStock: row.minStock !== undefined ? row.minStock : existing.minStock ?? 5,
            updatedAt: now,
          };

          allProducts[existingIndex] = updatedProduct;

          // If this product was created earlier in the same file, keep its op as CREATE_PRODUCT with the combined stock
          const opType = createdInBatchIds.has(productId) ? 'CREATE_PRODUCT' : 'UPDATE_PRODUCT';
          productOps.set(productId, { operation: opType, product: updatedProduct });

          if (row.quantity > 0) {
            newMovements.push({
              id: generateUUID(),
              shopId: shop.id,
              shopName: shop.name,
              productId,
              productName: updatedProduct.name,
              previousQty: prevStock,
              changeQty: row.quantity,
              newQty: newStock,
              type: 'ADJUSTMENT',
              reason: `Excel import by ${currentUser.name}`,
              userId: currentUser.id,
              userName: currentUser.name,
              createdAt: now,
            });
          }

          if (!createdInBatchIds.has(productId)) {
            updated++;
          }
        } else {
          const productId = generateUUID();

          let sku = row.sku?.trim() || '';
          if (!sku || usedSkus.has(sku.toLowerCase())) {
            sku = this.generateUniqueSku(usedSkus, idx);
          } else {
            usedSkus.add(sku.toLowerCase());
          }

          let barcode = row.barcode?.trim() || '';
          if (!barcode || usedBarcodes.has(barcode)) {
            barcode = this.generateUniqueBarcode(usedBarcodes);
          } else {
            usedBarcodes.add(barcode);
          }

          const newProduct: Product = {
            id: productId,
            shopId,
            name: row.productName.trim(),
            sku,
            barcode,
            categoryId: resolveCategoryId(row.categoryName),
            sellingPrice: Number(row.sellingPrice) || 0,
            purchasePrice: Number(row.buyingPrice) || 0,
            currentStock: Number(row.quantity) || 0,
            minStock: row.minStock !== undefined ? row.minStock : 5,
            unit: row.unit || 'pcs',
            status: 'ACTIVE',
            createdAt: now,
            updatedAt: now,
          };

          allProducts.push(newProduct);
          createdInBatchIds.add(productId);
          productOps.set(productId, { operation: 'CREATE_PRODUCT', product: newProduct });

          if (row.quantity > 0) {
            newMovements.push({
              id: generateUUID(),
              shopId: shop.id,
              shopName: shop.name,
              productId,
              productName: newProduct.name,
              previousQty: 0,
              changeQty: row.quantity,
              newQty: row.quantity,
              type: 'ADJUSTMENT',
              reason: `Excel import by ${currentUser.name}`,
              userId: currentUser.id,
              userName: currentUser.name,
              createdAt: now,
            });
          }

          created++;
        }
      } catch (err: any) {
        errors.push(`"${row.productName}": ${err.message}`);
      }
    });

    if (created > 0 || updated > 0) {
      // CRITICAL: Wrap all local DB writes and sync enqueues inside batchUpdate
      // so db.notify() fires ONCE after all products and movements are queued (no mid-loop sync race!).
      db.batchUpdate(() => {
        db.saveProducts(allProducts);

        if (newMovements.length > 0) {
          db.saveMovements([...newMovements.slice().reverse(), ...existingMovements]);
        }

        // Enqueue product operations FIRST (so FIFO push creates/updates products before movements)
        productOps.forEach(({ operation, product }) => {
          db.enqueueSync({
            id: generateUUID(),
            operation,
            entityType: 'PRODUCT',
            entityId: product.id,
            payload: product,
            status: 'PENDING',
            createdAt: now,
          });
        });

        // Enqueue stock movement logs AFTER products so D1 inventory_movements stays accurate
        newMovements.forEach(movement => {
          db.enqueueSync({
            id: generateUUID(),
            operation: 'STOCK_ADJUSTMENT',
            entityType: 'MOVEMENT',
            entityId: movement.id,
            payload: movement,
            status: 'PENDING',
            createdAt: now,
          });
        });

        db.addImportHistory({
          id: generateUUID(),
          fileName: fileName || 'Excel Import',
          dataType: 'PRODUCTS',
          totalRecords: rows.length,
          successCount: created + updated,
          failedCount: errors.length,
          createdCount: created,
          updatedCount: updated,
          importedByUserId: currentUser.id,
          importedByName: currentUser.name,
          createdAt: now,
          notes: `Imported to ${shop.name}`,
        });

        db.addAuditLog({
          id: generateUUID(),
          userId: currentUser.id,
          userName: currentUser.name,
          action: 'IMPORT_PRODUCTS',
          details: `Imported ${created + updated} products (${created} created, ${updated} updated) into [${shop.name}] from "${fileName || 'Excel Import'}"`,
          entityType: 'PRODUCT',
          shopId: shop.id,
          timestamp: now,
        });
      });

      // Immediately push imported products to Cloudflare D1 in chunks and wait for confirmation
      const syncResult = await SyncService.pushPendingOperations();
      const pendingSyncCount = SyncService.getPendingCount();

      if (!syncResult.success && syncResult.errors.length > 0) {
        syncResult.errors.slice(0, 5).forEach(e => {
          errors.push(`Database sync error (${e.operation || 'SYNC'}): ${e.error}`);
        });
      }

      return {
        success: errors.length === 0,
        created,
        updated,
        errors,
        syncedToCloud: syncResult.success && pendingSyncCount === 0,
        syncMessage: syncResult.message,
        pendingSyncCount,
      };
    }

    return {
      success: errors.length === 0,
      created,
      updated,
      errors,
      syncedToCloud: true,
      pendingSyncCount: SyncService.getPendingCount(),
    };
  }
}
