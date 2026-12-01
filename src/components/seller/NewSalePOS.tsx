import React, { useState, useMemo, useRef, useEffect } from 'react';
import {
  Search,
  Barcode,
  ShoppingCart,
  Plus,
  Minus,
  Trash2,
  DollarSign,
  CreditCard,
  Smartphone,
  Landmark,
  Layers,
  CheckCircle,
  AlertTriangle,
  ChevronUp,
  ChevronDown,
  Loader2,
  TrendingUp,
  Calendar,
  RotateCcw,
  X,
  Store,
  RefreshCw,
} from 'lucide-react';
import { useApp } from '../../context/AppContext';
import { SalesService } from '../../services/salesService';
import { Product, PaymentMethod } from '../../types';
import { formatCurrency, toEATYMD, getEATDateOffsetYMD } from '../../utils/formatters';
import { ProductThumbnail } from '../common/ProductThumbnail';
import { ProductImageViewerModal } from '../common/ProductImageViewerModal';

const PAGE_SIZE = 15;

interface CartItem {
  product: Product;
  quantity: number | string;
  unitPrice: number | string;
  discount: number;
}

// ─────────────────────────────────────────────────────────────
// Unit helpers — decimal (kg/g/l/ml/m) vs. discrete pieces
// ─────────────────────────────────────────────────────────────
const DECIMAL_UNIT_REGEX = /(kg|kilogram|g\b|gram|liter|litre|^l$|\bl\b|ml|milliliter|millilitre|meter|metre|^m$|\bm\b|oz|lb)/i;

const isDecimalUnit = (unit?: string): boolean => {
  if (!unit) return false;
  return DECIMAL_UNIT_REGEX.test(unit.trim());
};

const minQtyForUnit = (unit?: string): number => (isDecimalUnit(unit) ? 0.01 : 1);
const stepSizeForUnit = (unit?: string): number => (isDecimalUnit(unit) ? 0.25 : 1);
const round3 = (n: number): number => Number(n.toFixed(3));

const getProductShopId = (p: Product): string =>
  p.shopId || (p as unknown as { shop_id?: string }).shop_id || '';

export const NewSalePOS: React.FC = () => {
  const {
    currentUser,
    dbState,
    addToast,
    showReceipt,
    sellerColor,
    selectedShopId,
    setSelectedShopId,
    currentShop,
    availableShops,
    syncStatus,
    triggerSync,
  } = useApp();

  const [searchQuery, setSearchQuery] = useState('');
  const [cartSearchQuery, setCartSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>('ALL');
  const [barcodeInput, setBarcodeInput] = useState('');
  const [showCompactBarcode, setShowCompactBarcode] = useState(false);
  const [isCompactCartOpen, setIsCompactCartOpen] = useState(false);
  const [cart, setCart] = useState<CartItem[]>([]);
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('CASH');
  const [overallDiscount, setOverallDiscount] = useState<number>(0);
  const [amountReceived, setAmountReceived] = useState<string>('');
  const [saleNotes, setSaleNotes] = useState<string>('');
  const [isProcessing, setIsProcessing] = useState(false);
  const [viewingProduct, setViewingProduct] = useState<Product | null>(null);
  const [isViewerOpen, setIsViewerOpen] = useState(false);

  // ─────────────────────────────────────────────────────────────
  // Sale date (defaults to today in East Africa Time; allows past-date sales)
  // ─────────────────────────────────────────────────────────────
  const todayYMD = toEATYMD(new Date());
  const yesterdayYMD = useMemo(() => getEATDateOffsetYMD(-1), [todayYMD]);
  const [saleDate, setSaleDate] = useState<string>(() => toEATYMD(new Date()));
  const [showDatePicker, setShowDatePicker] = useState(false);

  const isBackdated = saleDate < todayYMD;
  const isYesterday = saleDate === yesterdayYMD;

  const formatSaleDateShort = (ymd: string) => {
    if (ymd === todayYMD) return 'Today';
    if (ymd === yesterdayYMD) return 'Yesterday';
    const [y, m, d] = ymd.split('-').map(Number);
    if (!y || !m || !d) return ymd;
    return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', {
      timeZone: 'UTC',
      month: 'short',
      day: 'numeric',
    });
  };

  const formatSaleDateFull = (ymd: string) => {
    const [y, m, d] = ymd.split('-').map(Number);
    if (!y || !m || !d) return ymd;
    return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', {
      timeZone: 'UTC',
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    });
  };

  const handleSaleDateChange = (nextDate: string) => {
    if (!nextDate) {
      setSaleDate(todayYMD);
      return;
    }
    if (nextDate > todayYMD) {
      addToast({
        type: 'warning',
        title: 'Future Date Not Allowed',
        description: 'You can only record sales for today or past dates.',
      });
      setSaleDate(todayYMD);
      return;
    }
    setSaleDate(nextDate);
  };

  // Pagination state
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const hasAutoSyncedRef = useRef(false);

  const barcodeInputRef = useRef<HTMLInputElement>(null);
  const settings = dbState.settings;
  const isAdmin = currentUser?.role === 'ADMIN';
  const allShops = dbState.shops || [];

  // Auto-sync once if local products are empty when opening POS
  useEffect(() => {
    if ((dbState.products || []).length === 0 && !hasAutoSyncedRef.current) {
      hasAutoSyncedRef.current = true;
      triggerSync();
    }
  }, [dbState.products, triggerSync]);

  // Shop name lookup map
  const shopNameMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const shop of allShops) {
      map.set(shop.id, shop.name);
    }
    return map;
  }, [allShops]);

  // All active products across the workspace
  const allActiveProducts = useMemo(() => {
    return (dbState.products || []).filter(
      p => (p.status || 'ACTIVE').toUpperCase() === 'ACTIVE'
    );
  }, [dbState.products]);

  // Count active products per shop for the shop selector
  const shopProductCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const p of allActiveProducts) {
      const sid = getProductShopId(p);
      if (sid) counts.set(sid, (counts.get(sid) || 0) + 1);
    }
    return counts;
  }, [allActiveProducts]);

  // Effective shop filter:
  // - Admin with selectedShopId === 'ALL' sees ALL active products across all shops
  // - Admin with a specific shop selected sees that shop's active products
  // - Seller sees their selected/assigned shop's active products
  const isViewingAllShops = isAdmin && selectedShopId === 'ALL';
  const targetShopId = isViewingAllShops
    ? 'ALL'
    : currentShop?.id ||
      (selectedShopId && selectedShopId !== 'ALL' ? selectedShopId : '') ||
      availableShops[0]?.id ||
      allShops[0]?.id ||
      '';

  const products = useMemo(() => {
    if (isViewingAllShops || !targetShopId) {
      return allActiveProducts;
    }
    return allActiveProducts.filter(p => {
      const sid = getProductShopId(p);
      return sid === targetShopId || !sid;
    });
  }, [allActiveProducts, isViewingAllShops, targetShopId]);

  // Reset category filter when shop changes so a stale category never hides products
  useEffect(() => {
    setSelectedCategory('ALL');
  }, [targetShopId]);

  // ─────────────────────────────────────────────────────────────
  // MOST-SELLING RANK MAP
  // ─────────────────────────────────────────────────────────────
  const salesCountMap = useMemo(() => {
    const map = new Map<string, number>();
    const sales = dbState.sales || [];
    for (const sale of sales) {
      if (sale.status !== 'COMPLETED') continue;
      if (!isViewingAllShops && targetShopId && sale.shopId !== targetShopId) continue;
      for (const item of sale.items || []) {
        map.set(item.productId, (map.get(item.productId) || 0) + (item.quantity || 0));
      }
    }
    return map;
  }, [dbState.sales, isViewingAllShops, targetShopId]);

  const categories = useMemo(() => {
    const all = dbState.categories || [];
    if (isViewingAllShops || !targetShopId) return all;
    return all.filter(c => c.shopId === targetShopId);
  }, [dbState.categories, isViewingAllShops, targetShopId]);

  // ─────────────────────────────────────────────────────────────
  // FILTER + SORT (most-selling first)
  // ─────────────────────────────────────────────────────────────
  const filteredProducts = useMemo(() => {
    const q = searchQuery.toLowerCase().trim();
    const tokens = q ? q.split(/\s+/) : [];

    const filtered = products.filter(p => {
      const matchesCategory = selectedCategory === 'ALL' || p.categoryId === selectedCategory;
      if (!matchesCategory) return false;
      if (tokens.length === 0) return true;
      const shopName = shopNameMap.get(getProductShopId(p)) || '';
      const hay = `${p.name || ''} ${p.sku || ''} ${p.barcode || ''} ${shopName}`.toLowerCase();
      return tokens.every(t => hay.includes(t));
    });

    return [...filtered].sort((a, b) => {
      const aSales = salesCountMap.get(a.id) || 0;
      const bSales = salesCountMap.get(b.id) || 0;
      if (bSales !== aSales) return bSales - aSales;
      if (b.currentStock !== a.currentStock) return b.currentStock - a.currentStock;
      return (a.name || '').localeCompare(b.name || '');
    });
  }, [products, selectedCategory, searchQuery, salesCountMap, shopNameMap]);

  // In-cart quick-add search results (allows adding products directly from cart panel)
  const cartSearchResults = useMemo(() => {
    const q = cartSearchQuery.toLowerCase().trim();
    if (!q) return [];
    const tokens = q.split(/\s+/);
    const activeCartShopId = cart.length > 0 ? getProductShopId(cart[0].product) : '';

    return products
      .filter(p => {
        if (activeCartShopId) {
          const sid = getProductShopId(p);
          if (sid && sid !== activeCartShopId) return false;
        }
        const hay = `${p.name || ''} ${p.sku || ''} ${p.barcode || ''}`.toLowerCase();
        return tokens.every(t => hay.includes(t));
      })
      .sort((a, b) => {
        const aInStock = a.currentStock > 0 ? 1 : 0;
        const bInStock = b.currentStock > 0 ? 1 : 0;
        if (bInStock !== aInStock) return bInStock - aInStock;
        const aSales = salesCountMap.get(a.id) || 0;
        const bSales = salesCountMap.get(b.id) || 0;
        if (bSales !== aSales) return bSales - aSales;
        return (a.name || '').localeCompare(b.name || '');
      })
      .slice(0, 12);
  }, [products, cartSearchQuery, salesCountMap, cart]);

  // Quick lookup of quantities currently in cart
  const cartQtyMap = useMemo(() => {
    const map = new Map<string, number>();
    for (const item of cart) {
      const parsed = typeof item.quantity === 'number' ? item.quantity : parseFloat(item.quantity);
      map.set(item.product.id, Number.isFinite(parsed) ? parsed : 0);
    }
    return map;
  }, [cart]);

  useEffect(() => {
    setVisibleCount(PAGE_SIZE);
  }, [searchQuery, selectedCategory, targetShopId]);

  const visibleProducts = filteredProducts.slice(0, visibleCount);
  const hasMore = filteredProducts.length > visibleCount;
  const remaining = filteredProducts.length - visibleCount;

  const handleSeeMore = () => {
    setIsLoadingMore(true);
    setTimeout(() => {
      setVisibleCount(prev => prev + PAGE_SIZE);
      setIsLoadingMore(false);
    }, 200);
  };

  const handleSeeLess = () => {
    setVisibleCount(PAGE_SIZE);
  };

  // ─────────────────────────────────────────────────────────────
  // Numeric coercion helpers — DECIMAL-AWARE
  // ─────────────────────────────────────────────────────────────
  const qtyNum = (q: number | string): number => {
    if (typeof q === 'number') return Number.isFinite(q) ? q : 0;
    const parsed = parseFloat(q);
    return Number.isFinite(parsed) ? parsed : 0;
  };

  const priceNum = (p: number | string): number => {
    if (typeof p === 'number') return Number.isFinite(p) ? p : 0;
    const parsed = parseFloat(p);
    return Number.isFinite(parsed) ? parsed : 0;
  };

  const subtotal = useMemo(() => {
    return cart.reduce(
      (sum, item) => sum + qtyNum(item.quantity) * priceNum(item.unitPrice) - item.discount,
      0
    );
  }, [cart]);

  const totalItemsCount = useMemo(() => {
    return cart.reduce((sum, item) => sum + qtyNum(item.quantity), 0);
  }, [cart]);

  const cartItemCountLabel = useMemo(() => {
    const hasDecimal = cart.some(i => isDecimalUnit(i.product.unit));
    return hasDecimal ? Number(totalItemsCount.toFixed(2)).toString() : totalItemsCount.toString();
  }, [cart, totalItemsCount]);

  const totalAmount = useMemo(() => {
    const discounted = Math.max(0, subtotal - overallDiscount);
    return Number(discounted.toFixed(2));
  }, [subtotal, overallDiscount]);

  const tenderValue = parseFloat(amountReceived) || 0;
  const changeAmount = paymentMethod === 'CASH' ? Math.max(0, tenderValue - totalAmount) : 0;

  useEffect(() => {
    if (paymentMethod === 'CASH') {
      setAmountReceived(totalAmount.toFixed(2));
    }
  }, [totalAmount, paymentMethod]);

  // ─────────────────────────────────────────────────────────────
  // Cart operations
  // ─────────────────────────────────────────────────────────────
  const addToCart = (product: Product) => {
    if (product.currentStock <= 0) {
      addToast({
        type: 'warning',
        title: 'Out of Stock',
        description: `${product.name} is currently out of stock.`,
      });
      return;
    }

    // Prevent mixing products from two different shops in the same receipt
    if (cart.length > 0) {
      const existingShopId = getProductShopId(cart[0].product);
      const nextShopId = getProductShopId(product);
      if (existingShopId && nextShopId && existingShopId !== nextShopId) {
        const existingShopName = shopNameMap.get(existingShopId) || 'current shop';
        const nextShopName = shopNameMap.get(nextShopId) || 'another shop';
        addToast({
          type: 'warning',
          title: 'Different Shop Item',
          description: `Cart has items from ${existingShopName}. Complete or clear the cart before adding items from ${nextShopName}.`,
        });
        return;
      }
    }

    setCart(prev => {
      const existing = prev.find(item => item.product.id === product.id);
      const step = stepSizeForUnit(product.unit);

      if (existing) {
        const currentQty = qtyNum(existing.quantity);
        const nextQty = round3(currentQty + step);
        if (nextQty > product.currentStock) {
          addToast({
            type: 'warning',
            title: 'Stock Limit Reached',
            description: `Only ${product.currentStock} ${product.unit} available in inventory.`,
          });
          return prev;
        }
        return prev.map(item =>
          item.product.id === product.id ? { ...item, quantity: nextQty } : item
        );
      }

      const initialQty = isDecimalUnit(product.unit)
        ? Math.min(0.25, product.currentStock)
        : 1;

      return [
        ...prev,
        {
          product,
          quantity: initialQty,
          unitPrice: product.sellingPrice,
          discount: 0,
        },
      ];
    });
  };

  const updateUnitPrice = (productId: string, rawValue: string) => {
    if (rawValue === '') {
      setCart(prev => prev.map(i => (i.product.id === productId ? { ...i, unitPrice: '' } : i)));
      return;
    }

    let cleaned = rawValue.replace(/[^0-9.]/g, '');
    const parts = cleaned.split('.');
    if (parts.length > 2) {
      cleaned = parts[0] + '.' + parts.slice(1).join('');
    }
    if (cleaned.length > 1 && cleaned[0] === '0' && cleaned[1] !== '.') {
      cleaned = cleaned.replace(/^0+/, '') || '0';
    }

    setCart(prev => prev.map(i => (i.product.id === productId ? { ...i, unitPrice: cleaned } : i)));
  };

  const handlePriceBlur = (productId: string) => {
    setCart(prev =>
      prev.map(i => {
        if (i.product.id !== productId) return i;
        const n = priceNum(i.unitPrice);
        if (i.unitPrice === '' || n <= 0) {
          return { ...i, unitPrice: i.product.sellingPrice };
        }
        return { ...i, unitPrice: n };
      })
    );
  };

  // ─────────────────────────────────────────────────────────────
  // Quantity handling — DECIMAL-AWARE
  // ─────────────────────────────────────────────────────────────
  const updateQuantity = (productId: string, rawValue: string) => {
    const item = cart.find(i => i.product.id === productId);
    if (!item) return;

    if (rawValue === '') {
      setCart(prev => prev.map(i => (i.product.id === productId ? { ...i, quantity: '' } : i)));
      return;
    }

    if (rawValue === '.' || rawValue.endsWith('.')) {
      if (/^\d*\.?\d*$/.test(rawValue)) {
        setCart(prev => prev.map(i => (i.product.id === productId ? { ...i, quantity: rawValue } : i)));
      }
      return;
    }

    if (!/^\d*\.?\d*$/.test(rawValue)) return;

    const parsed = parseFloat(rawValue);
    if (!Number.isFinite(parsed)) {
      setCart(prev => prev.map(i => (i.product.id === productId ? { ...i, quantity: rawValue } : i)));
      return;
    }

    const minQty = minQtyForUnit(item.product.unit);

    if (parsed < minQty) {
      setCart(prev => prev.map(i => (i.product.id === productId ? { ...i, quantity: rawValue } : i)));
      return;
    }

    if (parsed > item.product.currentStock) {
      addToast({
        type: 'warning',
        title: 'Stock Exceeded',
        description: `Max stock for this item is ${item.product.currentStock} ${item.product.unit}.`,
      });
      setCart(prev =>
        prev.map(i =>
          i.product.id === productId ? { ...i, quantity: item.product.currentStock } : i
        )
      );
      return;
    }

    setCart(prev => prev.map(i => (i.product.id === productId ? { ...i, quantity: rawValue } : i)));
  };

  const handleQuantityBlur = (productId: string) => {
    setCart(prev =>
      prev.map(i => {
        if (i.product.id !== productId) return i;
        const minQty = minQtyForUnit(i.product.unit);
        const n = qtyNum(i.quantity);
        const clamped = Math.min(Math.max(n, minQty), Math.max(minQty, i.product.currentStock));
        return { ...i, quantity: round3(clamped) };
      })
    );
  };

  const stepQuantity = (productId: string, delta: number) => {
    const item = cart.find(i => i.product.id === productId);
    if (!item) return;
    const step = stepSizeForUnit(item.product.unit);
    const minQty = minQtyForUnit(item.product.unit);
    const current = qtyNum(item.quantity) || minQty;
    const next = Math.max(minQty, round3(current + delta * step));
    updateQuantity(productId, String(next));
  };

  const removeFromCart = (productId: string) => {
    setCart(prev => prev.filter(i => i.product.id !== productId));
  };

  const clearCart = () => {
    setCart([]);
    setOverallDiscount(0);
    setAmountReceived('');
    setSaleNotes('');
    setCartSearchQuery('');
    setSaleDate(todayYMD);
    setIsCompactCartOpen(false);
  };

  const handleBarcodeSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const code = barcodeInput.trim();
    if (!code) return;

    const scanned = products.find(
      p =>
        (p.barcode || '') === code ||
        (p.sku || '').toLowerCase() === code.toLowerCase()
    );

    if (scanned) {
      addToCart(scanned);
      setBarcodeInput('');
      addToast({
        type: 'info',
        title: 'Item Added',
        description: `${scanned.name} added to cart.`,
      });
    } else {
      addToast({
        type: 'error',
        title: 'Barcode Not Found',
        description: `No active product found for barcode '${code}'.`,
      });
    }
  };

  // ─────────────────────────────────────────────────────────────
  // Complete Sale
  // ─────────────────────────────────────────────────────────────
  const handleCompleteSale = () => {
    if (!currentUser) return;

    if (cart.length === 0) {
      addToast({
        type: 'warning',
        title: 'Cart is Empty',
        description: 'Please add items to cart before completing sale.',
      });
      return;
    }

    const invalid = cart.find(i => {
      const q = qtyNum(i.quantity);
      return q < minQtyForUnit(i.product.unit);
    });
    if (invalid) {
      addToast({
        type: 'error',
        title: 'Invalid Quantity',
        description: `Please set a valid quantity for ${invalid.product.name} (min ${minQtyForUnit(invalid.product.unit)} ${invalid.product.unit}).`,
      });
      return;
    }

    const invalidPrice = cart.find(i => priceNum(i.unitPrice) <= 0);
    if (invalidPrice) {
      addToast({
        type: 'error',
        title: 'Invalid Price',
        description: `Please set a price greater than 0 for ${invalidPrice.product.name}.`,
      });
      return;
    }

    const tender = paymentMethod === 'CASH' ? (parseFloat(amountReceived) || 0) : totalAmount;

    if (paymentMethod === 'CASH' && tender < totalAmount) {
      addToast({
        type: 'error',
        title: 'Insufficient Payment',
        description: `Tendered cash (${formatCurrency(tender, settings.currencySymbol)}) is less than total due (${formatCurrency(totalAmount, settings.currencySymbol)}).`,
      });
      return;
    }

    if (saleDate > todayYMD) {
      addToast({
        type: 'error',
        title: 'Invalid Sale Date',
        description: 'Cannot record a sale for a future date.',
      });
      return;
    }

    // Resolve the exact shop owning the items in the cart
    const cartShopId = getProductShopId(cart[0].product);
    const effectiveSaleShopId =
      cartShopId ||
      (targetShopId !== 'ALL' ? targetShopId : '') ||
      availableShops[0]?.id ||
      allShops[0]?.id ||
      '';

    setIsProcessing(true);

    const result = SalesService.createSale(
      {
        shopId: effectiveSaleShopId,
        items: cart.map(i => ({
          productId: i.product.id,
          quantity: qtyNum(i.quantity),
          unitPrice: priceNum(i.unitPrice),
          discount: i.discount,
        })),
        paymentMethod,
        discount: overallDiscount,
        amountReceived: tender,
        notes: saleNotes,
        saleDate,
      },
      currentUser
    );

    setIsProcessing(false);

    if (result.success && result.sale) {
      addToast({
        type: 'success',
        title: isBackdated
          ? `Sale Recorded (${formatSaleDateShort(saleDate)})`
          : 'Sale Completed Successfully',
        description: isBackdated
          ? `Receipt #${result.sale.receiptNumber} saved under ${formatSaleDateFull(saleDate)}. Inventory updated.`
          : `Receipt #${result.sale.receiptNumber} generated. Inventory updated.`,
      });
      showReceipt(result.sale);
      clearCart();
    } else {
      addToast({
        type: 'error',
        title: 'Sale Failed',
        description: result.error || 'Could not complete transaction.',
      });
    }
  };

  const activeCartShopName = useMemo(() => {
    if (cart.length === 0) return '';
    const sid = getProductShopId(cart[0].product);
    return sid ? shopNameMap.get(sid) || '' : '';
  }, [cart, shopNameMap]);

  // ─────────────────────────────────────────────────────────────
  // Shared Cart & Checkout Panel
  // ─────────────────────────────────────────────────────────────
  const renderCartPanel = (showCloseButton = false) => (
    <div className="flex flex-col h-full justify-between overflow-hidden bg-slate-900">
      {/* Cart Header */}
      <div className="p-3.5 border-b border-slate-800 bg-slate-950/60 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <ShoppingCart className="w-4 h-4 text-blue-400 shrink-0" />
          <div className="min-w-0">
            <h3 className="text-xs font-bold text-white uppercase tracking-wider truncate">
              Active Sale Cart ({cartItemCountLabel} Items)
            </h3>
            {activeCartShopName && isViewingAllShops && (
              <p className="text-[10px] text-blue-400 font-medium truncate">
                Shop: {activeCartShopName}
              </p>
            )}
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {cart.length > 0 && (
            <button
              id="clear-cart-btn"
              onClick={clearCart}
              className="text-[11px] text-rose-400 hover:text-rose-300 flex items-center gap-1 font-medium transition"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Clear</span>
            </button>
          )}
          {showCloseButton && (
            <button
              type="button"
              onClick={() => {
                setCartSearchQuery('');
                setIsCompactCartOpen(false);
              }}
              className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800"
              aria-label="Close cart"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      {/* In-Cart Quick-Add Search Bar */}
      <div className="px-3 py-2.5 border-b border-slate-800 bg-slate-950/40 relative">
        <div className="relative">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            id="pos-cart-search-input"
            type="text"
            value={cartSearchQuery}
            onChange={e => setCartSearchQuery(e.target.value)}
            placeholder="Quick search to add another product..."
            autoComplete="off"
            className="w-full bg-slate-950 border border-slate-800 rounded-lg pl-8 pr-8 py-2 text-xs text-white placeholder-slate-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
          />
          {cartSearchQuery && (
            <button
              type="button"
              onClick={() => setCartSearchQuery('')}
              className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-white"
              aria-label="Clear quick search"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        {cartSearchQuery.trim() && (
          <div className="mt-2 max-h-52 overflow-y-auto rounded-lg bg-slate-950 border border-slate-700/80 divide-y divide-slate-800/80 shadow-xl">
            {cartSearchResults.length === 0 ? (
              <div className="px-3 py-4 text-center text-[11px] text-slate-500">
                No product matches &quot;{cartSearchQuery.trim()}&quot;
              </div>
            ) : (
              cartSearchResults.map(product => {
                const isOutOfStock = product.currentStock <= 0;
                const inCartQty = cartQtyMap.get(product.id) || 0;
                const decimalUnit = isDecimalUnit(product.unit);

                return (
                  <button
                    key={product.id}
                    type="button"
                    disabled={isOutOfStock}
                    onClick={() => {
                      addToCart(product);
                      setCartSearchQuery('');
                    }}
                    className={`w-full flex items-center justify-between gap-2 px-3 py-2 text-left transition ${
                      isOutOfStock
                        ? 'opacity-45 cursor-not-allowed'
                        : 'hover:bg-slate-800/80 active:bg-slate-800'
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="text-xs font-semibold text-white truncate">
                          {product.name}
                        </span>
                        {inCartQty > 0 && (
                          <span className="text-[9px] px-1.5 py-0.5 rounded bg-blue-500/20 text-blue-300 border border-blue-500/30 font-mono shrink-0">
                            ×{Number(inCartQty.toFixed(2))}
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-2 text-[10px] text-slate-400 mt-0.5 font-mono">
                        <span className="truncate">{product.sku}</span>
                        <span className={isOutOfStock ? 'text-rose-400' : 'text-slate-500'}>
                          {isOutOfStock ? 'Out of Stock' : `${product.currentStock} ${product.unit}`}
                        </span>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <span className="text-xs font-bold text-emerald-400 font-mono">
                        {formatCurrency(product.sellingPrice, settings.currencySymbol)}
                        {decimalUnit && (
                          <span className="text-[9px] text-slate-500 font-normal">/{product.unit}</span>
                        )}
                      </span>
                      <span className="w-6 h-6 rounded-md bg-blue-600/25 text-blue-300 flex items-center justify-center">
                        <Plus className="w-3.5 h-3.5" />
                      </span>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        )}
      </div>

      {/* Cart Items List */}
      <div className="flex-1 p-3 overflow-y-auto space-y-2">
        {cart.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center text-center p-6 text-slate-500">
            <ShoppingCart className="w-12 h-12 mb-3 text-slate-700" />
            <p className="text-sm font-semibold text-slate-400">Cart is Empty</p>
            <p className="text-xs text-slate-600 mt-1">
              Click products on the left, search above, or scan barcodes to begin sale.
            </p>
          </div>
        ) : (
          cart.map(item => {
            const referencePrice =
              item.product.proposedSellingPrice || item.product.sellingPrice || 0;
            const unitPriceNum = priceNum(item.unitPrice);
            const isBelowReference =
              referencePrice > 0 && unitPriceNum > 0 && unitPriceNum < referencePrice;
            const decimalUnit = isDecimalUnit(item.product.unit);

            return (
              <div
                key={item.product.id}
                className="bg-slate-950 border border-slate-800 rounded-xl p-2.5 space-y-2 transition"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 flex-1 min-w-0">
                    <ProductThumbnail
                      product={item.product}
                      size="sm"
                      onClick={() => {
                        setViewingProduct(item.product);
                        setIsViewerOpen(true);
                      }}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <h5 className="text-xs font-semibold text-white truncate">{item.product.name}</h5>
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-400 font-mono">
                          {item.product.sku}
                        </span>
                      </div>
                      <div className="flex items-center gap-2 text-[11px] text-slate-400 mt-0.5 flex-wrap">
                        <span className="font-semibold text-emerald-400 font-mono">
                          Total:{' '}
                          {formatCurrency(
                            qtyNum(item.quantity) * priceNum(item.unitPrice) - item.discount,
                            settings.currencySymbol
                          )}
                        </span>
                      </div>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => removeFromCart(item.product.id)}
                    className="p-1.5 rounded-lg text-slate-500 hover:text-rose-400 hover:bg-rose-950/40 shrink-0 transition"
                    title="Remove item"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>

                <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-slate-900">
                  <div className="flex items-center gap-1.5">
                    <label className="text-[10px] text-slate-400">Price:</label>
                    <input
                      type="text"
                      inputMode="decimal"
                      value={item.unitPrice}
                      onChange={e => updateUnitPrice(item.product.id, e.target.value)}
                      onBlur={() => handlePriceBlur(item.product.id)}
                      onFocus={e => e.target.select()}
                      className={`w-20 bg-slate-900 border rounded px-2 py-1 text-xs text-white font-mono focus:outline-none focus:ring-1 ${
                        isBelowReference
                          ? 'border-rose-500/60 focus:ring-rose-500'
                          : 'border-slate-800 focus:ring-blue-500'
                      }`}
                    />
                  </div>

                  <div className="flex items-center gap-1">
                    <label className="text-[10px] text-slate-400">Qty:</label>
                    <div className="flex items-center gap-1 bg-slate-900 border border-slate-800 rounded-lg p-0.5">
                      <button
                        type="button"
                        onClick={() => stepQuantity(item.product.id, -1)}
                        className="w-6 h-6 rounded flex items-center justify-center text-slate-400 hover:text-white hover:bg-slate-800 transition"
                      >
                        <Minus className="w-3 h-3" />
                      </button>
                      <input
                        type="text"
                        inputMode="decimal"
                        value={item.quantity}
                        onChange={e => updateQuantity(item.product.id, e.target.value)}
                        onBlur={() => handleQuantityBlur(item.product.id)}
                        onFocus={e => e.target.select()}
                        className="w-14 bg-slate-950 border border-slate-700 rounded text-center text-xs font-bold text-white font-mono py-0.5 focus:outline-none focus:ring-1 focus:ring-blue-500"
                      />
                      <button
                        type="button"
                        onClick={() => stepQuantity(item.product.id, 1)}
                        className="w-6 h-6 rounded flex items-center justify-center text-slate-400 hover:text-white hover:bg-slate-800 transition"
                      >
                        <Plus className="w-3 h-3" />
                      </button>
                    </div>
                    <span className="text-[10px] text-slate-500 font-mono min-w-[24px]">
                      {item.product.unit}
                    </span>
                  </div>
                </div>

                {decimalUnit && (
                  <div className="text-[10px] text-slate-500 italic">
                    Selling by measure — enter decimal quantity (e.g., 0.25, 1.5)
                  </div>
                )}

                {isBelowReference && (
                  <div className="flex items-center gap-1.5 text-[10px] font-semibold text-rose-400 bg-rose-500/10 px-2 py-1 rounded border border-rose-500/25 mt-1">
                    <AlertTriangle className="w-3 h-3 shrink-0" />
                    <span>Unauza chini ya Bei elekezi</span>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* Checkout Panel */}
      <div className="p-3.5 bg-slate-950 border-t border-slate-800 space-y-2.5">
        {/* Payment Method Selector */}
        <div>
          <span className="block text-[11px] font-semibold text-slate-400 uppercase tracking-wider mb-1.5">
            Payment Method
          </span>
          <div className="grid grid-cols-4 gap-1">
            {[
              { id: 'CASH', label: 'Cash', icon: DollarSign },
              { id: 'MOBILE_MONEY', label: 'Mobile', icon: Smartphone },
              { id: 'CARD', label: 'Card', icon: CreditCard },
              { id: 'BANK', label: 'Bank', icon: Landmark },
            ].map(m => {
              const Icon = m.icon;
              const active = paymentMethod === m.id;
              return (
                <button
                  key={m.id}
                  id={`pay-method-${m.id}`}
                  type="button"
                  onClick={() => setPaymentMethod(m.id as PaymentMethod)}
                  className={`flex flex-col items-center justify-center py-1.5 rounded-lg text-[10px] font-semibold border transition ${
                    active
                      ? 'bg-blue-600 border-blue-500 text-white shadow-sm'
                      : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200 hover:bg-slate-800'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5 mb-0.5" />
                  <span>{m.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Cash Tender */}
        {paymentMethod === 'CASH' && (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs">
              <span className="text-slate-400">Amount Tendered</span>
              <span className="text-slate-500 text-[10px]">Auto-filled with total</span>
            </div>

            <input
              id="tender-amount-input"
              type="number"
              step="any"
              min="0"
              value={amountReceived}
              onChange={e => setAmountReceived(e.target.value)}
              className="w-full bg-slate-900 border border-slate-800 rounded-lg px-3 py-2 text-base font-mono font-bold text-white focus:outline-none focus:ring-1 focus:ring-blue-500"
            />

            {changeAmount > 0 && (
              <div className="flex justify-between items-center px-2.5 py-1.5 rounded bg-emerald-500/10 border border-emerald-500/20 text-xs">
                <span className="text-emerald-400 font-medium">Change to Return:</span>
                <span className="text-emerald-300 font-bold font-mono text-sm">
                  {formatCurrency(changeAmount, settings.currencySymbol)}
                </span>
              </div>
            )}
          </div>
        )}

        {/* Pricing Totals Summary */}
        <div className="bg-slate-900 border border-slate-800 rounded-lg p-2.5 space-y-1 text-xs">
          <div className="flex justify-between text-slate-400">
            <span>Subtotal</span>
            <span className="font-mono">{formatCurrency(subtotal, settings.currencySymbol)}</span>
          </div>
          {overallDiscount > 0 && (
            <div className="flex justify-between text-amber-400">
              <span>Discount</span>
              <span className="font-mono">-{formatCurrency(overallDiscount, settings.currencySymbol)}</span>
            </div>
          )}
          <div className="flex justify-between text-base font-extrabold text-white pt-1.5 border-t border-slate-800">
            <span>TOTAL DUE</span>
            <span className="text-emerald-400 font-mono">
              {formatCurrency(totalAmount, settings.currencySymbol)}
            </span>
          </div>
        </div>

        {/* Sale Date Indicator in Checkout */}
        <div
          className={`flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg border text-xs ${
            isBackdated
              ? 'bg-amber-500/15 border-amber-500/40 text-amber-200'
              : 'bg-slate-900 border-slate-800 text-slate-300'
          }`}
        >
          <div className="flex items-center gap-1.5 min-w-0">
            <Calendar className={`w-3.5 h-3.5 shrink-0 ${isBackdated ? 'text-amber-400' : 'text-slate-400'}`} />
            <span className="text-[11px] font-semibold truncate">
              {isBackdated ? `Past Date: ${formatSaleDateFull(saleDate)}` : 'Sale Date: Today'}
            </span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <input
              type="date"
              max={todayYMD}
              value={saleDate}
              onChange={e => handleSaleDateChange(e.target.value)}
              aria-label="Checkout sale date"
              className={`bg-slate-950 border rounded px-2 py-1 text-[11px] font-mono text-white focus:outline-none focus:ring-1 ${
                isBackdated
                  ? 'border-amber-500/50 focus:ring-amber-400'
                  : 'border-slate-700 focus:ring-blue-500'
              }`}
            />
            {isBackdated && (
              <button
                type="button"
                onClick={() => setSaleDate(todayYMD)}
                className="p-1 rounded bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 transition"
                title="Reset to Today"
              >
                <RotateCcw className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* Complete / Record Sale Button */}
        <button
          id="complete-sale-btn"
          onClick={handleCompleteSale}
          disabled={cart.length === 0 || isProcessing}
          className="w-full py-3 rounded-xl font-bold text-sm text-white shadow-xl transition-all flex items-center justify-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed"
          style={{ backgroundColor: sellerColor.primary }}
        >
          <CheckCircle className="w-5 h-5" />
          <span>
            {isBackdated
              ? `Record Sale (${formatSaleDateShort(saleDate)}) • ${formatCurrency(totalAmount, settings.currencySymbol)}`
              : `Complete Sale (${formatCurrency(totalAmount, settings.currencySymbol)})`}
          </span>
        </button>
      </div>
    </div>
  );

  return (
    <div id="pos-terminal" className="flex-1 flex flex-col lg:flex-row overflow-hidden bg-slate-950 text-slate-100 select-none relative">
      {/* Left: Product Catalog & Search */}
      <div className="flex-1 min-w-0 flex flex-col border-r border-slate-800 overflow-hidden">
        {/* Search, Shop Filter, Date & Barcode Bar */}
        <div className="p-3.5 bg-slate-900 border-b border-slate-800 space-y-2.5">
          <div className="flex flex-wrap items-center gap-2">
            {/* Product Search */}
            <div className="relative flex-1 min-w-[200px]">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5 pointer-events-none" />
              <input
                id="pos-search-input"
                type="text"
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
                placeholder="Search products by name, SKU or barcode..."
                className="w-full bg-slate-950 border border-slate-800 rounded-lg pl-9 pr-8 py-2 text-xs text-white placeholder-slate-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-white"
                  aria-label="Clear search"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            {/* In-Page Shop Selector (Admin sees all shops + counts; multi-shop seller can switch) */}
            {isAdmin ? (
              <div className="relative flex items-center shrink-0">
                <Store className="w-3.5 h-3.5 text-amber-400 absolute left-2.5 pointer-events-none" />
                <select
                  id="pos-shop-select"
                  value={selectedShopId}
                  onChange={e => setSelectedShopId(e.target.value)}
                  className="bg-slate-950 border border-slate-700 hover:border-slate-600 rounded-lg pl-8 pr-7 py-2 text-xs font-semibold text-slate-200 focus:outline-none focus:ring-1 focus:ring-blue-500 cursor-pointer appearance-none"
                  title="Filter POS products by shop"
                >
                  <option value="ALL">All Shops ({allActiveProducts.length})</option>
                  {allShops.map(shop => (
                    <option key={shop.id} value={shop.id}>
                      {shop.name} ({shopProductCounts.get(shop.id) || 0})
                    </option>
                  ))}
                </select>
                <ChevronDown className="w-3.5 h-3.5 text-slate-400 absolute right-2 pointer-events-none" />
              </div>
            ) : availableShops.length > 1 ? (
              <div className="relative flex items-center shrink-0">
                <Store className="w-3.5 h-3.5 text-blue-400 absolute left-2.5 pointer-events-none" />
                <select
                  id="pos-seller-shop-select"
                  value={targetShopId}
                  onChange={e => setSelectedShopId(e.target.value)}
                  className="bg-slate-950 border border-blue-700/60 rounded-lg pl-8 pr-7 py-2 text-xs font-semibold text-blue-300 focus:outline-none focus:ring-1 focus:ring-blue-500 cursor-pointer appearance-none"
                >
                  {availableShops.map(shop => (
                    <option key={shop.id} value={shop.id}>
                      {shop.name} ({shopProductCounts.get(shop.id) || 0})
                    </option>
                  ))}
                </select>
                <ChevronDown className="w-3.5 h-3.5 text-blue-400 absolute right-2 pointer-events-none" />
              </div>
            ) : null}

            {/* Sale Date button */}
            <button
              id="pos-sale-date-btn"
              type="button"
              onClick={() => setShowDatePicker(prev => !prev)}
              className={`flex items-center gap-1.5 px-2.5 py-2 rounded-lg border text-xs font-semibold transition shrink-0 ${
                isBackdated
                  ? 'bg-amber-500/20 border-amber-500/50 text-amber-300 hover:bg-amber-500/30'
                  : showDatePicker
                  ? 'bg-blue-600/20 border-blue-500/50 text-blue-300'
                  : 'bg-slate-800 border-slate-700 text-slate-300 hover:text-white hover:bg-slate-700'
              }`}
              title="Select sale date (today or past date)"
            >
              <Calendar className="w-4 h-4 shrink-0" />
              <span className="whitespace-nowrap">{formatSaleDateShort(saleDate)}</span>
            </button>

            {/* Compact barcode toggle for smaller widths */}
            <button
              type="button"
              onClick={() => setShowCompactBarcode(prev => !prev)}
              className="xl:hidden p-2 rounded-lg bg-slate-800 text-slate-300 border border-slate-700 hover:text-white shrink-0"
              title="Scan barcode"
            >
              <Barcode className="w-4 h-4" />
            </button>

            {/* Full Barcode Input on wide desktop */}
            <form onSubmit={handleBarcodeSubmit} className="hidden xl:flex relative w-44 shrink-0">
              <Barcode className="w-4 h-4 text-slate-400 absolute left-3 top-2.5 pointer-events-none" />
              <input
                ref={barcodeInputRef}
                id="pos-barcode-input"
                type="text"
                value={barcodeInput}
                onChange={e => setBarcodeInput(e.target.value)}
                placeholder="Scan barcode [Enter]"
                className="w-full bg-slate-950 border border-slate-800 rounded-lg pl-9 pr-3 py-2 text-xs text-white placeholder-slate-500 focus:outline-none focus:ring-1 focus:ring-emerald-500"
              />
            </form>
          </div>

          {/* Expandable Barcode Bar on medium/compact widths */}
          {showCompactBarcode && (
            <form onSubmit={handleBarcodeSubmit} className="xl:hidden flex items-center gap-2">
              <div className="relative flex-1">
                <Barcode className="w-4 h-4 text-slate-400 absolute left-3 top-2.5 pointer-events-none" />
                <input
                  type="text"
                  value={barcodeInput}
                  onChange={e => setBarcodeInput(e.target.value)}
                  placeholder="Enter or scan barcode [Enter]"
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg pl-9 pr-3 py-2 text-xs text-white focus:outline-none focus:ring-1 focus:ring-emerald-500"
                  autoFocus
                />
              </div>
              <button
                type="submit"
                className="px-3 py-2 bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold rounded-lg"
              >
                Scan
              </button>
            </form>
          )}

          {/* Calendar / Past Sale Date Picker Panel */}
          {showDatePicker && (
            <div className="p-2.5 rounded-lg bg-slate-950 border border-slate-800 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-200">
                  <Calendar className="w-3.5 h-3.5 text-blue-400" />
                  <span>Sale Date</span>
                </div>
                <button
                  type="button"
                  onClick={() => setShowDatePicker(false)}
                  className="p-1 rounded text-slate-400 hover:text-white hover:bg-slate-800"
                  title="Close"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setSaleDate(todayYMD);
                    setShowDatePicker(false);
                  }}
                  className={`px-2.5 py-1.5 rounded-lg text-[11px] font-semibold border transition ${
                    saleDate === todayYMD
                      ? 'bg-blue-600 border-blue-500 text-white'
                      : 'bg-slate-900 border-slate-800 text-slate-300 hover:bg-slate-800'
                  }`}
                >
                  Today
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSaleDate(yesterdayYMD);
                    setShowDatePicker(false);
                  }}
                  className={`px-2.5 py-1.5 rounded-lg text-[11px] font-semibold border transition ${
                    isYesterday
                      ? 'bg-amber-600 border-amber-500 text-white'
                      : 'bg-slate-900 border-slate-800 text-amber-300 hover:bg-amber-500/15 hover:border-amber-500/40'
                  }`}
                >
                  Yesterday
                </button>
                <div className="flex-1 min-w-[145px]">
                  <input
                    id="pos-sale-date-input"
                    type="date"
                    max={todayYMD}
                    value={saleDate}
                    onChange={e => handleSaleDateChange(e.target.value)}
                    className="w-full bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs font-mono text-white focus:outline-none focus:ring-1 focus:ring-amber-500"
                  />
                </div>
              </div>

              <p className="text-[10px] text-slate-500">
                Pick yesterday or any past date to record a missed sale — it will appear under that date in Sales Transactions.
              </p>
            </div>
          )}

          {/* Backdated banner */}
          {isBackdated && !showDatePicker && (
            <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-amber-500/15 border border-amber-500/35 text-[11px] text-amber-200">
              <div className="flex items-center gap-1.5 min-w-0">
                <Calendar className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                <span className="truncate">
                  Recording sales for{' '}
                  <strong className="text-amber-100">{formatSaleDateFull(saleDate)}</strong>
                </span>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => setShowDatePicker(true)}
                  className="px-2 py-0.5 rounded bg-amber-500/20 hover:bg-amber-500/30 text-amber-200 font-semibold transition"
                >
                  Change
                </button>
                <button
                  type="button"
                  onClick={() => setSaleDate(todayYMD)}
                  className="px-2 py-0.5 rounded bg-slate-900/80 hover:bg-slate-800 text-slate-200 font-semibold flex items-center gap-1 transition"
                >
                  <RotateCcw className="w-3 h-3" />
                  <span>Today</span>
                </button>
              </div>
            </div>
          )}

          {/* Category Filter Chips */}
          {categories.length > 0 && (
            <div className="flex items-center gap-1.5 overflow-x-auto pb-1 text-xs">
              <button
                onClick={() => setSelectedCategory('ALL')}
                className={`px-3 py-1 rounded-lg whitespace-nowrap text-xs font-semibold transition ${
                  selectedCategory === 'ALL'
                    ? 'bg-blue-600 text-white shadow'
                    : 'bg-slate-800 text-slate-400 hover:text-slate-200 hover:bg-slate-700'
                }`}
              >
                All Categories ({products.length})
              </button>
              {categories.map(cat => {
                const count = products.filter(p => p.categoryId === cat.id).length;
                return (
                  <button
                    key={cat.id}
                    onClick={() => setSelectedCategory(cat.id)}
                    className={`px-3 py-1 rounded-lg whitespace-nowrap text-xs font-semibold transition ${
                      selectedCategory === cat.id
                        ? 'bg-blue-600 text-white shadow'
                        : 'bg-slate-800 text-slate-400 hover:text-slate-200 hover:bg-slate-700'
                    }`}
                  >
                    {cat.name} ({count})
                  </button>
                );
              })}
            </div>
          )}

          {/* Result count + hint */}
          {filteredProducts.length > 0 && (
            <div className="flex items-center justify-between text-[11px] text-slate-500">
              <span className="flex items-center gap-1.5">
                <TrendingUp className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                Showing{' '}
                <span className="text-slate-200 font-semibold">
                  {Math.min(visibleCount, filteredProducts.length)}
                </span>{' '}
                of{' '}
                <span className="text-slate-200 font-semibold">{filteredProducts.length}</span>{' '}
                {searchQuery ? 'matching products' : 'active products (top sellers first)'}
              </span>
            </div>
          )}
        </div>

        {/* Product List (Matches updated mobile list layout, optimized for PC) */}
        <div className="flex-1 p-3 sm:p-4 overflow-y-auto pb-24 lg:pb-4">
          {filteredProducts.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-center p-8 text-slate-500">
              {syncStatus.state === 'SYNCING' ? (
                <>
                  <Loader2 className="w-9 h-9 mb-3 text-blue-400 animate-spin" />
                  <p className="text-sm font-medium text-slate-300">Syncing live products...</p>
                  <p className="text-xs text-slate-500 mt-1">Loading product catalog from live database.</p>
                </>
              ) : allActiveProducts.length === 0 ? (
                <>
                  <Layers className="w-10 h-10 mb-2 opacity-40" />
                  <p className="text-sm font-medium text-slate-300">No products loaded yet</p>
                  <p className="text-xs text-slate-500 mt-1">
                    Click below to pull live products from the database.
                  </p>
                  <button
                    type="button"
                    onClick={() => triggerSync()}
                    className="mt-4 inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold shadow transition"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>Sync Live Products</span>
                  </button>
                </>
              ) : products.length === 0 && !isViewingAllShops ? (
                <>
                  <Store className="w-10 h-10 mb-2 text-amber-400/60" />
                  <p className="text-sm font-medium text-slate-300">
                    No active products in {shopNameMap.get(targetShopId) || 'selected shop'}
                  </p>
                  <p className="text-xs text-slate-500 mt-1">
                    {allActiveProducts.length} active products exist across other shops.
                  </p>
                  {isAdmin && (
                    <button
                      type="button"
                      onClick={() => setSelectedShopId('ALL')}
                      className="mt-4 inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold shadow transition"
                    >
                      <Store className="w-3.5 h-3.5" />
                      <span>Show All Shops ({allActiveProducts.length})</span>
                    </button>
                  )}
                </>
              ) : (
                <>
                  <Layers className="w-10 h-10 mb-2 opacity-40" />
                  <p className="text-sm font-medium text-slate-400">No products match your search</p>
                  <p className="text-xs text-slate-600 mt-1">
                    Try another keyword, clear filters, or scan a barcode.
                  </p>
                  {(searchQuery || selectedCategory !== 'ALL') && (
                    <button
                      type="button"
                      onClick={() => {
                        setSearchQuery('');
                        setSelectedCategory('ALL');
                      }}
                      className="mt-3 px-3.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold transition"
                    >
                      Clear Search &amp; Filters
                    </button>
                  )}
                </>
              )}
            </div>
          ) : (
            <>
              <div className="rounded-xl border border-slate-800 bg-slate-900 divide-y divide-slate-800/80 overflow-hidden shadow-lg">
                {visibleProducts.map(product => {
                  const isOutOfStock = product.currentStock <= 0;
                  const isLowStock =
                    product.currentStock > 0 && product.currentStock <= product.minStock;
                  const unitsSold = salesCountMap.get(product.id) || 0;
                  const decimalUnit = isDecimalUnit(product.unit);
                  const inCartQty = cartQtyMap.get(product.id) || 0;
                  const prodShopName = shopNameMap.get(getProductShopId(product));

                  return (
                    <div
                      key={product.id}
                      id={`pos-product-${product.id}`}
                      onClick={() => !isOutOfStock && addToCart(product)}
                      className={`px-3.5 py-2.5 flex items-center gap-3 transition-colors group ${
                        isOutOfStock
                          ? 'bg-slate-900/40 opacity-50 cursor-not-allowed'
                          : 'hover:bg-slate-800/60 active:bg-slate-800 cursor-pointer'
                      }`}
                    >
                      <div
                        className="shrink-0"
                        onClick={e => {
                          e.stopPropagation();
                          setViewingProduct(product);
                          setIsViewerOpen(true);
                        }}
                      >
                        <ProductThumbnail product={product} size="sm" />
                      </div>

                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2">
                          <h4
                            className="text-xs sm:text-sm font-semibold text-white truncate group-hover:text-blue-300 transition-colors"
                            title={product.name}
                          >
                            {product.name}
                          </h4>
                          {inCartQty > 0 && (
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-blue-500/20 text-blue-300 border border-blue-500/30 font-mono font-bold shrink-0">
                              In cart: {Number(inCartQty.toFixed(2))}
                            </span>
                          )}
                        </div>

                        <div className="flex items-center flex-wrap gap-x-2 gap-y-1 mt-0.5">
                          <span className="text-[10px] font-mono text-slate-400 truncate">
                            {product.sku}
                          </span>

                          {isViewingAllShops && prodShopName && (
                            <span className="text-[9px] px-1.5 py-0.5 rounded bg-indigo-500/15 text-indigo-300 border border-indigo-500/25 font-medium">
                              {prodShopName}
                            </span>
                          )}

                          {isOutOfStock ? (
                            <span className="text-[9px] px-1.5 py-0.5 rounded bg-rose-500/20 text-rose-400 border border-rose-500/30 font-semibold">
                              Out of Stock
                            </span>
                          ) : isLowStock ? (
                            <span className="text-[9px] px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-400 border border-amber-500/30 font-semibold">
                              {product.currentStock} {product.unit}
                            </span>
                          ) : (
                            <span className="text-[9px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-300">
                              {product.currentStock} {product.unit}
                            </span>
                          )}

                          {unitsSold > 0 && (
                            <span
                              className="text-[9px] px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-400 border border-emerald-500/25 font-bold"
                              title={`${unitsSold} units sold historically`}
                            >
                              🔥 {Number(unitsSold.toFixed(2))}
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center gap-3 shrink-0">
                        <div className="text-right">
                          <div className="text-xs sm:text-sm font-bold text-emerald-400 font-mono whitespace-nowrap">
                            {formatCurrency(product.sellingPrice, settings.currencySymbol)}
                          </div>
                          {decimalUnit && (
                            <div className="text-[9px] text-slate-500 font-mono">
                              per {product.unit}
                            </div>
                          )}
                        </div>

                        <button
                          type="button"
                          disabled={isOutOfStock}
                          onClick={e => {
                            e.stopPropagation();
                            addToCart(product);
                          }}
                          className="w-8 h-8 rounded-lg bg-blue-600/20 hover:bg-blue-600 group-hover:bg-blue-600 text-blue-300 group-hover:text-white flex items-center justify-center transition disabled:opacity-30 disabled:cursor-not-allowed shrink-0"
                          title="Add to cart"
                        >
                          <Plus className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>

              {filteredProducts.length > PAGE_SIZE && (
                <div className="mt-4 pt-4 border-t border-slate-800/60 flex flex-wrap items-center justify-between gap-3">
                  <div className="text-[11px] text-slate-500">
                    Showing{' '}
                    <span className="text-slate-300 font-semibold">
                      {Math.min(visibleCount, filteredProducts.length)}
                    </span>{' '}
                    of{' '}
                    <span className="text-slate-300 font-semibold">{filteredProducts.length}</span>{' '}
                    products
                  </div>
                  <div className="flex items-center gap-2">
                    {visibleCount > PAGE_SIZE && (
                      <button
                        type="button"
                        onClick={handleSeeLess}
                        className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-semibold transition"
                      >
                        Show Less
                      </button>
                    )}
                    {hasMore && (
                      <button
                        type="button"
                        onClick={handleSeeMore}
                        disabled={isLoadingMore}
                        className="flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 active:bg-blue-700 text-white text-xs font-semibold shadow transition disabled:opacity-60 disabled:cursor-wait"
                      >
                        {isLoadingMore ? (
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
            </>
          )}
        </div>
      </div>

      {/* Compact Floating Cart Bar for narrow preview widths (< lg) */}
      {cart.length > 0 && !isCompactCartOpen && (
        <div className="lg:hidden fixed bottom-4 left-4 right-4 z-30">
          <button
            id="compact-view-cart-bar"
            type="button"
            onClick={() => setIsCompactCartOpen(true)}
            className="w-full p-3 rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 text-white shadow-2xl flex items-center justify-between font-semibold text-xs border border-blue-400/30"
          >
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-lg bg-white/20 flex items-center justify-center font-mono font-bold">
                {cartItemCountLabel}
              </div>
              <div className="text-left">
                <div className="text-[11px] text-blue-100 flex items-center gap-1.5">
                  <span>Active Sale Cart</span>
                  {isBackdated && (
                    <span className="px-1.5 py-0.5 rounded bg-amber-400/25 text-amber-200 text-[9px] font-bold">
                      {formatSaleDateShort(saleDate)}
                    </span>
                  )}
                </div>
                <div className="text-sm font-extrabold font-mono text-white">
                  {formatCurrency(totalAmount, settings.currencySymbol)}
                </div>
              </div>
            </div>

            <div className="flex items-center gap-1.5 bg-white/20 px-3 py-1.5 rounded-lg text-xs font-bold">
              <span>Checkout</span>
              <ChevronUp className="w-4 h-4" />
            </div>
          </button>
        </div>
      )}

      {/* Compact Cart Drawer for narrow preview widths (< lg) */}
      {isCompactCartOpen && (
        <div className="lg:hidden fixed inset-0 z-50 flex flex-col justify-end bg-slate-950/80 backdrop-blur-sm">
          <div
            className="fixed inset-0"
            onClick={() => {
              setCartSearchQuery('');
              setIsCompactCartOpen(false);
            }}
          />
          <div className="relative bg-slate-900 border-t border-slate-800 rounded-t-2xl h-[86vh] flex flex-col shadow-2xl z-10 overflow-hidden">
            {renderCartPanel(true)}
          </div>
        </div>
      )}

      {/* Desktop Right Sidebar: Cart, Quick-Add Search, Tender & Checkout */}
      <div className="hidden lg:flex w-[380px] xl:w-[420px] bg-slate-900 flex-col justify-between shrink-0 overflow-hidden border-l border-slate-800">
        {renderCartPanel(false)}
      </div>

      {/* Product Image Gallery / Viewer Modal */}
      <ProductImageViewerModal
        product={viewingProduct}
        isOpen={isViewerOpen}
        onClose={() => setIsViewerOpen(false)}
        currencySymbol={settings.currencySymbol}
      />
    </div>
  );
};
