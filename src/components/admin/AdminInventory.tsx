import React, { useState, useMemo, useEffect, useRef } from 'react';
import {
  Boxes,
  AlertTriangle,
  PackageX,
  DollarSign,
  ArrowUpDown,
  History,
  X,
  Search,
  FileDown,
  Calendar,
  Store,
  ChevronDown,
  ChevronRight,
  Loader2,
  RefreshCw,
} from 'lucide-react';
import { useApp } from '../../context/AppContext';
import { InventoryService } from '../../services/inventoryService';
import { downloadLowStockPdf, downloadStockLossPdf } from '../../services/pdfService';
import { formatCurrency, formatDateTime } from '../../utils/formatters';
import { Product } from '../../types';
import { ProductThumbnail } from '../common/ProductThumbnail';
import { ProductImageViewerModal } from '../common/ProductImageViewerModal';

const PAGE_SIZE = 10;

export const AdminInventory: React.FC = () => {
  const { currentUser, dbState, addToast, selectedShopId, setSelectedShopId, triggerSync } = useApp();
  const [activeTab, setActiveTabState] = useState<'stock' | 'movements' | 'losses'>('stock');
  const [searchQuery, setSearchQuery] = useState('');
  const [movementTypeFilter, setMovementTypeFilter] = useState('ALL');
  const [viewingProduct, setViewingProduct] = useState<Product | null>(null);
  const [isViewerOpen, setIsViewerOpen] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const hasAutoSyncedRef = useRef(false);

  // Collapse state per shop
  const [collapsedShops, setCollapsedShops] = useState<Set<string>>(new Set());

  // Pagination state per shop
  const [visibleCounts, setVisibleCounts] = useState<Record<string, number>>({});
  const [loadingShops, setLoadingShops] = useState<Set<string>>(new Set());

  // Low stock filter toggle
  const [showLowStockOnly, setShowLowStockOnly] = useState(false);

  // Loss report filters
  const [lossPeriod, setLossPeriod] = useState<'today' | 'week' | 'month' | 'all'>('month');
  const [lossTypeFilter, setLossTypeFilter] = useState('ALL');

  // PDF Download loading states
  const [isDownloadingLowStockPdf, setIsDownloadingLowStockPdf] = useState(false);
  const [isDownloadingLossPdf, setIsDownloadingLossPdf] = useState(false);

  // Stock Adjustment Modal
  const [isAdjustModalOpen, setIsAdjustModalOpen] = useState(false);
  const [selectedProductId, setSelectedProductId] = useState('');
  const [adjustmentCategory, setAdjustmentCategory] = useState<'DAMAGED' | 'BROKEN' | 'EXPIRED' | 'LOST' | 'CORRECTION' | 'RESTOCK'>('DAMAGED');
  const [adjustmentType, setAdjustmentType] = useState<'IN' | 'OUT' | 'SET'>('OUT');
  const [quantityInput, setQuantityInput] = useState('0');
  const [reasonInput, setReasonInput] = useState('');
  const [modalError, setModalError] = useState('');

  const isAdmin = currentUser?.role === 'ADMIN';
  const assignedShopIds = currentUser?.assignedShopIds || [];
  const settings = dbState.settings;
  const shops = isAdmin
    ? dbState.shops || []
    : (dbState.shops || []).filter(s => assignedShopIds.includes(s.id));
  const allProducts = isAdmin
    ? dbState.products || []
    : (dbState.products || []).filter(p => assignedShopIds.includes(p.shopId));

  // Auto-pull live data once if inventory is opened while local products are still empty
  useEffect(() => {
    if (allProducts.length === 0 && !hasAutoSyncedRef.current) {
      hasAutoSyncedRef.current = true;
      setIsRefreshing(true);
      Promise.resolve(triggerSync()).finally(() => setIsRefreshing(false));
    }
  }, [allProducts.length, triggerSync]);

  const getProductShopId = (p: Product): string =>
    p.shopId || (p as unknown as { shop_id?: string }).shop_id || '';

  // Resolve effective shop filter safely (if an admin has a stale shopId, fall back to ALL so products always display)
  const effectiveShopId = useMemo(() => {
    if (!selectedShopId || selectedShopId === 'ALL') return 'ALL';
    if (shops.length > 0 && !shops.some(s => s.id === selectedShopId)) {
      return currentUser?.role === 'ADMIN' ? 'ALL' : selectedShopId;
    }
    return selectedShopId;
  }, [selectedShopId, shops, currentUser?.role]);

  const valuation = useMemo(
    () => InventoryService.getInventoryValuation(effectiveShopId, currentUser || undefined),
    [dbState.products, effectiveShopId, currentUser]
  );

  const allMovements = useMemo(
    () =>
      InventoryService.getMovementHistory(
        {
          shopId: effectiveShopId === 'ALL' ? undefined : effectiveShopId,
          search: searchQuery,
        },
        currentUser || undefined
      ),
    [dbState.movements, effectiveShopId, searchQuery, currentUser]
  );

  const movements = useMemo(
    () =>
      allMovements.filter(m => {
        if (movementTypeFilter === 'ALL') return true;
        return m.type === movementTypeFilter;
      }),
    [allMovements, movementTypeFilter]
  );

  const products = useMemo(() => {
    const q = searchQuery.toLowerCase().trim();
    return allProducts.filter(p => {
      const pShopId = getProductShopId(p);
      const matchesShop = effectiveShopId === 'ALL' || pShopId === effectiveShopId;
      const matchesSearch =
        !q ||
        (p.name || '').toLowerCase().includes(q) ||
        (p.sku || '').toLowerCase().includes(q);
      const matchesLowFilter = !showLowStockOnly || (p.currentStock ?? 0) <= (p.minStock ?? 0);
      return matchesShop && matchesSearch && matchesLowFilter;
    });
  }, [allProducts, effectiveShopId, searchQuery, showLowStockOnly]);

  // Group products by shop
  const groupedByShop = useMemo(
    () =>
      shops
        .map(shop => ({
          shop,
          products: products.filter(p => getProductShopId(p) === shop.id),
        }))
        .filter(group => group.products.length > 0),
    [shops, products]
  );

  const productsWithNoShop = useMemo(
    () => products.filter(p => !shops.some(s => s.id === getProductShopId(p))),
    [products, shops]
  );

  // Global low stock products (across all shops)
  const allLowStockProducts = useMemo(
    () =>
      allProducts.filter(
        p => (p.status ?? 'ACTIVE') === 'ACTIVE' && (p.currentStock ?? 0) <= (p.minStock ?? 0)
      ),
    [allProducts]
  );

  const lossMovements = useMemo(
    () =>
      (dbState.movements || []).filter(m =>
        ['DAMAGED', 'BROKEN', 'EXPIRED', 'LOST'].includes(m.type)
      ),
    [dbState.movements]
  );

  const filteredLosses = useMemo(() => {
    const now = new Date();
    return lossMovements.filter(m => {
      const date = new Date(m.createdAt);

      if (lossPeriod === 'today') {
        if (date.toDateString() !== now.toDateString()) return false;
      } else if (lossPeriod === 'week') {
        const weekAgo = new Date(now.getTime() - 7 * 86400000);
        if (date < weekAgo) return false;
      } else if (lossPeriod === 'month') {
        if (date.getMonth() !== now.getMonth() || date.getFullYear() !== now.getFullYear()) return false;
      }

      if (lossTypeFilter !== 'ALL' && m.type !== lossTypeFilter) return false;
      return true;
    });
  }, [lossMovements, lossPeriod, lossTypeFilter]);

  const totalLossValue = useMemo(
    () => filteredLosses.reduce((sum, m) => sum + (m.costValue || 0), 0),
    [filteredLosses]
  );
  const totalLossUnits = useMemo(
    () => filteredLosses.reduce((sum, m) => sum + Math.abs(m.changeQty || 0), 0),
    [filteredLosses]
  );

  if (!currentUser) return null;
  if (currentUser.role !== 'ADMIN' && !currentUser.permissions?.canManageInventory) return null;

  const toggleShopCollapse = (shopId: string) => {
    setCollapsedShops(prev => {
      const next = new Set(prev);
      if (next.has(shopId)) next.delete(shopId);
      else next.add(shopId);
      return next;
    });
  };

  // ==============================
  // PAGINATION HELPERS
  // ==============================
  const getVisibleCount = (shopId: string): number => {
    return visibleCounts[shopId] ?? PAGE_SIZE;
  };

  const handleSeeMore = (shopId: string) => {
    setLoadingShops(prev => new Set(prev).add(shopId));
    setTimeout(() => {
      setVisibleCounts(prev => ({
        ...prev,
        [shopId]: (prev[shopId] ?? PAGE_SIZE) + PAGE_SIZE,
      }));
      setLoadingShops(prev => {
        const next = new Set(prev);
        next.delete(shopId);
        return next;
      });
    }, 300);
  };

  const handleSeeLess = (shopId: string) => {
    setVisibleCounts(prev => ({
      ...prev,
      [shopId]: PAGE_SIZE,
    }));
  };

  const selectedProduct = allProducts.find(p => p.id === selectedProductId);
  const inputQty = parseInt(quantityInput, 10) || 0;
  const calculatedLossValue = selectedProduct ? inputQty * (selectedProduct.purchasePrice || 0) : 0;

  const handleAdjustStock = (e: React.FormEvent) => {
    e.preventDefault();
    setModalError('');

    const targetProduct = allProducts.find(p => p.id === selectedProductId);
    if (!targetProduct) {
      setModalError('Please select a valid product.');
      return;
    }

    const qty = parseInt(quantityInput, 10) || 0;
    if (qty <= 0) {
      setModalError('Quantity must be greater than 0.');
      return;
    }

    let delta = 0;
    if (adjustmentType === 'IN') delta = qty;
    else if (adjustmentType === 'OUT') delta = -qty;
    else if (adjustmentType === 'SET') delta = qty - targetProduct.currentStock;

    const finalReason = reasonInput.trim()
      ? `[${adjustmentCategory}] ${reasonInput.trim()}`
      : `[${adjustmentCategory}] Stock adjustment`;

    const res = InventoryService.adjustStock(
      selectedProductId,
      targetProduct.currentStock + delta,
      finalReason,
      currentUser,
      adjustmentCategory
    );

    if (res.success) {
      addToast({
        type: 'success',
        title: 'Stock Adjustment Logged',
        description: `Inventory for '${targetProduct.name}' updated (${delta > 0 ? '+' : ''}${delta} ${targetProduct.unit}).`,
      });
      setIsAdjustModalOpen(false);
      setSelectedProductId('');
      setReasonInput('');
      setQuantityInput('0');
    } else {
      setModalError(res.error || 'Failed to adjust stock.');
    }
  };

  // ==============================
  // DOWNLOAD LOW STOCK PDF
  // ==============================
  const handleDownloadLowStockPdf = async () => {
    setIsDownloadingLowStockPdf(true);
    try {
      const result = await downloadLowStockPdf({
        shops,
        lowStockProducts: allLowStockProducts,
        settings,
      });

      addToast({
        type: result.success ? 'success' : 'error',
        title: result.success ? 'Low Stock PDF Downloaded' : 'PDF Download Failed',
        description: result.success
          ? result.openError
            ? `Saved to ${result.path}. (${result.openError})`
            : `Saved to ${result.path} and opened.`
          : result.error || 'Could not generate low stock PDF.',
      });
    } finally {
      setIsDownloadingLowStockPdf(false);
    }
  };

  // ==============================
  // DOWNLOAD STOCK LOSS PDF
  // ==============================
  const handleDownloadLossPdf = async () => {
    setIsDownloadingLossPdf(true);
    try {
      const result = await downloadStockLossPdf({
        losses: filteredLosses,
        period: lossPeriod,
        totalLossValue,
        totalLossUnits,
        settings,
      });

      addToast({
        type: result.success ? 'success' : 'error',
        title: result.success ? 'Loss Report PDF Downloaded' : 'PDF Download Failed',
        description: result.success
          ? result.openError
            ? `Saved to ${result.path}. (${result.openError})`
            : `Saved to ${result.path} and opened.`
          : result.error || 'Could not generate stock loss PDF.',
      });
    } finally {
      setIsDownloadingLossPdf(false);
    }
  };

  // ==============================
  // SHARED: RENDER PRODUCT TABLE ROW (PC / DESKTOP)
  // ==============================
  const renderStockRow = (p: Product) => {
    const stock = p.currentStock ?? 0;
    const minStock = p.minStock ?? 0;
    const purchasePrice = p.purchasePrice ?? 0;
    const sellingPrice = p.sellingPrice ?? 0;
    const isLow = stock <= minStock;
    const isOut = stock <= 0;

    return (
      <tr key={p.id} className="hover:bg-slate-850/60 transition">
        <td className="py-3 px-4 font-mono text-slate-400">{p.sku || '-'}</td>
        <td className="py-3 px-4 font-semibold text-white">
          <div className="flex items-center gap-2.5">
            <ProductThumbnail product={p} size="sm" onClick={() => { setViewingProduct(p); setIsViewerOpen(true); }} />
            <span className="truncate">{p.name}</span>
          </div>
        </td>
        <td className="py-3 px-4 text-center">
          <span className={`font-mono font-bold px-2 py-0.5 rounded text-[11px] ${
            isOut ? 'bg-rose-500/20 text-rose-400 border border-rose-500/30'
            : isLow ? 'bg-amber-500/20 text-amber-300 border border-amber-500/30'
            : 'bg-emerald-500/15 text-emerald-300'
          }`}>
            {stock} {p.unit}
          </span>
        </td>
        <td className="py-3 px-4 text-center font-mono text-slate-400">{minStock} {p.unit}</td>
        <td className="py-3 px-4 text-right font-mono text-slate-400">{formatCurrency(purchasePrice, settings.currencySymbol)}</td>
        <td className="py-3 px-4 text-right font-mono text-purple-300 font-medium">{formatCurrency(stock * purchasePrice, settings.currencySymbol)}</td>
        <td className="py-3 px-4 text-right font-mono text-emerald-400 font-bold">{formatCurrency(stock * sellingPrice, settings.currencySymbol)}</td>
        <td className="py-3 px-4 text-right">
          <button
            onClick={() => { setSelectedProductId(p.id); setQuantityInput('0'); setAdjustmentType('OUT'); setIsAdjustModalOpen(true); }}
            className="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 text-[11px] font-medium transition"
          >
            Adjust
          </button>
        </td>
      </tr>
    );
  };

  return (
    <div id="admin-inventory-view" className="flex-1 p-6 bg-slate-950 text-slate-100 overflow-y-auto">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4 mb-6 pb-4 border-b border-slate-800">
        <div>
          <h2 className="text-lg sm:text-xl font-bold text-white tracking-tight">Inventory & Stock Control</h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Monitor real-time warehouse stock, track losses, and perform stock adjustments
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
          <button
            onClick={handleDownloadLowStockPdf}
            disabled={isDownloadingLowStockPdf}
            className="flex-1 sm:flex-none flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-amber-600 hover:bg-amber-500 active:bg-amber-700 text-white font-semibold text-xs shadow-lg transition disabled:opacity-50"
            title="Download PDF list of all low-stock products across every shop"
          >
            {isDownloadingLowStockPdf ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <FileDown className="w-4 h-4" />
            )}
            <span>{isDownloadingLowStockPdf ? 'Generating PDF...' : 'Download Low Stock PDF'}</span>
            {allLowStockProducts.length > 0 && (
              <span className="px-1.5 py-0.5 rounded-full bg-white/20 text-[10px] font-bold">
                {allLowStockProducts.length}
              </span>
            )}
          </button>

          <button
            id="stock-adjust-btn"
            onClick={() => {
              setSelectedProductId(products[0]?.id || allProducts[0]?.id || '');
              setQuantityInput('0');
              setAdjustmentType('OUT');
              setAdjustmentCategory('DAMAGED');
              setIsAdjustModalOpen(true);
            }}
            className="flex-1 sm:flex-none flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 active:bg-blue-700 text-white font-semibold text-xs shadow-lg transition"
          >
            <ArrowUpDown className="w-4 h-4" />
            <span>Manual Stock Adjustment</span>
          </button>
        </div>
      </div>

      {/* Valuation & Stock Metrics */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
        <div className="p-4 bg-slate-900 border border-slate-800 rounded-xl">
          <div className="flex items-center justify-between text-slate-400 mb-2">
            <span className="text-xs font-semibold uppercase tracking-wider">Total SKUs</span>
            <Boxes className="w-4 h-4 text-blue-400" />
          </div>
          <div className="text-2xl font-bold text-white font-mono">{valuation.totalProducts}</div>
          <p className="text-[11px] text-slate-400 mt-1">{valuation.totalUnitsInStock} total units in stock</p>
        </div>

        <div className="p-4 bg-slate-900 border border-slate-800 rounded-xl">
          <div className="flex items-center justify-between text-slate-400 mb-2">
            <span className="text-xs font-semibold uppercase tracking-wider">Low / Out of Stock</span>
            <AlertTriangle className="w-4 h-4 text-amber-400" />
          </div>
          <div className="text-2xl font-bold text-amber-300 font-mono">
            {valuation.lowStockCount}{' '}
            <span className="text-sm font-normal text-rose-400">({valuation.outOfStockCount} zero)</span>
          </div>
          <p className="text-[11px] text-slate-400 mt-1">Requires procurement restock</p>
        </div>

        <div className="p-4 bg-slate-900 border border-slate-800 rounded-xl">
          <div className="flex items-center justify-between text-slate-400 mb-2">
            <span className="text-xs font-semibold uppercase tracking-wider">Stock Valuation (Cost)</span>
            <DollarSign className="w-4 h-4 text-purple-400" />
          </div>
          <div className="text-2xl font-bold text-purple-300 font-mono">
            {formatCurrency(valuation.totalCostValue, settings.currencySymbol)}
          </div>
          <p className="text-[11px] text-slate-400 mt-1">Total invested capital at purchase</p>
        </div>

        <div className="p-4 bg-slate-900 border border-slate-800 rounded-xl">
          <div className="flex items-center justify-between text-slate-400 mb-2">
            <span className="text-xs font-semibold uppercase tracking-wider">Retail Valuation</span>
            <DollarSign className="w-4 h-4 text-emerald-400" />
          </div>
          <div className="text-2xl font-bold text-emerald-400 font-mono">
            {formatCurrency(valuation.totalRetailValue, settings.currencySymbol)}
          </div>
          <p className="text-[11px] text-emerald-400/80 mt-1">
            Potential margin: +{formatCurrency(valuation.potentialProfit, settings.currencySymbol)}
          </p>
        </div>
      </div>

      {/* Sub-view Switcher Tabs */}
      <div className="flex items-center gap-2 mb-5 border-b border-slate-800 pb-2">
        <button
          onClick={() => setActiveTabState('stock')}
          className={`flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-semibold transition ${
            activeTab === 'stock' ? 'bg-blue-600 text-white shadow-sm' : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          <Boxes className="w-4 h-4" />
          <span>Live Stock Table</span>
        </button>

        <button
          onClick={() => setActiveTabState('movements')}
          className={`flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-semibold transition ${
            activeTab === 'movements' ? 'bg-blue-600 text-white shadow-sm' : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          <History className="w-4 h-4" />
          <span>Movement Log ({movements.length})</span>
        </button>

        <button
          onClick={() => setActiveTabState('losses')}
          className={`flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-semibold transition ${
            activeTab === 'losses' ? 'bg-blue-600 text-white shadow-sm' : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          <PackageX className="w-4 h-4" />
          <span>Loss Report ({lossMovements.length})</span>
        </button>
      </div>

      {/* Tab 1: Live Stock Table (Grouped by Shop) */}
      {activeTab === 'stock' && (
        <div className="space-y-4">
          {/* Filter Bar */}
          <div className="flex flex-wrap items-center gap-3">
            <div className="relative flex-1 min-w-[200px] max-w-md">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
              <input
                type="text"
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
                placeholder="Search product stock..."
                className="w-full bg-slate-900 border border-slate-800 rounded-lg pl-9 pr-3 py-2 text-xs text-white placeholder-slate-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
              />
            </div>

            {currentUser.role === 'ADMIN' && shops.length > 0 && (
              <select
                value={effectiveShopId}
                onChange={e => setSelectedShopId(e.target.value)}
                className="bg-slate-900 border border-slate-800 rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:ring-1 focus:ring-blue-500"
              >
                <option value="ALL">All Shops ({allProducts.length})</option>
                {shops.map(s => {
                  const count = allProducts.filter(p => getProductShopId(p) === s.id).length;
                  return (
                    <option key={s.id} value={s.id}>
                      {s.name} ({count})
                    </option>
                  );
                })}
              </select>
            )}

            <button
              onClick={() => setShowLowStockOnly(!showLowStockOnly)}
              className={`flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold border transition ${
                showLowStockOnly
                  ? 'bg-amber-600 text-white border-amber-500'
                  : 'bg-slate-900 text-slate-300 border-slate-800 hover:bg-slate-800'
              }`}
            >
              <AlertTriangle className="w-3.5 h-3.5" />
              <span>Low Stock Only</span>
              {allLowStockProducts.length > 0 && (
                <span className={`px-1.5 py-0.5 rounded-full text-[10px] font-bold ${
                  showLowStockOnly ? 'bg-white/20' : 'bg-amber-500/20 text-amber-300'
                }`}>
                  {allLowStockProducts.length}
                </span>
              )}
            </button>
          </div>

          {/* Grouped by Shop */}
          {products.length === 0 ? (
            <div className="bg-slate-900 border border-slate-800 rounded-xl py-16 text-center text-slate-500 space-y-3">
              {isRefreshing ? (
                <>
                  <Loader2 className="w-8 h-8 mx-auto animate-spin text-blue-400" />
                  <p className="text-sm text-slate-300">Loading live products from cloud...</p>
                </>
              ) : (
                <>
                  <Boxes className="w-10 h-10 mx-auto opacity-40" />
                  <p className="text-sm">
                    {allProducts.length === 0
                      ? 'No products loaded yet.'
                      : effectiveShopId !== 'ALL'
                      ? 'No products found for the selected shop.'
                      : showLowStockOnly
                      ? 'No low stock items match your search.'
                      : 'No products match your search.'}
                  </p>
                  <div className="flex items-center justify-center gap-2 pt-1">
                    {effectiveShopId !== 'ALL' && currentUser.role === 'ADMIN' && allProducts.length > 0 && (
                      <button
                        onClick={() => setSelectedShopId('ALL')}
                        className="px-3.5 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold transition"
                      >
                        Show All Shops ({allProducts.length} Products)
                      </button>
                    )}
                    {allProducts.length === 0 && (
                      <button
                        onClick={() => {
                          setIsRefreshing(true);
                          Promise.resolve(triggerSync()).finally(() => setIsRefreshing(false));
                        }}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold transition"
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                        <span>Sync Live Products</span>
                      </button>
                    )}
                  </div>
                </>
              )}
            </div>
          ) : (
            <div className="space-y-5">
              {groupedByShop.map(({ shop, products: shopProducts }) => {
                const isCollapsed = collapsedShops.has(shop.id);
                const shopLowStock = shopProducts.filter(
                  p => p.status === 'ACTIVE' && p.currentStock <= p.minStock
                ).length;
                const shopValue = shopProducts.reduce(
                  (sum, p) => sum + p.currentStock * p.purchasePrice,
                  0
                );

                // Pagination
                const visibleCount = getVisibleCount(shop.id);
                const visibleProducts = shopProducts.slice(0, visibleCount);
                const hasMore = shopProducts.length > visibleCount;
                const remaining = shopProducts.length - visibleCount;
                const isLoading = loadingShops.has(shop.id);

                return (
                  <div
                    key={shop.id}
                    className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden shadow-lg"
                  >
                    {/* Shop Header */}
                    <button
                      onClick={() => toggleShopCollapse(shop.id)}
                      className="w-full flex items-center justify-between gap-3 px-5 py-4 bg-slate-900/80 hover:bg-slate-800/60 active:bg-slate-800 transition border-b border-slate-800"
                    >
                      <div className="flex items-center gap-3 min-w-0 flex-1">
                        <div className="w-10 h-10 rounded-xl bg-blue-500/10 border border-blue-500/20 text-blue-400 flex items-center justify-center shrink-0">
                          <Store className="w-5 h-5" />
                        </div>
                        <div className="min-w-0 text-left">
                          <div className="flex items-center gap-2 flex-wrap">
                            <h3 className="text-base font-bold text-white truncate">
                              {shop.name}
                            </h3>
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-800 text-slate-300 border border-slate-700">
                              {shop.code || 'UNIT'}
                            </span>
                          </div>
                          <p className="text-xs text-slate-400 mt-0.5">
                            {shopProducts.length}{' '}
                            {shopProducts.length === 1 ? 'SKU' : 'SKUs'} •{' '}
                            Stock Value: {formatCurrency(shopValue, settings.currencySymbol)}
                            {shopLowStock > 0 && (
                              <span className="text-amber-400 ml-1">
                                • {shopLowStock} low stock
                              </span>
                            )}
                          </p>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        {shopLowStock > 0 && (
                          <span className="px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-400 text-[10px] font-bold border border-amber-500/30">
                            ⚠ {shopLowStock} Low
                          </span>
                        )}
                        {isCollapsed ? (
                          <ChevronRight className="w-5 h-5 text-slate-400" />
                        ) : (
                          <ChevronDown className="w-5 h-5 text-slate-400" />
                        )}
                      </div>
                    </button>

                    {/* Stock Table */}
                    {!isCollapsed && (
                      <div>
                        <div className="overflow-x-auto">
                          <table className="w-full text-left text-xs">
                            <thead>
                              <tr className="border-b border-slate-800 bg-slate-950/60 text-slate-400">
                                <th className="py-3 px-4 font-semibold">SKU</th>
                                <th className="py-3 px-4 font-semibold">Product Name</th>
                                <th className="py-3 px-4 text-center font-semibold">Current Stock</th>
                                <th className="py-3 px-4 text-center font-semibold">Min Threshold</th>
                                <th className="py-3 px-4 text-right font-semibold">Cost / Unit</th>
                                <th className="py-3 px-4 text-right font-semibold">Total Cost Value</th>
                                <th className="py-3 px-4 text-right font-semibold">Retail Value</th>
                                <th className="py-3 px-4 text-right font-semibold">Action</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-800/60">
                              {visibleProducts.map(renderStockRow)}
                            </tbody>
                          </table>
                        </div>

                        {/* Pagination Footer */}
                        {shopProducts.length > PAGE_SIZE && (
                          <div className="px-4 sm:px-5 py-3 border-t border-slate-800/60 bg-slate-950/30 flex flex-wrap items-center justify-between gap-3">
                            <div className="text-[11px] text-slate-500">
                              Showing{' '}
                              <span className="text-slate-300 font-semibold">
                                {Math.min(visibleCount, shopProducts.length)}
                              </span>{' '}
                              of{' '}
                              <span className="text-slate-300 font-semibold">
                                {shopProducts.length}
                              </span>{' '}
                              products
                            </div>
                            <div className="flex items-center gap-2">
                              {visibleCount > PAGE_SIZE && (
                                <button
                                  onClick={() => handleSeeLess(shop.id)}
                                  className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-semibold transition"
                                >
                                  Show Less
                                </button>
                              )}
                              {hasMore && (
                                <button
                                  onClick={() => handleSeeMore(shop.id)}
                                  disabled={isLoading}
                                  className="flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 active:bg-blue-700 text-white text-xs font-semibold shadow transition disabled:opacity-60 disabled:cursor-wait"
                                >
                                  {isLoading ? (
                                    <>
                                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                      <span>Loading...</span>
                                    </>
                                  ) : (
                                    <>
                                      <ChevronDown className="w-3.5 h-3.5" />
                                      <span>
                                        See More ({Math.min(PAGE_SIZE, remaining)} of {remaining})
                                      </span>
                                    </>
                                  )}
                                </button>
                              )}
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}

              {/* Unassigned Products */}
              {productsWithNoShop.length > 0 && (
                <div className="bg-slate-900 border border-amber-800/40 rounded-2xl overflow-hidden shadow-lg">
                  <div className="flex items-center gap-3 px-5 py-4 bg-amber-950/20 border-b border-amber-800/40">
                    <AlertTriangle className="w-5 h-5 text-amber-400" />
                    <div>
                      <h3 className="text-base font-bold text-white">Unassigned Products</h3>
                      <p className="text-xs text-slate-400 mt-0.5">
                        {productsWithNoShop.length} products have an invalid shop
                      </p>
                    </div>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead>
                        <tr className="border-b border-slate-800 bg-slate-950/60 text-slate-400">
                          <th className="py-3 px-4 font-semibold">SKU</th>
                          <th className="py-3 px-4 font-semibold">Product Name</th>
                          <th className="py-3 px-4 text-center font-semibold">Current Stock</th>
                          <th className="py-3 px-4 text-center font-semibold">Min Threshold</th>
                          <th className="py-3 px-4 text-right font-semibold">Cost / Unit</th>
                          <th className="py-3 px-4 text-right font-semibold">Total Cost Value</th>
                          <th className="py-3 px-4 text-right font-semibold">Retail Value</th>
                          <th className="py-3 px-4 text-right font-semibold">Action</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/60">
                        {productsWithNoShop.map(renderStockRow)}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Tab 2: Movement Log */}
      {activeTab === 'movements' && (
        <div className="space-y-4">
          <div className="flex items-center gap-3">
            <select
              value={movementTypeFilter}
              onChange={e => setMovementTypeFilter(e.target.value)}
              className="bg-slate-900 border border-slate-800 rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:ring-1 focus:ring-blue-500"
            >
              <option value="ALL">All Movement Types</option>
              <option value="DAMAGED">💥 Damaged Stock</option>
              <option value="BROKEN">🔨 Broken Stock</option>
              <option value="EXPIRED">⏳ Expired Items</option>
              <option value="LOST">🔍 Lost / Missing</option>
              <option value="CORRECTION">⚖️ Count Corrections</option>
              <option value="RESTOCK">📦 Restock Adjustments</option>
              <option value="SALE">🛒 Sales (Decrements)</option>
              <option value="PURCHASE">🚚 Purchases / Stock In</option>
              <option value="RETURN">↩️ Returns / Restocks</option>
            </select>
          </div>

          <div className="bg-slate-900 border border-slate-800 rounded-xl overflow-x-auto shadow-xl">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-800 bg-slate-950/60 text-slate-400">
                  <th className="py-3 px-4 font-semibold">Timestamp</th>
                  <th className="py-3 px-4 font-semibold">Product</th>
                  <th className="py-3 px-4 font-semibold">Type</th>
                  <th className="py-3 px-4 text-center font-semibold">Delta</th>
                  <th className="py-3 px-4 text-center font-semibold">Before</th>
                  <th className="py-3 px-4 text-center font-semibold">After</th>
                  <th className="py-3 px-4 text-right font-semibold">Loss Value</th>
                  <th className="py-3 px-4 font-semibold">Reason</th>
                  <th className="py-3 px-4 font-semibold">User</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {movements.map(m => {
                  const isPositive = m.changeQty > 0;
                  const isLossType = ['DAMAGED', 'BROKEN', 'EXPIRED', 'LOST'].includes(m.type);

                  return (
                    <tr key={m.id} className="hover:bg-slate-850/60 transition">
                      <td className="py-3 px-4 text-slate-400 font-mono">{formatDateTime(m.createdAt)}</td>
                      <td className="py-3 px-4 font-medium text-white">{m.productName}</td>
                      <td className="py-3 px-4">
                        <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${isLossType ? 'bg-rose-500/20 text-rose-300 border border-rose-500/30' : 'bg-slate-800 text-slate-300'}`}>
                          {m.type}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-center font-mono font-bold">
                        <span className={isPositive ? 'text-emerald-400' : 'text-rose-400'}>
                          {isPositive ? `+${m.changeQty}` : m.changeQty}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-center font-mono text-slate-400">{m.previousQty}</td>
                      <td className="py-3 px-4 text-center font-mono text-white font-semibold">{m.newQty}</td>
                      <td className="py-3 px-4 text-right font-mono font-medium">
                        {m.costValue !== undefined ? (
                          <span className={isLossType ? 'text-rose-400 font-bold' : 'text-slate-300'}>
                            {formatCurrency(m.costValue, settings.currencySymbol)}
                          </span>
                        ) : <span className="text-slate-600">-</span>}
                      </td>
                      <td className="py-3 px-4 text-slate-300 max-w-[200px] truncate">{m.reason}</td>
                      <td className="py-3 px-4 text-slate-400">{m.userName}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Tab 3: Loss Report */}
      {activeTab === 'losses' && (
        <div className="space-y-6">
          <div className="bg-slate-900 border border-slate-800 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Calendar className="w-4 h-4 text-slate-400" />
              <span className="text-xs text-slate-400">Period:</span>
              <div className="flex gap-1">
                {[
                  { id: 'today', label: 'Today' },
                  { id: 'week', label: 'This Week' },
                  { id: 'month', label: 'This Month' },
                  { id: 'all', label: 'All Time' },
                ].map(p => (
                  <button
                    key={p.id}
                    onClick={() => setLossPeriod(p.id as any)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-medium transition ${
                      lossPeriod === p.id ? 'bg-rose-600 text-white' : 'bg-slate-800 text-slate-400'
                    }`}
                  >
                    {p.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex items-center gap-2">
              <select
                value={lossTypeFilter}
                onChange={e => setLossTypeFilter(e.target.value)}
                className="bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs text-white"
              >
                <option value="ALL">All Loss Types</option>
                <option value="DAMAGED">💥 Damaged</option>
                <option value="BROKEN">🔨 Broken</option>
                <option value="EXPIRED">⏳ Expired</option>
                <option value="LOST">🔍 Lost</option>
              </select>

              <button
                onClick={handleDownloadLossPdf}
                disabled={isDownloadingLossPdf}
                className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-rose-600 hover:bg-rose-500 active:bg-rose-700 text-white text-xs font-semibold transition disabled:opacity-50"
              >
                {isDownloadingLossPdf ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <FileDown className="w-3.5 h-3.5" />
                )}
                <span>{isDownloadingLossPdf ? 'Generating PDF...' : 'Download PDF'}</span>
              </button>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-4">
            <div className="p-4 bg-slate-900 border border-slate-800 rounded-xl text-center">
              <span className="text-[10px] text-slate-400 uppercase block mb-1">Total Loss Value</span>
              <span className="text-xl font-bold text-rose-400 font-mono">{formatCurrency(totalLossValue, settings.currencySymbol)}</span>
            </div>
            <div className="p-4 bg-slate-900 border border-slate-800 rounded-xl text-center">
              <span className="text-[10px] text-slate-400 uppercase block mb-1">Units Lost</span>
              <span className="text-xl font-bold text-amber-400 font-mono">{totalLossUnits}</span>
            </div>
            <div className="p-4 bg-slate-900 border border-slate-800 rounded-xl text-center">
              <span className="text-[10px] text-slate-400 uppercase block mb-1">Loss Records</span>
              <span className="text-xl font-bold text-purple-400 font-mono">{filteredLosses.length}</span>
            </div>
          </div>

          <div className="bg-slate-900 border border-slate-800 rounded-xl overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-800 bg-slate-950/60 text-slate-400">
                  <th className="py-3 px-4">Date</th>
                  <th className="py-3 px-4">Product</th>
                  <th className="py-3 px-4">Type</th>
                  <th className="py-3 px-4 text-center">Qty Lost</th>
                  <th className="py-3 px-4 text-right">Loss Value</th>
                  <th className="py-3 px-4">Reason</th>
                  <th className="py-3 px-4">Recorded By</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {filteredLosses.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-8 text-center text-slate-500">No loss records for this period.</td>
                  </tr>
                ) : (
                  filteredLosses.map(m => (
                    <tr key={m.id} className="hover:bg-slate-850/60">
                      <td className="py-3 px-4 text-slate-400 font-mono">{formatDateTime(m.createdAt)}</td>
                      <td className="py-3 px-4 font-semibold text-white">{m.productName}</td>
                      <td className="py-3 px-4">
                        <span className="px-2 py-0.5 rounded bg-rose-500/15 text-rose-400 border border-rose-500/30 text-[10px] font-bold">
                          {m.type}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-center font-mono font-bold text-rose-400">{Math.abs(m.changeQty)}</td>
                      <td className="py-3 px-4 text-right font-mono font-bold text-rose-400">{formatCurrency(m.costValue || 0, settings.currencySymbol)}</td>
                      <td className="py-3 px-4 text-slate-300 max-w-[200px] truncate">{m.reason}</td>
                      <td className="py-3 px-4 text-slate-400">{m.userName}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Manual Stock Adjustment Modal */}
      {isAdjustModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 backdrop-blur-sm p-4">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl max-w-md w-full p-6 shadow-2xl animate-in fade-in zoom-in-95">
            <div className="flex items-center justify-between pb-3 border-b border-slate-800 mb-4">
              <div className="flex items-center gap-2">
                <ArrowUpDown className="w-5 h-5 text-blue-400" />
                <h3 className="text-base font-bold text-white">Stock Adjustment & Loss Tracking</h3>
              </div>
              <button onClick={() => setIsAdjustModalOpen(false)} className="text-slate-400 hover:text-white p-1">
                <X className="w-5 h-5" />
              </button>
            </div>

            {modalError && (
              <div className="mb-4 p-3 rounded-lg bg-rose-500/15 border border-rose-500/30 text-rose-300 text-xs">{modalError}</div>
            )}

            <form onSubmit={handleAdjustStock} className="space-y-4 text-xs">
              <div>
                <label className="block text-slate-300 font-medium mb-1">Select Product *</label>
                <select
                  value={selectedProductId}
                  onChange={e => setSelectedProductId(e.target.value)}
                  className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-white focus:outline-none focus:ring-1 focus:ring-blue-500"
                >
                  <option value="">-- Choose Product --</option>
                  {allProducts.map(p => (
                    <option key={p.id} value={p.id}>
                      {p.name} (Current: {p.currentStock ?? 0} {p.unit})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-slate-300 font-medium mb-1">Adjustment Reason Category *</label>
                <select
                  value={adjustmentCategory}
                  onChange={e => {
                    const cat = e.target.value as any;
                    setAdjustmentCategory(cat);
                    if (['DAMAGED', 'BROKEN', 'EXPIRED', 'LOST'].includes(cat)) {
                      setAdjustmentType('OUT');
                    } else if (cat === 'RESTOCK') {
                      setAdjustmentType('IN');
                    }
                  }}
                  className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-white focus:outline-none focus:ring-1 focus:ring-blue-500"
                >
                  <option value="DAMAGED">💥 Damaged Goods</option>
                  <option value="BROKEN">🔨 Broken Items</option>
                  <option value="EXPIRED">⏳ Expired Products</option>
                  <option value="LOST">🔍 Lost / Missing Stock</option>
                  <option value="CORRECTION">⚖️ Count Correction</option>
                  <option value="RESTOCK">📦 Restock</option>
                </select>
              </div>

              <div>
                <label className="block text-slate-300 font-medium mb-1">Adjustment Action</label>
                <div className="grid grid-cols-3 gap-2">
                  <button type="button" onClick={() => setAdjustmentType('IN')}
                    className={`py-2 rounded-lg font-semibold transition ${adjustmentType === 'IN' ? 'bg-emerald-600 text-white' : 'bg-slate-950 text-slate-400 border border-slate-800'}`}>
                    + Add Stock
                  </button>
                  <button type="button" onClick={() => setAdjustmentType('OUT')}
                    className={`py-2 rounded-lg font-semibold transition ${adjustmentType === 'OUT' ? 'bg-rose-600 text-white' : 'bg-slate-950 text-slate-400 border border-slate-800'}`}>
                    - Deduct Stock
                  </button>
                  <button type="button" onClick={() => setAdjustmentType('SET')}
                    className={`py-2 rounded-lg font-semibold transition ${adjustmentType === 'SET' ? 'bg-blue-600 text-white' : 'bg-slate-950 text-slate-400 border border-slate-800'}`}>
                    = Set Exact
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-slate-300 font-medium mb-1">
                  {adjustmentType === 'SET' ? 'New Exact Stock Level' : 'Quantity Units'}
                </label>
                <input
                  type="number"
                  min="0"
                  required
                  value={quantityInput}
                  onChange={e => setQuantityInput(e.target.value)}
                  className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-white font-mono focus:outline-none focus:ring-1 focus:ring-blue-500"
                />
              </div>

              {selectedProduct && adjustmentType === 'OUT' && (
                <div className="p-3 rounded-lg bg-rose-500/10 border border-rose-500/20 text-xs space-y-1">
                  <div className="flex justify-between text-rose-300 font-medium">
                    <span>Estimated Loss:</span>
                    <span className="font-bold font-mono">{formatCurrency(calculatedLossValue, settings.currencySymbol)}</span>
                  </div>
                </div>
              )}

              <div>
                <label className="block text-slate-300 font-medium mb-1">Notes (Optional)</label>
                <textarea
                  rows={2}
                  value={reasonInput}
                  onChange={e => setReasonInput(e.target.value)}
                  placeholder="e.g. Broken in shipment..."
                  className="w-full bg-slate-950 border border-slate-800 rounded-lg p-2.5 text-white"
                />
              </div>

              <div className="pt-3 border-t border-slate-800 flex justify-end gap-2">
                <button type="button" onClick={() => setIsAdjustModalOpen(false)}
                  className="px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 font-semibold transition">Cancel</button>
                <button type="submit"
                  className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white font-semibold shadow transition">Apply Adjustment</button>
              </div>
            </form>
          </div>
        </div>
      )}

      <ProductImageViewerModal
        product={viewingProduct}
        isOpen={isViewerOpen}
        onClose={() => setIsViewerOpen(false)}
        currencySymbol={settings.currencySymbol}
      />
    </div>
  );
};
