import { db } from '../db/storage';
import { Product, User } from '../types';
import { generateUUID } from '../utils/crypto';
import { SyncService } from './syncService';

export class QuickBooksService {
  /**
   * Sample IIF format for QuickBooks Item Lists.
   */
  public static generateSampleIIF(): string {
    return `!INVITEM\tNAME\tINVITEMTYPE\tDESC\tPRICE\tCOST\tQTYONHAND\tREORDERPOINT
INVITEM\tHammer 16oz\tPART\tSteel Claw Hammer\t14.99\t7.50\t25\t5
INVITEM\tCordless Drill 18V\tPART\t18V Lithium Drill Kit\t89.99\t50.00\t12\t3
INVITEM\tMeasuring Tape 8m\tPART\tHeavy Duty Rubber Grip Tape\t8.50\t4.00\t40\t10
INVITEM\tWood Screws #8x2\tPART\tBox of 100 Screws\t6.99\t2.80\t50\t15
INVITEM\tLED Work Light\tPART\tRechargeable 1000lm Floodlight\t24.99\t12.00\t18\t4`;
  }

  /**
   * Parse QuickBooks IIF item list text, save products locally in batch,
   * enqueue CREATE_PRODUCT sync items, and push to Cloudflare D1.
   */
  public static async parseAndImportIIF(
    iifText: string,
    currentUser: User,
    targetShopId?: string
  ): Promise<{ success: boolean; itemsImported: number; skipped: number; syncedToCloud?: boolean; error?: string }> {
    if (currentUser.role !== 'ADMIN') {
      return { success: false, itemsImported: 0, skipped: 0, error: 'Only administrators can import QuickBooks files.' };
    }

    try {
      const lines = iifText.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
      if (lines.length === 0) {
        return { success: false, itemsImported: 0, skipped: 0, error: 'Empty file provided.' };
      }

      const shops = db.getShops();
      const targetShop =
        (targetShopId ? shops.find(s => s.id === targetShopId) : null) ||
        shops.find(s => s.status === 'ACTIVE') ||
        shops[0];

      if (!targetShop) {
        return { success: false, itemsImported: 0, skipped: 0, error: 'No valid shop exists. Create a shop first.' };
      }

      let headerFound = false;
      let nameIdx = 1;
      let priceIdx = 4;
      let costIdx = 5;
      let qtyIdx = 6;
      let skuIdx = 1;

      const existingProducts = [...db.getProducts()];
      const shopDefaultCat =
        db.getCategories().find(c => c.shopId === targetShop.id && c.status !== 'INACTIVE')?.id || '';
      const now = new Date().toISOString();
      const createdProducts: Product[] = [];
      let imported = 0;
      let skipped = 0;

      for (const line of lines) {
        if (line.startsWith('!INVITEM')) {
          headerFound = true;
          const headers = line.split('\t');
          nameIdx = headers.indexOf('DESC') !== -1 ? headers.indexOf('DESC') : headers.indexOf('NAME');
          priceIdx = headers.indexOf('PRICE') !== -1 ? headers.indexOf('PRICE') : 4;
          costIdx = headers.indexOf('COST') !== -1 ? headers.indexOf('COST') : 5;
          qtyIdx = headers.indexOf('QTYONHAND') !== -1 ? headers.indexOf('QTYONHAND') : 6;
          skuIdx = headers.indexOf('NAME') !== -1 ? headers.indexOf('NAME') : 1;
          continue;
        }

        if (!line.startsWith('INVITEM') && headerFound) {
          continue;
        }

        const parts = line.split('\t');
        if (parts.length < 3) continue;

        const name = (parts[nameIdx] || parts[1] || '').trim();
        if (!name) {
          skipped++;
          continue;
        }

        const sku = (parts[skuIdx] || `QB-${Date.now().toString(36).toUpperCase()}-${imported + 1}`).trim();
        const price = Math.max(0, parseFloat(parts[priceIdx]) || 0);
        const cost = Math.max(0, parseFloat(parts[costIdx]) || 0);
        const qty = Math.max(0, parseInt(parts[qtyIdx], 10) || 0);

        const exists = existingProducts.some(
          p => p.shopId === targetShop.id && p.sku.toLowerCase() === sku.toLowerCase()
        );
        if (exists) {
          skipped++;
          continue;
        }

        const newProd: Product = {
          id: generateUUID(),
          shopId: targetShop.id,
          name,
          sku,
          barcode: `${Math.floor(100000000000 + Math.random() * 900000000000)}`,
          categoryId: shopDefaultCat,
          sellingPrice: price,
          purchasePrice: cost,
          currentStock: qty,
          minStock: 5,
          unit: 'pcs',
          status: 'ACTIVE',
          createdAt: now,
          updatedAt: now,
        };

        existingProducts.unshift(newProd);
        createdProducts.push(newProd);
        imported++;
      }

      let syncedToCloud = true;
      if (imported > 0) {
        db.batchUpdate(() => {
          db.saveProducts(existingProducts);

          createdProducts.forEach(prod => {
            db.enqueueSync({
              id: generateUUID(),
              operation: 'CREATE_PRODUCT',
              entityType: 'PRODUCT',
              entityId: prod.id,
              payload: prod,
              status: 'PENDING',
              createdAt: now,
            });
          });

          db.addImportHistory({
            id: generateUUID(),
            fileName: 'QuickBooks .IIF Import',
            dataType: 'PRODUCTS',
            totalRecords: imported + skipped,
            successCount: imported,
            failedCount: 0,
            createdCount: imported,
            updatedCount: 0,
            importedByUserId: currentUser.id,
            importedByName: currentUser.name,
            createdAt: now,
            notes: `Imported to ${targetShop.name} (${skipped} skipped/duplicates)`,
          });

          db.addAuditLog({
            id: generateUUID(),
            userId: currentUser.id,
            userName: currentUser.name,
            action: 'IMPORT_QUICKBOOKS',
            details: `Imported ${imported} products into [${targetShop.name}] via QuickBooks IIF format (${skipped} skipped/duplicates).`,
            entityType: 'PRODUCT',
            shopId: targetShop.id,
            timestamp: now,
          });
        });

        const syncRes = await SyncService.pushPendingOperations();
        syncedToCloud = syncRes.success;
      }

      return {
        success: true,
        itemsImported: imported,
        skipped,
        syncedToCloud,
      };
    } catch (err: any) {
      return {
        success: false,
        itemsImported: 0,
        skipped: 0,
        error: `Failed to parse QuickBooks IIF file: ${err.message}`,
      };
    }
  }
}
