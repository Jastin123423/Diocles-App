import React, { useState, useMemo, useRef, useEffect } from 'react';
import {
  Truck,
  Plus,
  Trash2,
  Search,
  X,
  Pencil,
  Package,
  Check,
  ChevronDown,
  Loader2,
  Calendar,
  FileDown,
  AlertCircle,
  ArrowLeft,
  CheckCircle,
} from 'lucide-react';
import { useApp } from '../../context/AppContext';
import { PurchaseService } from '../../services/purchaseService';
import { downloadPurchasesPdf } from '../../services/pdfService';
import {
  formatCurrency,
  formatDateTime,
  toEATYMD,
  getEATDateOffsetYMD,
  getEATMonthStartYMD,
} from '../../utils/formatters';
import type { Purchase } from '../../types';

const PAGE_SIZE = 15;
type DatePreset = 'TODAY' | 'WEEK' | 'MONTH' | 'CUSTOM';

interface PurchaseItemInput {
  productId: string;
  quantity: number | string;
  unitCost: number | string;
}

interface ProductLike {
  id: string;
  name: string;
  sku: string;
  currentStock: number;
  unit: string;
  purchasePrice?: number;
  sellingPrice?: number;
}

// ─────────────────────────────────────────────────────────────
// Persistent PurchaseProductSearchBar — matches mobile exactly.
// Stays visible so the user can add many products continuously.
// ─────────────────────────────────────────────────────────────
const PurchaseProductSearchBar: React.FC<{
  products: ProductLike[];
  selectedProductIds: Set<string>;
  onSelectProduct: (product: ProductLike) => void;
  currencySymbol?: string;
  placeholder?: string;
  autoFocus?: boolean;
}> = ({
  products,
  selectedProductIds,
  onSelectProduct,
  currencySymbol = 'TSh',
  placeholder = 'Search product by name or SKU to add...',
  autoFocus = false,
}) => {
  const [query, setQuery] = useState('');
  const [isFocused, setIsFocused] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const tokens = q.split(/\s+/);
    return products
      .filter(p => {
        const hay = `${p.name} ${p.sku}`.toLowerCase();
        return tokens.every(t => hay.includes(t));
      })
      .slice(0, 50);
  }, [products, query]);

  useEffect(() => {
    if (autoFocus) setTimeout(() => inputRef.current?.focus(), 60);
  }, [autoFocus]);

  const handleSelect = (product: ProductLike) => {
    onSelectProduct(product);
    setQuery('');
    setTimeout(() => inputRef.current?.focus(), 20);
  };

  return (
    <div className="space-y-1.5">
      <div className="relative">
        <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
        <input
          ref={inputRef}
          type="text"
          value={query}
          onChange={e => setQuery(e.target.value)}
          onFocus={() => setIsFocused(true)}
          onBlur={() => setTimeout(() => setIsFocused(false), 180)}
          placeholder={placeholder}
          autoComplete="off"
          className="w-full bg-slate-950 border border-slate-700 rounded-lg pl-9 pr-8 py-2.5 text-xs text-white placeholder-slate-500 focus:outline-none focus:ring-1 focus:ring-blue-500 focus:border-blue-500"
        />
        {query && (
          <button
            type="button"
            onClick={() => {
              setQuery('');
              inputRef.current?.focus();
            }}
            className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white p-1"
            aria-label="Clear search"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      {query.trim() ? (
        <div className="max-h-52 overflow-y-auto rounded-lg bg-slate-950 border border-slate-700/90 divide-y divide-slate-800/70 shadow-xl">
          {filtered.length === 0 ? (
            <div className="px-3 py-4 text-center text-[11px] text-slate-500">
              No products match &quot;{query.trim()}&quot;
            </div>
          ) : (
            filtered.map(p => {
              const isAdded = selectedProductIds.has(p.id);
              return (
                <button
                  key={p.id}
                  type="button"
                  onMouseDown={e => e.preventDefault()}
                  onClick={() => handleSelect(p)}
                  className="group w-full text-left px-3 py-2.5 hover:bg-slate-800/80 active:bg-slate-800 transition flex items-center justify-between gap-2"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="text-xs font-medium text-white truncate">{p.name}</span>
                      {isAdded && (
                        <span className="text-[9px] px-1.5 py-0.2 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 font-semibold shrink-0 flex items-center gap-0.5">
                          <Check className="w-2.5 h-2.5" />
                          Added
                        </span>
                      )}
                    </div>
                    <div className="flex items-center flex-wrap gap-x-3 gap-y-0.5 mt-0.5 text-[10px] text-slate-400 font-mono">
                      <span>{p.sku}</span>
                      <span className={p.currentStock <= 0 ? 'text-rose-400' : 'text-slate-400'}>
                        Stock: {p.currentStock} {p.unit}
                      </span>
                      {p.purchasePrice !== undefined && p.purchasePrice !== null && (
                        <span className="text-amber-400/90">
                          Cost: {formatCurrency(p.purchasePrice, currencySymbol)}
                        </span>
                      )}
                    </div>
                  </div>

                  <span className="w-6 h-6 rounded-lg bg-blue-600/25 group-hover:bg-blue-600 text-blue-300 group-hover:text-white flex items-center justify-center shrink-0 transition">
                    <Plus className="w-3.5 h-3.5" />
                  </span>
                </button>
              );
            })
          )}
        </div>
      ) : (
        isFocused && (
          <p className="text-[10px] text-slate-500 px-1">
            Type product name or SKU to search and add multiple products ({products.length} available)
          </p>
        )
      )}
    </div>
  );
};

// ─────────────────────────────────────────────────────────────
// Main component
// ─────────────────────────────────────────────────────────────
export const AdminPurchases: React.FC = () => {
  const { currentUser, dbState, addToast, selectedShopId, currentShop } = useApp();
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isEditMode, setIsEditMode] = useState(false);
  const [editingPurchase, setEditingPurchase] = useState<Purchase | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [datePreset, setDatePreset] = useState<DatePreset>('TODAY');
  const [startDate, setStartDate] = useState(() => toEATYMD());
  const [endDate, setEndDate] = useState(() => toEATYMD());
  const [isGeneratingPdf, setIsGeneratingPdf] = useState(false);

  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [isLoadingMore, setIsLoadingMore] = useState(false);

  useEffect(() => {
    if (datePreset === 'CUSTOM') return;
    const todayStr = toEATYMD();
    if (datePreset === 'TODAY') {
      setStartDate(todayStr);
      setEndDate(todayStr);
    } else if (datePreset === 'WEEK') {
      setStartDate(getEATDateOffsetYMD(-6));
      setEndDate(todayStr);
    } else if (datePreset === 'MONTH') {
      setStartDate(getEATMonthStartYMD());
      setEndDate(todayStr);
    }
  }, [datePreset]);

  const [purchaseShopId, setPurchaseShopId] = useState('');
  const [supplierName, setSupplierName] = useState('');
  const [invoiceNumber, setInvoiceNumber] = useState('');
  const [paymentStatus, setPaymentStatus] = useState<'PAID' | 'PARTIAL' | 'UNPAID'>('PAID');
  const [notes, setNotes] = useState('');
  const [items, setItems] = useState<PurchaseItemInput[]>([]);
  const [formError, setFormError] = useState('');

  if (!currentUser) return null;

  const canRecordPurchase = true;
  const settings = dbState.settings;
  const isSeller = currentUser.role === 'SELLER';

  const availableShops = dbState.shops.filter(s => {
    if (currentUser.role === 'ADMIN') return true;
    const assigned = currentUser.assignedShopIds || [];
    return assigned.length === 0 || assigned.includes(s.id);
  });

  const shopProducts = dbState.products.filter(
    p => !purchaseShopId || purchaseShopId === 'ALL' || p.shopId === purchaseShopId
  );

  const purchases = useMemo(() => {
    const filtered = PurchaseService.getPurchases(
      {
        shopId: isSeller
          ? currentShop?.id || selectedShopId
          : selectedShopId === 'ALL'
          ? undefined
          : selectedShopId,
        startDate: startDate || undefined,
        endDate: endDate || undefined,
      },
      currentUser
    ).filter(purchase => {
      if (!searchQuery.trim()) return true;
      const q = searchQuery.trim().toLowerCase();
      if (purchase.supplierName.toLowerCase().includes(q)) return true;
      if (purchase.purchaseNumber.toLowerCase().includes(q)) return true;
      if (purchase.invoiceNumber && purchase.invoiceNumber.toLowerCase().includes(q)) return true;
      if (
        (purchase.items || []).some(
          item =>
            item.productName.toLowerCase().includes(q) ||
            item.productId.toLowerCase().includes(q)
        )
      )
        return true;
      if (purchase.shopName && purchase.shopName.toLowerCase().includes(q)) return true;
      return false;
    });

    return [...filtered].sort((a, b) => {
      const da = new Date(a.createdAt).getTime();
      const db = new Date(b.createdAt).getTime();
      return db - da;
    });
  }, [
    dbState.purchases,
    searchQuery,
    selectedShopId,
    currentShop,
    currentUser,
    isSeller,
    startDate,
    endDate,
  ]);

  const totalSpend = useMemo(
    () => purchases.reduce((sum, p) => sum + (p.totalAmount || 0), 0),
    [purchases]
  );

  const selectedShopName = useMemo(() => {
    if (isSeller) return currentShop?.name || 'Assigned Shop';
    if (selectedShopId === 'ALL') return 'All Shops';
    return dbState.shops.find(s => s.id === selectedShopId)?.name || 'Selected Shop';
  }, [isSeller, currentShop, selectedShopId, dbState.shops]);

  const periodLabel = useMemo(() => {
    switch (datePreset) {
      case 'TODAY': return 'Today';
      case 'WEEK': return 'Last 7 Days';
      case 'MONTH': return 'This Month';
      case 'CUSTOM': return 'Custom Range';
      default: return 'Today';
    }
  }, [datePreset]);

  const handleDownloadPdf = async () => {
    setIsGeneratingPdf(true);
    try {
      const result = await downloadPurchasesPdf({
        purchases,
        shopName: selectedShopName,
        periodLabel,
        startDate: startDate || undefined,
        endDate: endDate || undefined,
        settings,
      });

      addToast({
        type: result.success ? 'success' : 'error',
        title: result.success ? 'Purchases PDF Downloaded' : 'PDF Download Failed',
        description: result.success
          ? result.openError
            ? `Saved to ${result.path}. (${result.openError})`
            : `Saved to ${result.path} and opened.`
          : result.error || 'Could not generate purchases PDF.',
      });
    } finally {
      setIsGeneratingPdf(false);
    }
  };

  useEffect(() => {
    setVisibleCount(PAGE_SIZE);
  }, [searchQuery, selectedShopId, datePreset, startDate, endDate]);

  const visiblePurchases = purchases.slice(0, visibleCount);
  const hasMore = purchases.length > visibleCount;
  const remaining = purchases.length - visibleCount;

  const handleSeeMore = () => {
    setIsLoadingMore(true);
    setTimeout(() => {
      setVisibleCount(prev => prev + PAGE_SIZE);
      setIsLoadingMore(false);
    }, 300);
  };
  const handleSeeLess = () => setVisibleCount(PAGE_SIZE);

  const openNewPurchaseModal = () => {
    const targetShop =
      currentShop?.id ||
      (selectedShopId !== 'ALL' ? selectedShopId : availableShops[0]?.id) ||
      '';
    setPurchaseShopId(targetShop);
    setSupplierName('');
    setInvoiceNumber('');
    setPaymentStatus('PAID');
    setNotes('');
    setIsEditMode(false);
    setEditingPurchase(null);
    setItems([]);
    setFormError('');
    setIsModalOpen(true);
  };

  const openEditPurchase = (purchase: Purchase) => {
    setEditingPurchase(purchase);
    setIsEditMode(true);
    setPurchaseShopId(purchase.shopId);
    setSupplierName(purchase.supplierName);
    setInvoiceNumber(purchase.invoiceNumber || '');
    setPaymentStatus(purchase.paymentStatus);
    setNotes(purchase.notes || '');
    setItems(
      (purchase.items || []).map(item => ({
        productId: item.productId,
        quantity: item.quantity.toString(),
        unitCost: item.unitCost.toString(),
      }))
    );
    setFormError('');
    setIsModalOpen(true);
  };

  const selectedProductIds = useMemo(
    () => new Set(items.map(i => i.productId).filter(Boolean)),
    [items]
  );

  const handleSelectPurchaseProduct = (product: ProductLike) => {
    setFormError('');
    const existingIndex = items.findIndex(i => i.productId === product.id);
    if (existingIndex !== -1) {
      setItems(prev => {
        const target = prev[existingIndex];
        return [target, ...prev.filter((_, idx) => idx !== existingIndex)];
      });
      addToast({
        type: 'info',
        title: 'Already Added',
        description: `${product.name} is already in your purchase list — adjust its quantity below.`,
      });
      return;
    }
    setItems(prev => [
      {
        productId: product.id,
        quantity: '',
        unitCost:
          product.purchasePrice !== undefined && product.purchasePrice !== null
            ? product.purchasePrice.toString()
            : '',
      },
      ...prev,
    ]);
  };

  const removeItemRow = (idx: number) => {
    setItems(prev => prev.filter((_, i) => i !== idx));
  };

  const updateItemRow = (idx: number, field: keyof PurchaseItemInput, value: any) => {
    setItems(prev =>
      prev.map((item, i) => {
        if (i !== idx) return item;
        if (field === 'productId') {
          const matched = dbState.products.find(p => p.id === value);
          return {
            ...item,
            productId: value,
            unitCost:
              matched?.purchasePrice !== undefined && matched?.purchasePrice !== null
                ? matched.purchasePrice.toString()
                : '',
          };
        }
        return { ...item, [field]: value };
      })
    );
  };

  const calculatedTotal = items.reduce((sum, item) => {
    const qty = parseFloat(item.quantity as string) || 0;
    const cost = parseFloat(item.unitCost as string) || 0;
    return sum + qty * cost;
  }, 0);

  const handleSavePurchase = (e: React.FormEvent) => {
    e.preventDefault();
    setFormError('');

    if (items.length === 0) {
      setFormError('Please add at least one line item.');
      return;
    }

    const finalItems = items.map(item => ({
      productId: item.productId,
      quantity: parseFloat(item.quantity as string) || 0,
      unitCost: parseFloat(item.unitCost as string) || 0,
    }));

    for (const item of finalItems) {
      if (item.quantity <= 0) {
        setFormError('Quantity must be greater than 0 for all items.');
        return;
      }
      if (item.unitCost <= 0) {
        setFormError('Unit cost must be greater than 0 for all items.');
        return;
      }
      if (!item.productId) {
        setFormError('Please select a product for all items.');
        return;
      }
    }

    const finalSupplierName = supplierName.trim() || 'Walk-in Supplier';

    if (editingPurchase) {
      const res = PurchaseService.updatePurchase(
        editingPurchase.id,
        {
          supplierName: finalSupplierName,
          invoiceNumber: invoiceNumber.trim() || undefined,
          paymentStatus,
          notes,
          items: finalItems,
        },
        currentUser
      );
      if (res.success) {
        addToast({
          type: 'success',
          title: 'Purchase Updated',
          description: `Purchase ${
            editingPurchase.purchaseNumber || editingPurchase.id
          } updated. Stock recalculated.`,
        });
        setIsModalOpen(false);
        setEditingPurchase(null);
        setIsEditMode(false);
      } else {
        setFormError(res.error || 'Failed to update purchase.');
      }
    } else {
      const res = PurchaseService.createPurchase(
        {
          shopId: purchaseShopId || availableShops[0]?.id || '',
          supplierName: finalSupplierName,
          invoiceNumber: invoiceNumber.trim() || undefined,
          items: finalItems,
          paymentStatus,
          notes,
        },
        currentUser
      );
      if (res.success) {
        addToast({
          type: 'success',
          title: 'Purchase Recorded & Stock Ingested',
          description: `Order from ${finalSupplierName} recorded. Product inventories were automatically restocked.`,
        });
        setIsModalOpen(false);
      } else {
        setFormError(res.error || 'Failed to record purchase.');
      }
    }
  };

  const closeModal = () => {
    setIsModalOpen(false);
    setEditingPurchase(null);
    setIsEditMode(false);
  };

  // ─────────────────────────────────────────────────────────────
  // Full-screen form (matches mobile modal flow)
  // ─────────────────────────────────────────────────────────────
  if (isModalOpen && canRecordPurchase) {
    return (
      <div className="flex-1 flex flex-col bg-slate-950 text-slate-100 overflow-hidden">
        <div className="px-6 py-4 bg-slate-900 border-b border-slate-800 flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={closeModal}
              className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-semibold transition shrink-0"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Back</span>
            </button>
            <div className="flex items-center gap-2 min-w-0">
              {isEditMode ? (
                <Pencil className="w-5 h-5 text-amber-400 shrink-0" />
              ) : (
                <Truck className="w-5 h-5 text-blue-400 shrink-0" />
              )}
              <div className="min-w-0">
                <h2 className="text-base font-bold text-white truncate">
                  {editingPurchase ? 'Edit Purchase / Correct Quantity' : 'Record Stock In / Purchase'}
                </h2>
                <p className="text-[11px] text-slate-400 truncate">
                  {isEditMode
                    ? 'Update line items — stock is automatically recalculated'
                    : 'Log a supplier delivery and restock inventory automatically'}
                </p>
              </div>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <div className="hidden md:block text-right mr-2">
              <div className="text-[10px] uppercase tracking-wider text-slate-500 font-semibold">
                Total Purchase Cost
              </div>
              <div className="text-lg font-extrabold font-mono text-emerald-400">
                {formatCurrency(calculatedTotal, settings.currencySymbol)}
              </div>
            </div>
            <button
              type="button"
              onClick={closeModal}
              className="text-slate-400 hover:text-white p-2 rounded-lg hover:bg-slate-800 transition"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto">
          <div className="max-w-5xl mx-auto px-6 py-6">
            {formError && (
              <div className="mb-5 p-3.5 rounded-lg bg-rose-500/15 border border-rose-500/30 text-rose-300 text-xs flex items-start gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{formError}</span>
              </div>
            )}

            <form onSubmit={handleSavePurchase} className="space-y-6 text-xs">
              <div className="bg-slate-900 border border-slate-800 rounded-xl p-5">
                <h3 className="text-[11px] uppercase tracking-wider text-slate-400 font-bold mb-4">
                  Purchase Details
                </h3>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {!isEditMode && (
                    <div className="md:col-span-2">
                      <label className="block text-slate-300 font-medium mb-1.5">
                        Target Shop / Unit *
                      </label>
                      <select
                        value={purchaseShopId}
                        onChange={e => setPurchaseShopId(e.target.value)}
                        className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2.5 text-white focus:outline-none focus:ring-1 focus:ring-blue-500"
                      >
                        {availableShops.map(s => (
                          <option key={s.id} value={s.id}>
                            {s.name} ({s.code || 'UNIT'})
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                  <div>
                    <label className="block text-slate-300 font-medium mb-1.5">
                      Supplier / Vendor Name (Optional)
                    </label>
                    <input
                      type="text"
                      value={supplierName}
                      onChange={e => setSupplierName(e.target.value)}
                      placeholder="e.g. Apex Hardware Distro"
                      className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2.5 text-white focus:outline-none focus:ring-1 focus:ring-blue-500"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-300 font-medium mb-1.5">
                      Vendor Invoice # (Optional)
                    </label>
                    <input
                      type="text"
                      value={invoiceNumber}
                      onChange={e => setInvoiceNumber(e.target.value)}
                      placeholder="e.g. INV-98442"
                      className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2.5 text-white font-mono focus:outline-none focus:ring-1 focus:ring-blue-500"
                    />
                  </div>
                </div>
              </div>

              {/* Line items — uses the SAME persistent search bar as mobile */}
              <div className="bg-slate-900 border border-slate-800 rounded-xl p-5">
                <div className="flex items-center justify-between mb-4">
                  <h3 className="text-[11px] uppercase tracking-wider text-slate-400 font-bold">
                    {isEditMode ? 'Correct Item Quantities / Costs' : 'Received Inventory Items'}
                  </h3>
                  <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-blue-500/15 text-blue-300 border border-blue-500/30">
                    {items.length} {items.length === 1 ? 'item' : 'items'} selected
                  </span>
                </div>

                {isEditMode && (
                  <div className="mb-3 p-2.5 rounded-lg bg-amber-500/10 border border-amber-500/20 text-amber-300 text-[11px] flex items-start gap-2">
                    <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                    <span>
                      Changing quantities will recalculate stock. The system will reverse old
                      quantities and apply new ones.
                    </span>
                  </div>
                )}

                <PurchaseProductSearchBar
                  products={shopProducts.length > 0 ? shopProducts : dbState.products}
                  selectedProductIds={selectedProductIds}
                  onSelectProduct={handleSelectPurchaseProduct}
                  currencySymbol={settings.currencySymbol}
                  placeholder="Search product by name or SKU to add..."
                  autoFocus={!isEditMode}
                />

                {items.length === 0 ? (
                  <div className="mt-3 p-4 rounded-lg bg-slate-950/60 border border-dashed border-slate-800 text-center">
                    <Package className="w-6 h-6 text-slate-600 mx-auto mb-1" />
                    <p className="text-[11px] text-slate-400">
                      Search above and tap products to add them to this purchase.
                    </p>
                  </div>
                ) : (
                  <div className="mt-3 space-y-2.5 max-h-96 overflow-y-auto pr-1">
                    {items.map((item, idx) => {
                      const prod = dbState.products.find(p => p.id === item.productId);
                      return (
                        <div
                          key={item.productId || idx}
                          className="p-2.5 rounded-lg bg-slate-950 border border-slate-800"
                        >
                          <div className="grid grid-cols-[1fr_100px_140px_140px_40px] gap-2 items-end">
                            <div className="min-w-0 flex items-center gap-2 pb-1">
                              <Package className="w-4 h-4 text-blue-400 shrink-0" />
                              <div className="min-w-0">
                                <div className="text-white font-semibold truncate leading-tight text-xs">
                                  {prod?.name || 'Unknown Product'}
                                </div>
                                {prod && (
                                  <div className="text-[10px] text-slate-400 font-mono leading-tight mt-0.5">
                                    {prod.sku} • Stock: {prod.currentStock} {prod.unit}
                                  </div>
                                )}
                              </div>
                            </div>
                            <div>
                              <label className="block text-slate-500 text-[10px] mb-0.5">Qty</label>
                              <input
                                type="number"
                                min="0"
                                value={item.quantity}
                                onChange={e => updateItemRow(idx, 'quantity', e.target.value)}
                                placeholder="0"
                                className="w-full bg-slate-900 border border-slate-800 rounded px-2 py-2 text-white font-mono text-xs text-center focus:outline-none focus:ring-1 focus:ring-blue-500"
                              />
                            </div>
                            <div>
                              <label className="block text-slate-500 text-[10px] mb-0.5">
                                Unit Cost ({settings.currencySymbol})
                              </label>
                              <input
                                type="number"
                                step="0.01"
                                min="0"
                                value={item.unitCost}
                                onChange={e => updateItemRow(idx, 'unitCost', e.target.value)}
                                placeholder="0"
                                className="w-full bg-slate-900 border border-slate-800 rounded px-2 py-2 text-white font-mono text-xs focus:outline-none focus:ring-1 focus:ring-blue-500"
                              />
                            </div>
                            <div className="text-right">
                              <label className="block text-slate-500 text-[10px] mb-0.5 text-right">
                                Subtotal
                              </label>
                              <div className="font-mono font-bold text-white text-xs truncate py-2">
                                {formatCurrency(
                                  (parseFloat(item.quantity as string) || 0) *
                                    (parseFloat(item.unitCost as string) || 0),
                                  settings.currencySymbol
                                )}
                              </div>
                            </div>
                            <div className="flex justify-center pb-1">
                              <button
                                type="button"
                                onClick={() => removeItemRow(idx)}
                                className="text-slate-500 hover:text-rose-400 p-1.5 rounded-lg hover:bg-rose-500/10 transition"
                                title="Remove item"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="bg-slate-900 border border-slate-800 rounded-xl p-5">
                <h3 className="text-[11px] uppercase tracking-wider text-slate-400 font-bold mb-4">
                  Payment & Notes
                </h3>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-slate-300 font-medium mb-1.5">Payment Status</label>
                    <select
                      value={paymentStatus}
                      onChange={e => setPaymentStatus(e.target.value as any)}
                      className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2.5 text-white focus:outline-none focus:ring-1 focus:ring-blue-500"
                    >
                      <option value="PAID">Paid in Full</option>
                      <option value="PARTIAL">Partially Paid</option>
                      <option value="UNPAID">Pending / On Credit</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-slate-300 font-medium mb-1.5">Notes</label>
                    <input
                      type="text"
                      value={notes}
                      onChange={e => setNotes(e.target.value)}
                      placeholder="e.g. Delivered by freight truck"
                      className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2.5 text-white focus:outline-none focus:ring-1 focus:ring-blue-500"
                    />
                  </div>
                </div>
              </div>

              <div className="sticky bottom-0 -mx-6 px-6 py-4 bg-slate-900/95 backdrop-blur border-t border-slate-800 flex items-center justify-between gap-3">
                <div className="text-xs">
                  <div className="text-slate-400 text-[10px] uppercase tracking-wider font-semibold">
                    Total Purchase Cost
                  </div>
                  <div className="text-xl font-extrabold font-mono text-white">
                    {formatCurrency(calculatedTotal, settings.currencySymbol)}
                  </div>
                </div>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={closeModal}
                    className="px-4 py-2.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 font-semibold transition"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="px-5 py-2.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white font-semibold shadow transition flex items-center gap-2"
                  >
                    <CheckCircle className="w-4 h-4" />
                    <span>
                      {editingPurchase
                        ? 'Update Purchase & Recalculate Stock'
                        : 'Record & Ingest Stock'}
                    </span>
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      </div>
    );
  }

  // ─────────────────────────────────────────────────────────────
  // LIST VIEW — now mirrors mobile: KPI cards, PDF, period filter
  // ─────────────────────────────────────────────────────────────
  return (
    <div
      id="admin-purchases-view"
      className="flex-1 p-6 bg-slate-950 text-slate-100 overflow-y-auto"
    >
      {/* Header */}
      <div className="flex flex-col gap-4 mb-5 pb-4 border-b border-slate-800">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h2 className="text-xl font-bold text-white tracking-tight">Supplier Purchases</h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Log procurement orders, record cost of goods, and automatically increase inventory
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleDownloadPdf}
              disabled={isGeneratingPdf}
              className="flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 active:bg-slate-600 text-slate-100 border border-slate-700 font-semibold text-xs shadow transition disabled:opacity-50"
            >
              {isGeneratingPdf ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <FileDown className="w-4 h-4 text-blue-400" />
              )}
              <span>{isGeneratingPdf ? 'Saving PDF...' : 'Download PDF'}</span>
            </button>
            {canRecordPurchase && (
              <button
                id="new-purchase-btn"
                onClick={openNewPurchaseModal}
                className="flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 active:bg-blue-700 text-white font-semibold text-xs shadow-lg transition"
              >
                <Plus className="w-4 h-4" />
                <span>Record Purchase</span>
              </button>
            )}
          </div>
        </div>

        {/* KPI cards — matches mobile summary */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-2.5">
          <div className="p-3 bg-slate-900 border border-slate-800 rounded-xl">
            <span className="text-[10px] text-slate-400 font-semibold uppercase tracking-wider block">
              Orders ({periodLabel})
            </span>
            <span className="text-lg font-bold text-white font-mono">{purchases.length}</span>
          </div>
          <div className="p-3 bg-slate-900 border border-slate-800 rounded-xl">
            <span className="text-[10px] text-slate-400 font-semibold uppercase tracking-wider block">
              Total Spend
            </span>
            <span className="text-lg font-bold text-blue-400 font-mono">
              {formatCurrency(totalSpend, settings.currencySymbol)}
            </span>
          </div>
        </div>
      </div>

      {/* Toolbar: Period + Search (parity with mobile) */}
      <div className="bg-slate-900 border border-slate-800 rounded-xl p-3 mb-4 space-y-3 text-xs">
        <div className="space-y-2">
          <div className="flex items-center gap-1.5 text-slate-400">
            <Calendar className="w-3.5 h-3.5 shrink-0" />
            <span className="text-[11px] font-semibold uppercase tracking-wider">
              Filter Period
            </span>
          </div>
          <div className="grid grid-cols-4 gap-1.5 max-w-2xl">
            {(
              [
                { id: 'TODAY', label: 'Day',
                  activeClass: 'bg-blue-600 border-blue-500 text-white shadow-md shadow-blue-500/30',
                  idleClass: 'bg-blue-500/10 border-blue-500/30 text-blue-300 hover:bg-blue-500/20' },
                { id: 'WEEK', label: 'Week',
                  activeClass: 'bg-emerald-600 border-emerald-500 text-white shadow-md shadow-emerald-500/30',
                  idleClass: 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300 hover:bg-emerald-500/20' },
                { id: 'MONTH', label: 'Month',
                  activeClass: 'bg-violet-600 border-violet-500 text-white shadow-md shadow-violet-500/30',
                  idleClass: 'bg-violet-500/10 border-violet-500/30 text-violet-300 hover:bg-violet-500/20' },
                { id: 'CUSTOM', label: 'Custom',
                  activeClass: 'bg-amber-500 border-amber-400 text-white shadow-md shadow-amber-500/30',
                  idleClass: 'bg-amber-500/10 border-amber-500/30 text-amber-300 hover:bg-amber-500/20' },
              ] as const
            ).map(preset => {
              const isActive = datePreset === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => setDatePreset(preset.id)}
                  className={`py-2 rounded-lg border text-[11px] font-semibold transition active:scale-95 ${
                    isActive ? preset.activeClass : preset.idleClass
                  }`}
                >
                  {preset.label}
                </button>
              );
            })}
          </div>
          {datePreset === 'CUSTOM' && (
            <div className="grid grid-cols-2 gap-2 pt-1 max-w-md">
              <div>
                <label className="text-[10px] text-slate-500 block mb-1">From</label>
                <input
                  type="date"
                  value={startDate}
                  onChange={e => setStartDate(e.target.value)}
                  className="w-full bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-2 text-xs text-white focus:outline-none focus:ring-1 focus:ring-amber-500"
                />
              </div>
              <div>
                <label className="text-[10px] text-slate-500 block mb-1">To</label>
                <input
                  type="date"
                  value={endDate}
                  onChange={e => setEndDate(e.target.value)}
                  className="w-full bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-2 text-xs text-white focus:outline-none focus:ring-1 focus:ring-amber-500"
                />
              </div>
            </div>
          )}
        </div>

        <div className="relative w-full">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
          <input
            type="text"
            value={searchQuery}
            onChange={e => setSearchQuery(e.target.value)}
            placeholder="Search supplier, product, invoice #..."
            className="w-full bg-slate-950 border border-slate-800 rounded-lg pl-9 pr-8 py-2.5 text-xs text-white placeholder-slate-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              className="absolute right-2.5 top-2.5 text-slate-500 hover:text-slate-300"
              aria-label="Clear search"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        <div className="flex items-center justify-between text-slate-400 font-medium">
          <span className="text-[11px] font-mono text-slate-500">
            {startDate === endDate
              ? startDate
              : `${startDate || 'Start'} → ${endDate || 'Now'}`}
          </span>
          <span>
            Total: <span className="text-white font-bold">{purchases.length}</span>
          </span>
        </div>
      </div>

      {/* Table */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden shadow-xl">
        {purchases.length === 0 ? (
          <div className="py-12 text-center text-slate-500">
            <Truck className="w-8 h-8 mx-auto mb-2 opacity-40" />
            <p className="text-xs">
              No supplier purchases found for {periodLabel.toLowerCase()}.
            </p>
            <p className="text-[11px] text-slate-600 mt-1">
              Try switching to Week, Month, or Custom date range.
            </p>
          </div>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-800 bg-slate-950/60 text-slate-400">
                    <th className="py-3 px-4 font-semibold">Date</th>
                    <th className="py-3 px-4 font-semibold">Supplier</th>
                    <th className="py-3 px-4 font-semibold">Invoice #</th>
                    <th className="py-3 px-4 font-semibold">Items</th>
                    <th className="py-3 px-4 font-semibold">Payment</th>
                    <th className="py-3 px-4 text-right font-semibold">Total</th>
                    {canRecordPurchase && (
                      <th className="py-3 px-4 text-right font-semibold">Actions</th>
                    )}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60">
                  {visiblePurchases.map(purchase => (
                    <tr key={purchase.id} className="hover:bg-slate-850/60 transition">
                      <td className="py-3.5 px-4 text-slate-400 font-mono">
                        {formatDateTime(purchase.createdAt)}
                      </td>
                      <td className="py-3.5 px-4 font-bold text-white">
                        {purchase.supplierName}
                      </td>
                      <td className="py-3.5 px-4 font-mono text-slate-400">
                        {purchase.invoiceNumber || '—'}
                      </td>
                      <td className="py-3.5 px-4 text-slate-300">
                        <div>{(purchase.items || []).length} items</div>
                        <div className="text-[10px] text-slate-500 truncate max-w-xs">
                          {(purchase.items || [])
                            .map(i => `${i.quantity}x ${i.productName}`)
                            .join(', ')}
                        </div>
                      </td>
                      <td className="py-3.5 px-4">
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                            purchase.paymentStatus === 'PAID'
                              ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/30'
                              : 'bg-amber-500/20 text-amber-300 border border-amber-500/30'
                          }`}
                        >
                          {purchase.paymentStatus}
                        </span>
                      </td>
                      <td className="py-3.5 px-4 text-right font-mono font-bold text-white text-sm">
                        {formatCurrency(purchase.totalAmount, settings.currencySymbol)}
                      </td>
                      {canRecordPurchase && (
                        <td className="py-3.5 px-4 text-right whitespace-nowrap">
                          <button
                            onClick={() => openEditPurchase(purchase)}
                            className="px-2.5 py-1.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 text-[11px] font-medium transition inline-flex items-center gap-1"
                          >
                            <Pencil className="w-3 h-3" />
                            Edit
                          </button>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {purchases.length > PAGE_SIZE && (
              <div className="p-3 bg-slate-950/40 border-t border-slate-800/80 space-y-2">
                <div className="text-[10px] text-slate-500 text-center">
                  Showing{' '}
                  <span className="text-slate-300 font-semibold">
                    {Math.min(visibleCount, purchases.length)}
                  </span>{' '}
                  of{' '}
                  <span className="text-slate-300 font-semibold">{purchases.length}</span>{' '}
                  purchase orders
                </div>
                <div className="flex items-center gap-2 justify-end">
                  {visibleCount > PAGE_SIZE && (
                    <button
                      onClick={handleSeeLess}
                      className="px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 active:bg-slate-600 text-slate-300 text-[11px] font-semibold transition"
                    >
                      Show Less
                    </button>
                  )}
                  {hasMore && (
                    <button
                      onClick={handleSeeMore}
                      disabled={isLoadingMore}
                      className="flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 active:bg-blue-700 text-white text-[11px] font-semibold shadow transition disabled:opacity-60 disabled:cursor-wait"
                    >
                      {isLoadingMore ? (
                        <>
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          <span>Loading...</span>
                        </>
                      ) : (
                        <>
                          <ChevronDown className="w-3.5 h-3.5" />
                          <span>See More ({Math.min(PAGE_SIZE, remaining)})</span>
                        </>
                      )}
                    </button>
                  )}
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
};
