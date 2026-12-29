// src/services/syncService.ts (COMPLETE WITH SALE EDIT REQUESTS PULL)
import { db } from '../db/storage';
import { SyncQueueItem, User } from '../types';
import { CloudflareApi } from './cloudflareApi';

export type SyncState = 'OFFLINE_LOCAL' | 'PENDING_SYNC' | 'SYNCING' | 'SYNCED';

export class SyncService {
  private static isSimulatingSync = false;
  private static isSyncing = false;
  private static lastSyncedAt: string | null = localStorage.getItem('omnibiz_last_synced_at');
  private static lastSyncAttempt: number = 0;
  private static readonly SYNC_INTERVAL_MS = 60000;
  private static hasLocalChanges = false;

  public static markLocalChanged(): void {
    this.hasLocalChanges = true;
  }

  public static shouldSync(): boolean {
    const pendingCount = this.getPendingCount();
    if (pendingCount > 0) return true;

    const now = Date.now();
    const timeSinceLastSync = now - this.lastSyncAttempt;
    return this.hasLocalChanges && timeSinceLastSync >= this.SYNC_INTERVAL_MS;
  }

  public static getQueueItems(): SyncQueueItem[] {
    return db.getSyncQueue();
  }

  public static getPendingCount(): number {
    return db.getSyncQueue().filter(item => item.status === 'PENDING').length;
  }

  public static getSyncStats(): { total: number; pending: number; synced: number; failed: number } {
    const queue = db.getSyncQueue();
    return {
      total: queue.length,
      pending: queue.filter(q => q.status === 'PENDING').length,
      synced: queue.filter(q => q.status === 'SYNCED').length,
      failed: queue.filter(q => q.status === 'FAILED').length,
    };
  }

  public static getSyncStatus(): { state: SyncState; pendingCount: number; lastSyncedAt?: string } {
    const queue = db.getSyncQueue();
    const pending = queue.filter(q => q.status === 'PENDING').length;

    if (SyncService.isSyncing) {
      return { state: 'SYNCING', pendingCount: pending, lastSyncedAt: this.lastSyncedAt || undefined };
    }

    if (pending > 0) {
      return { state: 'PENDING_SYNC', pendingCount: pending, lastSyncedAt: this.lastSyncedAt || undefined };
    }

    return {
      state: this.lastSyncedAt ? 'SYNCED' : 'OFFLINE_LOCAL',
      pendingCount: 0,
      lastSyncedAt: this.lastSyncedAt || undefined,
    };
  }

  private static pushPromise: Promise<{
    success: boolean;
    processedCount: number;
    failedCount: number;
    errors: { id?: string; operation?: string; error: string }[];
    message: string;
  }> | null = null;

  /**
   * Shared, mutex-protected FIFO chunked cloud push.
   * Safe to call from both AppContext db.subscribe and bulk import services concurrently:
   * concurrent callers await the same in-flight push without duplicate HTTP requests or stale-queue overwrites.
   */
  public static async pushPendingOperations(): Promise<{
    success: boolean;
    processedCount: number;
    failedCount: number;
    errors: { id?: string; operation?: string; error: string }[];
    message: string;
  }> {
    if (this.pushPromise) {
      return this.pushPromise;
    }

    this.pushPromise = (async () => {
      const initialPending = db.getSyncQueue().filter(item => item.status === 'PENDING');
      if (initialPending.length === 0) {
        return {
          success: true,
          processedCount: 0,
          failedCount: 0,
          errors: [],
          message: 'No pending items to sync.',
        };
      }

      const online = await CloudflareApi.checkConnection();
      if (!online) {
        return {
          success: false,
          processedCount: 0,
          failedCount: initialPending.length,
          errors: [{ error: 'Offline: Cannot reach cloud server.' }],
          message: 'Offline mode: Saved locally. Will sync automatically when online.',
        };
      }

      SyncService.isSyncing = true;
      this.lastSyncAttempt = Date.now();

      const CHUNK_SIZE = 25;
      let totalProcessed = 0;
      const allErrors: { id?: string; operation?: string; error: string }[] = [];
      const failedIdsThisCycle = new Set<string>();

      try {
        while (true) {
          // Re-read fresh queue each iteration and process oldest-first (FIFO)
          const pendingItems = db
            .getSyncQueue()
            .filter(item => item.status === 'PENDING' && !failedIdsThisCycle.has(item.id))
            .reverse();

          if (pendingItems.length === 0) break;

          const batch = pendingItems.slice(0, CHUNK_SIZE);
          const operations = batch.map(item => ({
            id: item.id,
            operation: item.operation || item.action,
            entityType: item.entityType,
            entityId: item.entityId,
            payload: item.payload,
          }));

          const pushResult = await CloudflareApi.pushSync(operations);

          const succeededIds = new Set<string>();
          if (Array.isArray(pushResult.results) && pushResult.results.length > 0) {
            pushResult.results.forEach((r: any) => {
              if (r?.id && r.success !== false) succeededIds.add(r.id);
            });
          } else if (pushResult.success) {
            batch.forEach(item => succeededIds.add(item.id));
          }

          if (Array.isArray(pushResult.errors)) {
            pushResult.errors.forEach((e: any) => {
              allErrors.push({
                id: e?.id,
                operation: e?.operation,
                error: e?.error || 'Unknown sync error',
              });
              if (e?.id) failedIdsThisCycle.add(e.id);
            });
          }

          batch.forEach(item => {
            if (!succeededIds.has(item.id)) {
              failedIdsThisCycle.add(item.id);
            }
          });

          if (succeededIds.size > 0) {
            totalProcessed += succeededIds.size;
            // CRITICAL: Re-read FRESH queue so items enqueued mid-flight are NEVER wiped
            const latestQueue = db.getSyncQueue();
            const updatedQueue = latestQueue.map(item =>
              succeededIds.has(item.id) ? { ...item, status: 'SYNCED' as const } : item
            );
            db.saveSyncQueue(updatedQueue);

            this.lastSyncedAt = new Date().toISOString();
            localStorage.setItem('omnibiz_last_synced_at', this.lastSyncedAt);
          }
        }

        const failedCount = allErrors.length || failedIdsThisCycle.size;
        return {
          success: failedCount === 0,
          processedCount: totalProcessed,
          failedCount,
          errors: allErrors,
          message:
            failedCount === 0
              ? `Synced ${totalProcessed} record(s) to cloud database.`
              : `Synced ${totalProcessed} record(s), ${failedCount} failed.`,
        };
      } catch (error: any) {
        return {
          success: false,
          processedCount: totalProcessed,
          failedCount: this.getPendingCount(),
          errors: [{ error: error.message || 'Cloud sync failed' }],
          message: `Cloud sync failed: ${error.message || 'Network error'}`,
        };
      } finally {
        SyncService.isSyncing = false;
      }
    })();

    try {
      return await this.pushPromise;
    } finally {
      this.pushPromise = null;
    }
  }

  public static async processSyncQueue(
    currentUser?: User,
    force: boolean = false
  ): Promise<{
    success: boolean;
    processedCount: number;
    failedCount?: number;
    errors?: { id?: string; operation?: string; error: string }[];
    message?: string;
  }> {
    if (!force && !this.shouldSync() && !this.isSyncing) {
      return { success: true, processedCount: 0, failedCount: 0, message: 'Sync skipped - no pending changes' };
    }

    const pushSummary = await this.pushPendingOperations();

    // Pull latest cloud data if push succeeded or forced while online
    try {
      if (pushSummary.processedCount > 0 || this.hasLocalChanges || force) {
        const online = await CloudflareApi.checkConnection();
        if (online) {
          const pullResult = await CloudflareApi.pullSync(this.lastSyncedAt || undefined);
          if (pullResult.success && pullResult.data) {
            this.applyCloudData(pullResult.data);
            this.lastSyncedAt = new Date().toISOString();
            localStorage.setItem('omnibiz_last_synced_at', this.lastSyncedAt);
          }
        }
      }
      this.hasLocalChanges = false;
    } catch (err: any) {
      console.warn('[Sync] Post-push pull warning:', err?.message || err);
    }

    return pushSummary;
  }

  public static async simulateServerSync(): Promise<{ success: boolean; syncedCount: number }> {
    if (SyncService.isSimulatingSync) {
      return { success: false, syncedCount: 0 };
    }

    SyncService.isSimulatingSync = true;
    const queue = db.getSyncQueue();
    const pendingItems = queue.filter(item => item.status === 'PENDING');

    if (pendingItems.length === 0) {
      SyncService.isSimulatingSync = false;
      return { success: true, syncedCount: 0 };
    }

    await new Promise(resolve => setTimeout(resolve, 1200));

    const updatedQueue = queue.map(item => {
      if (item.status === 'PENDING') {
        return { ...item, status: 'SYNCED' as const };
      }
      return item;
    });

    db.saveSyncQueue(updatedQueue);
    SyncService.isSimulatingSync = false;

    return { success: true, syncedCount: pendingItems.length };
  }

  public static clearCompleted(): void {
    const queue = db.getSyncQueue().filter(q => q.status !== 'SYNCED');
    db.saveSyncQueue(queue);
  }

  // ==========================================
  // APPLY CLOUD DATA TO LOCAL DATABASE
  // ==========================================
  public static applyCloudData(cloudData: any): void {
    if (!cloudData) return;

    db.batchUpdate(() => {
      // Pre-group child tables in O(N) instead of O(N^2) .filter() inside loops
      const productImagesByProductId = new Map<string, any[]>();
      if (Array.isArray(cloudData.productImages)) {
        for (const img of cloudData.productImages) {
          const list = productImagesByProductId.get(img.product_id);
          const mapped = {
            imageId: img.image_id,
            productId: img.product_id,
            imageOrder: img.image_order,
            version: img.version,
            dataUrl: img.r2_key,
            thumbnailUrl: img.r2_key,
            filename: img.filename,
            mimeType: img.mime_type,
            fileSize: img.file_size,
            syncStatus: img.sync_status,
            createdAt: img.created_at,
            updatedAt: img.updated_at,
          };
          if (list) list.push(mapped);
          else productImagesByProductId.set(img.product_id, [mapped]);
        }
      }

      const saleItemsBySaleId = new Map<string, any[]>();
      if (Array.isArray(cloudData.saleItems)) {
        for (const item of cloudData.saleItems) {
          const list = saleItemsBySaleId.get(item.sale_id);
          const mapped = {
            id: item.id,
            saleId: item.sale_id,
            shopId: item.shop_id,
            productId: item.product_id,
            productName: item.product_name,
            sku: item.sku,
            unitPrice: item.unit_price,
            purchasePrice: item.purchase_price,
            quantity: item.quantity,
            discount: item.discount,
            total: item.total,
            referencePrice: item.reference_price ?? undefined,
            referenceType: item.reference_type ?? undefined,
          };
          if (list) list.push(mapped);
          else saleItemsBySaleId.set(item.sale_id, [mapped]);
        }
      }

      const purchaseItemsByPurchaseId = new Map<string, any[]>();
      if (Array.isArray(cloudData.purchaseItems)) {
        for (const item of cloudData.purchaseItems) {
          const list = purchaseItemsByPurchaseId.get(item.purchase_id);
          const mapped = {
            id: item.id,
            productId: item.product_id,
            productName: item.product_name,
            quantity: item.quantity,
            unitCost: item.unit_cost,
            total: item.total,
          };
          if (list) list.push(mapped);
          else purchaseItemsByPurchaseId.set(item.purchase_id, [mapped]);
        }
      }

      // Apply shops
      if (cloudData.shops && cloudData.shops.length > 0) {
        const merged = [...db.getShops()];
        const idxMap = new Map<string, number>();
        merged.forEach((s, i) => idxMap.set(s.id, i));

        cloudData.shops.forEach((cloudShop: any) => {
          const shopData = {
            id: cloudShop.id,
            name: cloudShop.name,
            code: cloudShop.code,
            description: cloudShop.description,
            address: cloudShop.address,
            phone: cloudShop.phone,
            status: cloudShop.status,
            color: cloudShop.color,
            createdAt: cloudShop.created_at,
            updatedAt: cloudShop.updated_at,
          };
          const index = idxMap.get(cloudShop.id);
          if (index === undefined) {
            idxMap.set(cloudShop.id, merged.length);
            merged.push(shopData);
          } else {
            merged[index] = { ...merged[index], ...shopData };
          }
        });

        db.saveShops(merged);
      }

      // Apply users
      if (cloudData.users && cloudData.users.length > 0) {
        const mergedUsers = [...db.getUsers()];
        const idxMap = new Map<string, number>();
        mergedUsers.forEach((u, i) => idxMap.set(u.id, i));

        cloudData.users.forEach((cloudUser: any) => {
          let parsedPermissions: any = {};
          try {
            if (cloudUser.permissions) {
              parsedPermissions = typeof cloudUser.permissions === 'string'
                ? JSON.parse(cloudUser.permissions)
                : cloudUser.permissions;
            }
          } catch (e) {
            console.warn('Failed to parse permissions for user:', cloudUser.id, e);
            parsedPermissions = {};
          }

          let parsedShopIds: string[] = [];
          try {
            if (cloudUser.assigned_shop_ids) {
              parsedShopIds = typeof cloudUser.assigned_shop_ids === 'string'
                ? JSON.parse(cloudUser.assigned_shop_ids)
                : cloudUser.assigned_shop_ids;
            }
          } catch (e) {
            console.warn('Failed to parse assigned_shop_ids for user:', cloudUser.id, e);
            parsedShopIds = [];
          }

          const userData = {
            id: cloudUser.id,
            username: cloudUser.username,
            name: cloudUser.name,
            role: cloudUser.role,
            passwordHash: cloudUser.password_hash,
            color: cloudUser.color,
            status: cloudUser.status,
            assignedShopIds: parsedShopIds,
            avatarUrl: cloudUser.avatar_url || cloudUser.avatarUrl || null,
            permissions: parsedPermissions,
            createdAt: cloudUser.created_at,
            updatedAt: cloudUser.updated_at,
          };

          const index = idxMap.get(cloudUser.id);
          if (index === undefined) {
            idxMap.set(cloudUser.id, mergedUsers.length);
            mergedUsers.push(userData);
          } else {
            mergedUsers[index] = { ...mergedUsers[index], ...userData };
          }
        });

        db.saveUsers(mergedUsers);
      }

      // Apply categories
      if (cloudData.categories && cloudData.categories.length > 0) {
        const mergedCats = [...db.getCategories()];
        const idxMap = new Map<string, number>();
        mergedCats.forEach((c, i) => idxMap.set(c.id, i));

        cloudData.categories.forEach((cloudCat: any) => {
          const catData = {
            id: cloudCat.id,
            shopId: cloudCat.shop_id,
            name: cloudCat.name,
            icon: cloudCat.icon,
            color: cloudCat.color,
            status: cloudCat.status,
            createdAt: cloudCat.created_at,
            updatedAt: cloudCat.updated_at,
          };
          const index = idxMap.get(cloudCat.id);
          if (index === undefined) {
            idxMap.set(cloudCat.id, mergedCats.length);
            mergedCats.push(catData);
          } else {
            mergedCats[index] = { ...mergedCats[index], ...catData };
          }
        });

        db.saveCategories(mergedCats);
      }

      // Apply products
      if (cloudData.products && cloudData.products.length > 0) {
        const mergedProducts = [...db.getProducts()];
        const idxMap = new Map<string, number>();
        mergedProducts.forEach((p, i) => idxMap.set(p.id, i));

        cloudData.products.forEach((cloudProduct: any) => {
          const productImages = productImagesByProductId.get(cloudProduct.id) || [];
          const productData = {
            id: cloudProduct.id,
            shopId: cloudProduct.shop_id,
            name: cloudProduct.name,
            sku: cloudProduct.sku,
            barcode: cloudProduct.barcode || '',
            categoryId: cloudProduct.category_id,
            sellingPrice: cloudProduct.selling_price,
            proposedSellingPrice: cloudProduct.proposed_selling_price,
            purchasePrice: cloudProduct.purchase_price,
            currentStock: cloudProduct.current_stock,
            minStock: cloudProduct.min_stock,
            unit: cloudProduct.unit,
            status: cloudProduct.status,
            imageUrl: cloudProduct.image_url,
            images: productImages.length > 0 ? productImages : undefined,
            createdAt: cloudProduct.created_at,
            updatedAt: cloudProduct.updated_at,
          };

          const index = idxMap.get(cloudProduct.id);
          if (index === undefined) {
            idxMap.set(cloudProduct.id, mergedProducts.length);
            mergedProducts.push(productData);
          } else {
            mergedProducts[index] = { ...mergedProducts[index], ...productData };
          }
        });

        db.saveProducts(mergedProducts);
      }

      // Apply sales
      if (cloudData.sales && cloudData.sales.length > 0) {
        const mergedSales = [...db.getSales()];
        const idxMap = new Map<string, number>();
        mergedSales.forEach((s, i) => idxMap.set(s.id, i));

        cloudData.sales.forEach((cloudSale: any) => {
          const saleItems = saleItemsBySaleId.get(cloudSale.id) || [];
          const saleData = {
            id: cloudSale.id,
            receiptNumber: cloudSale.receipt_number,
            shopId: cloudSale.shop_id,
            shopName: cloudSale.shop_name,
            sellerId: cloudSale.seller_id,
            sellerName: cloudSale.seller_name,
            subtotal: cloudSale.subtotal,
            discount: cloudSale.discount,
            tax: cloudSale.tax,
            total: cloudSale.total,
            costOfGoods: cloudSale.cost_of_goods,
            grossProfit: cloudSale.gross_profit,
            paymentMethod: cloudSale.payment_method,
            amountReceived: cloudSale.amount_received,
            change: cloudSale.change,
            status: cloudSale.status,
            voidReason: cloudSale.void_reason ?? undefined,
            voidedAt: cloudSale.voided_at ?? undefined,
            voidedBy: cloudSale.voided_by ?? undefined,
            notes: cloudSale.notes,
            createdAt: cloudSale.created_at,
            items: saleItems,
          };

          const index = idxMap.get(cloudSale.id);
          if (index === undefined) {
            idxMap.set(cloudSale.id, mergedSales.length);
            mergedSales.push(saleData);
          } else {
            mergedSales[index] = { ...mergedSales[index], ...saleData };
          }
        });

        db.saveSales(mergedSales);
      }

      // Apply purchases
      if (cloudData.purchases && cloudData.purchases.length > 0) {
        const mergedPurchases = [...db.getPurchases()];
        const idxMap = new Map<string, number>();
        mergedPurchases.forEach((p, i) => idxMap.set(p.id, i));

        cloudData.purchases.forEach((cloudPurchase: any) => {
          const purchaseItems = purchaseItemsByPurchaseId.get(cloudPurchase.id) || [];
          const purchaseData = {
            id: cloudPurchase.id,
            purchaseNumber: cloudPurchase.purchase_number,
            shopId: cloudPurchase.shop_id,
            shopName: cloudPurchase.shop_name,
            supplierName: cloudPurchase.supplier_name,
            date: cloudPurchase.date,
            totalAmount: cloudPurchase.total_amount,
            paymentStatus: cloudPurchase.payment_status,
            notes: cloudPurchase.notes,
            invoiceNumber: cloudPurchase.invoice_number,
            createdByUserId: cloudPurchase.created_by_user_id,
            createdByName: cloudPurchase.created_by_name,
            createdAt: cloudPurchase.created_at,
            items: purchaseItems,
          };

          const index = idxMap.get(cloudPurchase.id);
          if (index === undefined) {
            idxMap.set(cloudPurchase.id, mergedPurchases.length);
            mergedPurchases.push(purchaseData);
          } else {
            mergedPurchases[index] = { ...mergedPurchases[index], ...purchaseData };
          }
        });

        db.savePurchases(mergedPurchases);
      }

      // Apply expenses
      if (cloudData.expenses && cloudData.expenses.length > 0) {
        const mergedExpenses = [...db.getExpenses()];
        const idxMap = new Map<string, number>();
        mergedExpenses.forEach((e, i) => idxMap.set(e.id, i));

        cloudData.expenses.forEach((cloudExpense: any) => {
          const expenseData = {
            id: cloudExpense.id,
            shopId: cloudExpense.shop_id,
            shopName: cloudExpense.shop_name,
            isCompanyExpense: !!cloudExpense.is_company_expense,
            category: cloudExpense.category,
            description: cloudExpense.description,
            title: cloudExpense.title,
            amount: cloudExpense.amount,
            paymentMethod: cloudExpense.payment_method,
            date: cloudExpense.date,
            reference: cloudExpense.reference,
            notes: cloudExpense.notes,
            createdByUserId: cloudExpense.created_by_user_id,
            createdByName: cloudExpense.created_by_name,
            createdAt: cloudExpense.created_at,
          };

          const index = idxMap.get(cloudExpense.id);
          if (index === undefined) {
            idxMap.set(cloudExpense.id, mergedExpenses.length);
            mergedExpenses.push(expenseData);
          } else {
            mergedExpenses[index] = { ...mergedExpenses[index], ...expenseData };
          }
        });

        db.saveExpenses(mergedExpenses);
      }

      // Apply debts
      if (cloudData.debts && cloudData.debts.length > 0) {
        const mergedDebts = [...db.getDebts()];
        const idxMap = new Map<string, number>();
        mergedDebts.forEach((d, i) => idxMap.set(d.id, i));

        // Load local fallback caches so D1 stays authoritative when new columns exist
        let frozenCache: Record<string, { frozenAt: string; frozenBy?: string }> = {};
        let customerAutoCache: Record<string, any> = {};
        let frozenCacheTouched = false;
        let customerAutoCacheTouched = false;
        try {
          const rawF = localStorage.getItem('diocres_frozen_debts_v1');
          if (rawF) frozenCache = JSON.parse(rawF);
          const rawA = localStorage.getItem('diocres_debt_customer_auto_notify_v1');
          if (rawA) customerAutoCache = JSON.parse(rawA);
        } catch {
          /* ignore */
        }

        const pendingDebtIds = new Set(
          db
            .getSyncQueue()
            .filter(q => q.status === 'PENDING' && q.entityType === 'DEBT' && q.entityId)
            .map(q => q.entityId)
        );

        cloudData.debts.forEach((cloudDebt: any) => {
          if (pendingDebtIds.has(cloudDebt.id)) {
            return;
          }
          const hasFrozenCol = Object.prototype.hasOwnProperty.call(cloudDebt, 'is_frozen');
          const hasAutoCol = Object.prototype.hasOwnProperty.call(cloudDebt, 'auto_notify_frequency');
          const hasSenderCol = Object.prototype.hasOwnProperty.call(cloudDebt, 'preferred_sender');
          const hasLastReminderCol = Object.prototype.hasOwnProperty.call(cloudDebt, 'last_reminder_sent_at');

          const debtData: any = {
            id: cloudDebt.id,
            type: cloudDebt.type,
            debtorName: cloudDebt.debtor_name,
            productDescription: cloudDebt.product_description,
            amount: cloudDebt.amount,
            paidAmount: cloudDebt.paid_amount,
            remainingAmount: cloudDebt.remaining_amount,
            payments: [],
            dueDate: cloudDebt.due_date,
            contact: cloudDebt.contact,
            notes: cloudDebt.notes,
            status: cloudDebt.status,
            paidAt: cloudDebt.paid_at,
            paidByUserId: cloudDebt.paid_by_user_id,
            paidByName: cloudDebt.paid_by_name,
            paymentNotes: cloudDebt.payment_notes,
            createdByUserId: cloudDebt.created_by_user_id,
            createdByName: cloudDebt.created_by_name,
            shopId: cloudDebt.shop_id,
            createdAt: cloudDebt.created_at,
            updatedAt: cloudDebt.updated_at,
          };

          if (hasFrozenCol) {
            const frozenBool = Boolean(cloudDebt.is_frozen);
            debtData.isFrozen = frozenBool;
            debtData.frozenAt = cloudDebt.frozen_at || undefined;
            debtData.frozenBy = cloudDebt.frozen_by || undefined;
            frozenCacheTouched = true;
            if (frozenBool) {
              frozenCache[cloudDebt.id] = {
                frozenAt: cloudDebt.frozen_at || cloudDebt.updated_at || new Date().toISOString(),
                frozenBy: cloudDebt.frozen_by || undefined,
              };
            } else {
              delete frozenCache[cloudDebt.id];
            }
          }

          if (hasAutoCol) {
            debtData.autoNotifyFrequency = cloudDebt.auto_notify_frequency || undefined;
            customerAutoCacheTouched = true;
            if (cloudDebt.auto_notify_frequency) {
              customerAutoCache[cloudDebt.id] = cloudDebt.auto_notify_frequency;
            } else {
              delete customerAutoCache[cloudDebt.id];
            }
          }

          if (hasSenderCol && cloudDebt.preferred_sender) {
            debtData.preferredSender = cloudDebt.preferred_sender;
          }

          if (hasLastReminderCol && cloudDebt.last_reminder_sent_at) {
            debtData.lastReminderSentAt = cloudDebt.last_reminder_sent_at;
          }

          const index = idxMap.get(cloudDebt.id);
          if (index === undefined) {
            idxMap.set(cloudDebt.id, mergedDebts.length);
            mergedDebts.push(debtData);
          } else {
            mergedDebts[index] = {
              ...mergedDebts[index],
              ...debtData,
              payments: mergedDebts[index].payments?.length ? mergedDebts[index].payments : debtData.payments,
            };
          }
        });

        try {
          if (frozenCacheTouched) {
            localStorage.setItem('diocres_frozen_debts_v1', JSON.stringify(frozenCache));
          }
          if (customerAutoCacheTouched) {
            localStorage.setItem(
              'diocres_debt_customer_auto_notify_v1',
              JSON.stringify(customerAutoCache)
            );
          }
        } catch {
          /* ignore */
        }

        db.saveDebts(mergedDebts);
      }

      // Apply movements
      if (cloudData.movements && cloudData.movements.length > 0) {
        const mergedMovements = [...db.getMovements()];
        const idxMap = new Map<string, number>();
        mergedMovements.forEach((m, i) => idxMap.set(m.id, i));

        cloudData.movements.forEach((cloudMovement: any) => {
          const movementData = {
            id: cloudMovement.id,
            shopId: cloudMovement.shop_id,
            shopName: cloudMovement.shop_name,
            productId: cloudMovement.product_id,
            productName: cloudMovement.product_name,
            previousQty: cloudMovement.previous_qty,
            changeQty: cloudMovement.change_qty,
            newQty: cloudMovement.new_qty,
            type: cloudMovement.type,
            reason: cloudMovement.reason,
            costValue: cloudMovement.cost_value,
            referenceId: cloudMovement.reference_id,
            userId: cloudMovement.user_id,
            userName: cloudMovement.user_name,
            createdAt: cloudMovement.created_at,
          };

          const index = idxMap.get(cloudMovement.id);
          if (index === undefined) {
            idxMap.set(cloudMovement.id, mergedMovements.length);
            mergedMovements.push(movementData);
          } else {
            mergedMovements[index] = { ...mergedMovements[index], ...movementData };
          }
        });

        db.saveMovements(mergedMovements);
      }

      // Apply sale edit requests
      if (cloudData.saleEditRequests && cloudData.saleEditRequests.length > 0) {
        const mergedRequests = [...db.getSaleEditRequests()];
        const idxMap = new Map<string, number>();
        mergedRequests.forEach((r, i) => idxMap.set(r.id, i));

        cloudData.saleEditRequests.forEach((cloudRequest: any) => {
          const emptyValues = {
            items: [],
            total: 0,
            subtotal: 0,
            grossProfit: 0,
            costOfGoods: 0,
            amountReceived: 0,
            change: 0,
          };
          let parsedOriginalValues = { ...emptyValues };
          let parsedNewValues = { ...emptyValues };

          try {
            const rawOrig = typeof cloudRequest.original_values === 'string'
              ? JSON.parse(cloudRequest.original_values)
              : cloudRequest.original_values;
            if (rawOrig && typeof rawOrig === 'object') {
              parsedOriginalValues = { ...emptyValues, ...rawOrig };
            }
          } catch (e) {
            console.warn('Failed to parse original_values:', e);
          }

          try {
            const rawNew = typeof cloudRequest.new_values === 'string'
              ? JSON.parse(cloudRequest.new_values)
              : cloudRequest.new_values;
            if (rawNew && typeof rawNew === 'object') {
              parsedNewValues = { ...emptyValues, ...rawNew };
            }
          } catch (e) {
            console.warn('Failed to parse new_values:', e);
          }

          const requestData = {
            id: cloudRequest.id,
            saleId: cloudRequest.sale_id,
            requestedByUserId: cloudRequest.requested_by_user_id,
            requestedByName: cloudRequest.requested_by_name,
            originalValues: parsedOriginalValues,
            newValues: parsedNewValues,
            reason: cloudRequest.reason,
            status: cloudRequest.status,
            reviewedByUserId: cloudRequest.reviewed_by_user_id,
            reviewedByName: cloudRequest.reviewed_by_name,
            reviewNote: cloudRequest.review_note,
            createdAt: cloudRequest.created_at,
            reviewedAt: cloudRequest.reviewed_at,
          };

          const index = idxMap.get(cloudRequest.id);
          if (index === undefined) {
            idxMap.set(cloudRequest.id, mergedRequests.length);
            mergedRequests.push(requestData);
          } else {
            mergedRequests[index] = { ...mergedRequests[index], ...requestData };
          }
        });

        db.saveSaleEditRequests(mergedRequests);
      }

      // Apply settings
      const hasPendingSettings = db
        .getSyncQueue()
        .some(q => q.status === 'PENDING' && q.entityType === 'SETTINGS');
      if (cloudData.settings && !hasPendingSettings) {
        const localSettings = db.getSettings();
        const mergedSettings = { ...localSettings };

        if (cloudData.settings.business_name) mergedSettings.businessName = cloudData.settings.business_name;
        if (cloudData.settings.tagline) mergedSettings.tagline = cloudData.settings.tagline;
        if (cloudData.settings.address) mergedSettings.address = cloudData.settings.address;
        if (cloudData.settings.phone) mergedSettings.phone = cloudData.settings.phone;
        if (cloudData.settings.email) mergedSettings.email = cloudData.settings.email;
        if (cloudData.settings.currency_symbol) mergedSettings.currencySymbol = cloudData.settings.currency_symbol;
        if (cloudData.settings.currency_code) mergedSettings.currencyCode = cloudData.settings.currency_code;
        if (cloudData.settings.tax_rate_percent !== undefined) mergedSettings.taxRatePercent = cloudData.settings.tax_rate_percent;
        if (cloudData.settings.enable_tax !== undefined) mergedSettings.enableTax = !!cloudData.settings.enable_tax;
        if (cloudData.settings.receipt_header_note) mergedSettings.receiptHeaderNote = cloudData.settings.receipt_header_note;
        if (cloudData.settings.receipt_footer_note) mergedSettings.receiptFooterNote = cloudData.settings.receipt_footer_note;
        if (cloudData.settings.debt_auto_notify_frequency) {
          mergedSettings.debtAutoNotifyFrequency = cloudData.settings.debt_auto_notify_frequency;
        }
        if (cloudData.settings.debt_auto_notify_sender) {
          mergedSettings.debtAutoNotifySender = cloudData.settings.debt_auto_notify_sender;
        }
        if (cloudData.settings.debt_auto_notify_last_run_at) {
          mergedSettings.debtAutoNotifyLastRunAt = cloudData.settings.debt_auto_notify_last_run_at;
        }

        if (
          cloudData.settings.debt_auto_notify_frequency ||
          cloudData.settings.debt_auto_notify_sender
        ) {
          try {
            const raw = localStorage.getItem('diocres_debt_auto_notify_settings_v1');
            const prev = raw ? JSON.parse(raw) : {};
            localStorage.setItem(
              'diocres_debt_auto_notify_settings_v1',
              JSON.stringify({
                ...prev,
                frequency:
                  cloudData.settings.debt_auto_notify_frequency || prev.frequency || 'OFF',
                defaultSender:
                  cloudData.settings.debt_auto_notify_sender || prev.defaultSender || 'DIOCRES LTD',
                lastRunAt:
                  cloudData.settings.debt_auto_notify_last_run_at || prev.lastRunAt,
              })
            );
          } catch {
            /* ignore */
          }
        }

        db.saveSettings(mergedSettings);
      }

      // Apply product audit logs (so Admin sees all product edits/deletes made by any seller)
      if (cloudData.auditLogs && Array.isArray(cloudData.auditLogs) && cloudData.auditLogs.length > 0) {
        const existingLogs = db.getAuditLogs();
        const byId = new Map<string, any>();
        existingLogs.forEach(l => byId.set(l.id, l));

        cloudData.auditLogs.forEach((row: any) => {
          if (!row?.id) return;
          const mapped = {
            id: row.id,
            userId: row.user_id || row.userId || 'unknown',
            userName: row.user_name || row.userName || 'Unknown',
            action: row.action,
            details: row.details || '',
            entityType: row.entity_type || row.entityType || 'PRODUCT',
            entityId: row.entity_id || row.entityId,
            shopId: row.shop_id || row.shopId,
            timestamp: row.timestamp || row.created_at || new Date().toISOString(),
          };
          const prev = byId.get(mapped.id);
          byId.set(mapped.id, prev ? { ...prev, ...mapped, shopId: prev.shopId || mapped.shopId } : mapped);
        });

        const mergedLogs = Array.from(byId.values()).sort(
          (a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime()
        );
        db.saveAuditLogs(mergedLogs);
      }
    });
  }
}
