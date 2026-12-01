import React, { useState, useEffect, useMemo } from 'react';
import {
  Search,
  Receipt,
  Calendar,
  Ban,
  X,
  RotateCcw,
  FileDown,
  Download,
  Pencil,
  Check,
  Clock,
  RefreshCw,
  ChevronDown,
  Loader2,
  DollarSign,
  Smartphone,
  CreditCard,
  Landmark,
} from 'lucide-react';
import { useApp } from '../../context/AppContext';
import { SalesService, CartItemInput } from '../../services/salesService';
import { CloudflareApi } from '../../services/cloudflareApi';
import { SyncService } from '../../services/syncService';
import { downloadSalesReportPdf } from '../../services/pdfService';
import { saveDocumentFile } from '../../services/documentStorageService';
import { Sale, SaleEditRequest, PaymentMethod } from '../../types';
import {
  formatCurrency,
  formatDateTime,
  toEATYMD,
  getEATDateOffsetYMD,
  getEATMonthStartYMD,
} from '../../utils/formatters';

type DatePreset = 'TODAY' | 'YESTERDAY' | 'WEEK' | 'MONTH' | 'CUSTOM';
const PAGE_SIZE = 50;

export const AdminSales: React.FC = () => {
  const { currentUser, showReceipt, dbState, addToast } = useApp();
  const [searchQuery, setSearchQuery] = useState('');
  const [sellerFilter, setSellerFilter] = useState('ALL');
  const [paymentFilter, setPaymentFilter] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [shopFilter, setShopFilter] = useState('ALL');
  const [datePreset, setDatePreset] = useState<DatePreset>('TODAY');
  // Initialize immediately with today's EAT date so first render never mounts all historical rows
  const [startDate, setStartDate] = useState<string>(() => toEATYMD());
  const [endDate, setEndDate] = useState<string>(() => toEATYMD());
  const [isPrinting, setIsPrinting] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);

  // Void Sale Dialog
  const [voidingSale, setVoidingSale] = useState<Sale | null>(null);
  const [voidReason, setVoidReason] = useState('');
  const [isVoiding, setIsVoiding] = useState(false);

  // Edit Sale Dialog
  const [editingSale, setEditingSale] = useState<Sale | null>(null);
  const [editItems, setEditItems] = useState<CartItemInput[]>([]);
  const [editPaymentMethod, setEditPaymentMethod] = useState<PaymentMethod>('CASH');
  const [editReason, setEditReason] = useState('');
  const [isEditing, setIsEditing] = useState(false);

  // Show pending edit requests
  const [showEditRequests, setShowEditRequests] = useState(false);

  // ---------- Date helpers (East Africa Time, UTC+3) ----------
  const computePresetRange = (
    preset: DatePreset
  ): { start: string; end: string } | null => {
    const todayStr = toEATYMD();

    if (preset === 'TODAY') {
      return { start: todayStr, end: todayStr };
    }

    if (preset === 'YESTERDAY') {
      const yesterdayStr = getEATDateOffsetYMD(-1);
      return { start: yesterdayStr, end: yesterdayStr };
    }

    if (preset === 'WEEK') {
      return { start: getEATDateOffsetYMD(-6), end: todayStr };
    }

    if (preset === 'MONTH') {
      return { start: getEATMonthStartYMD(), end: todayStr };
    }

    return null; // CUSTOM
  };

  // Apply preset → compute start/end (except CUSTOM)
  useEffect(() => {
    if (datePreset === 'CUSTOM') return;
    const range = computePresetRange(datePreset);
    if (range) {
      setStartDate(range.start);
      setEndDate(range.end);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [datePreset]);

  // Reset pagination whenever filters change
  useEffect(() => {
    setVisibleCount(PAGE_SIZE);
  }, [searchQuery, sellerFilter, paymentFilter, statusFilter, shopFilter, startDate, endDate]);

  const settings = dbState.settings;
  const shops = dbState.shops || [];
  const products = dbState.products || [];

  const sellers = useMemo(
    () => (dbState.users || []).filter(u => u.role === 'SELLER'),
    [dbState.users]
  );

  const pendingRequests = useMemo(() => {
    if (!currentUser) return [];
    const editRequests = SalesService.getSaleEditRequests(currentUser);
    return editRequests.filter(r => r.status === 'PENDING');
  }, [dbState.saleEditRequests, currentUser]);

  const sales = useMemo(() => {
    if (!currentUser) return [];
    return SalesService.getSales(
      {
        search: searchQuery,
        sellerId: sellerFilter === 'ALL' ? undefined : sellerFilter,
        paymentMethod: paymentFilter === 'ALL' ? undefined : (paymentFilter as any),
        status: statusFilter === 'ALL' ? undefined : (statusFilter as any),
        shopId: shopFilter === 'ALL' ? undefined : shopFilter,
        startDate: startDate || undefined,
        endDate: endDate || undefined,
      },
      currentUser
    );
  }, [
    dbState.sales,
    searchQuery,
    sellerFilter,
    paymentFilter,
    statusFilter,
    shopFilter,
    startDate,
    endDate,
    currentUser,
  ]);

  const { totalVolume, totalProfit } = useMemo(() => {
    let volume = 0;
    let profit = 0;
    for (const s of sales) {
      if (s.status === 'COMPLETED') {
        volume += s.total;
        profit += s.grossProfit;
      }
    }
    return { totalVolume: volume, totalProfit: profit };
  }, [sales]);

  const visibleSales = useMemo(() => sales.slice(0, visibleCount), [sales, visibleCount]);
  const hasMoreSales = sales.length > visibleCount;
  const remainingSales = sales.length - visibleCount;

  // Permission check: Admin OR Seller with canEditSales/canDeleteSales (strictly AFTER all hooks)
  if (!currentUser) return null;
  if (
    currentUser.role !== 'ADMIN' &&
    !currentUser.permissions?.canEditSales &&
    !currentUser.permissions?.canDeleteSales
  ) {
    return null;
  }

  // Permission flags
  const canEditSale = currentUser.role === 'ADMIN' || currentUser.permissions?.canEditSales;
  const canVoidSale = currentUser.role === 'ADMIN' || currentUser.permissions?.canDeleteSales;
  const isAdmin = currentUser.role === 'ADMIN';

  // Manual refresh
  const refreshEditRequests = async () => {
    setIsRefreshing(true);
    try {
      const online = await CloudflareApi.checkConnection();
      if (!online) {
        addToast({ type: 'error', title: 'Offline', description: 'Cannot refresh while offline.' });
        return;
      }

      const pullResult = await CloudflareApi.pullSync();
      if (pullResult.success && pullResult.data) {
        SyncService.applyCloudData(pullResult.data);
        addToast({ type: 'success', title: 'Refreshed', description: 'Sales & edit requests updated.' });
      }
    } catch (error) {
      console.log('Refresh error:', error);
      addToast({ type: 'error', title: 'Refresh Failed', description: 'Could not refresh data.' });
    } finally {
      setIsRefreshing(false);
    }
  };

  const selectedShopName =
    shopFilter === 'ALL' ? 'All Shops' : shops.find(s => s.id === shopFilter)?.name || 'Unknown Shop';

  const handleExecuteVoid = () => {
    if (!voidingSale || !currentUser) return;
    if (!voidReason.trim()) {
      addToast({
        type: 'warning',
        title: 'Reason Required',
        description: 'Please provide a reason for cancelling this sale.',
      });
      return;
    }

    setIsVoiding(true);
    const res = SalesService.voidSale(voidingSale.id, voidReason, currentUser);
    setIsVoiding(false);

    if (res.success) {
      addToast({
        type: 'success',
        title: 'Sale Voided & Inventory Restored',
        description: `Receipt #${voidingSale.receiptNumber} marked voided. All product quantities were returned to stock.`,
      });
      setVoidingSale(null);
      setVoidReason('');
    } else {
      addToast({
        type: 'error',
        title: 'Void Failed',
        description: res.error || 'Could not void transaction.',
      });
    }
  };

  const openEditSale = (sale: Sale) => {
    setEditingSale(sale);
    setEditItems(
      sale.items.map(item => ({
        productId: item.productId,
        quantity: item.quantity,
        unitPrice: item.unitPrice,
        discount: item.discount || 0,
      }))
    );
    setEditPaymentMethod(sale.paymentMethod || 'CASH');
    setEditReason('');
  };

  const handleSaveEdit = () => {
    if (!editingSale || !currentUser) return;

    setIsEditing(true);
    const result = SalesService.requestSaleEdit(
      editingSale.id,
      editItems,
      editReason || 'Admin correction',
      currentUser,
      editPaymentMethod
    );
    setIsEditing(false);

    if (result.success) {
      addToast({
        type: 'success',
        title: result.requiresApproval ? 'Edit Request Sent' : 'Sale Edited Successfully',
        description: result.requiresApproval
          ? 'Your edit request has been sent for admin approval.'
          : `Receipt #${editingSale.receiptNumber} updated. Stock recalculated.`,
      });
      setEditingSale(null);
      setEditItems([]);
      setEditReason('');
    } else {
      addToast({
        type: 'error',
        title: 'Edit Failed',
        description: result.error || 'Could not edit sale.',
      });
    }
  };

  const handleReviewRequest = (request: SaleEditRequest, action: 'APPROVE' | 'REJECT') => {
    if (!currentUser) return;

    const reviewNote = action === 'REJECT' ? 'Rejected by admin' : undefined;
    const result = SalesService.reviewSaleEdit(request.id, action, currentUser, reviewNote);

    if (result.success) {
      addToast({
        type: 'success',
        title: action === 'APPROVE' ? 'Edit Approved' : 'Edit Rejected',
        description:
          action === 'APPROVE'
            ? 'Sale edit approved. Stock recalculated.'
            : 'Sale edit request rejected.',
      });
    } else {
      addToast({
        type: 'error',
        title: 'Review Failed',
        description: result.error || 'Could not process review.',
      });
    }
  };

  const handleDownloadPdf = async () => {
    setIsPrinting(true);
    try {
      const result = await downloadSalesReportPdf({
        sales,
        shopName: selectedShopName,
        startDate,
        endDate,
        totalVolume,
        totalProfit,
        settings,
      });
      addToast({
        type: result.success ? 'success' : 'error',
        title: result.success ? 'Sales PDF Downloaded' : 'PDF Download Failed',
        description: result.success
          ? `Saved to ${result.path}`
          : result.error || 'Could not generate sales PDF.',
      });
    } finally {
      setIsPrinting(false);
    }
  };

  const handleExportCSV = async () => {
    let csv = `Sales Report - ${selectedShopName}\n`;
    csv += `Generated: ${formatDateTime(new Date().toISOString())} EAT\n\n`;
    csv += `Receipt #,Date,Shop,Seller,Products,Payment,Status,Total,Profit\n`;

    sales.forEach(sale => {
      const products = (sale.items || []).map(i => `${i.quantity}x ${i.productName}`).join('; ');
      csv += `"${sale.receiptNumber}","${formatDateTime(sale.createdAt)}","${sale.shopName || ''}","${sale.sellerName}","${products}","${sale.paymentMethod}","${sale.status}",${sale.total},${sale.status === 'COMPLETED' ? sale.grossProfit : 0}\n`;
    });

    const fileName = `sales_report_${selectedShopName
      .toLowerCase()
      .replace(/\s+/g, '_')}_${toEATYMD()}.csv`;
    const result = await saveDocumentFile(csv, fileName, 'text/csv;charset=utf-8', true);
    addToast({
      type: result.success ? 'success' : 'error',
      title: result.success ? 'CSV Saved' : 'Export Failed',
      description: result.success
        ? `Saved to ${result.path}`
        : result.error || 'Could not save CSV report.',
    });
  };

  const hasActiveFilters =
    searchQuery ||
    sellerFilter !== 'ALL' ||
    paymentFilter !== 'ALL' ||
    statusFilter !== 'ALL' ||
    shopFilter !== 'ALL' ||
    datePreset !== 'TODAY' ||
    (datePreset === 'CUSTOM' && (startDate || endDate));

  // Colored presets config
  const presets: { id: DatePreset; label: string; activeClass: string; idleClass: string }[] = [
    {
      id: 'TODAY',
      label: 'Today',
      activeClass: 'bg-blue-600 border-blue-500 text-white shadow-md shadow-blue-500/30',
      idleClass: 'bg-blue-500/10 border-blue-500/30 text-blue-300 hover:bg-blue-500/20',
    },
    {
      id: 'YESTERDAY',
      label: 'Yesterday',
      activeClass: 'bg-cyan-600 border-cyan-500 text-white shadow-md shadow-cyan-500/30',
      idleClass: 'bg-cyan-500/10 border-cyan-500/30 text-cyan-300 hover:bg-cyan-500/20',
    },
    {
      id: 'WEEK',
      label: 'Week',
      activeClass: 'bg-emerald-600 border-emerald-500 text-white shadow-md shadow-emerald-500/30',
      idleClass: 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300 hover:bg-emerald-500/20',
    },
    {
      id: 'MONTH',
      label: 'Month',
      activeClass: 'bg-violet-600 border-violet-500 text-white shadow-md shadow-violet-500/30',
      idleClass: 'bg-violet-500/10 border-violet-500/30 text-violet-300 hover:bg-violet-500/20',
    },
    {
      id: 'CUSTOM',
      label: 'Custom',
      activeClass: 'bg-amber-500 border-amber-400 text-white shadow-md shadow-amber-500/30',
      idleClass: 'bg-amber-500/10 border-amber-500/30 text-amber-300 hover:bg-amber-500/20',
    },
  ];

  return (
    <div id="admin-sales-view" className="flex-1 p-6 bg-slate-950 text-slate-100 overflow-y-auto">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4 mb-6 pb-4 border-b border-slate-800">
        <div>
          <h2 className="text-xl font-bold text-white tracking-tight">Sales & Transaction Management</h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Audit store sales, filter by cashier or payment gateway, and manage voiding/cancellations
          </p>
        </div>

        <div className="flex items-center gap-3">
          <div className="p-3 bg-slate-900 border border-slate-800 rounded-xl text-right">
            <span className="text-[10px] text-slate-400 font-semibold uppercase tracking-wider block">
              Completed Revenue
            </span>
            <span className="text-base font-bold text-emerald-400 font-mono">
              {formatCurrency(totalVolume, settings.currencySymbol)}
            </span>
          </div>

          <div className="p-3 bg-slate-900 border border-slate-800 rounded-xl text-right">
            <span className="text-[10px] text-slate-400 font-semibold uppercase tracking-wider block">
              Gross Profit
            </span>
            <span className="text-base font-bold text-blue-400 font-mono">
              {formatCurrency(totalProfit, settings.currencySymbol)}
            </span>
          </div>

          <div className="flex gap-2">
            <button
              onClick={handleDownloadPdf}
              disabled={isPrinting}
              className="flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold shadow transition disabled:opacity-50"
            >
              {isPrinting ? <Loader2 className="w-4 h-4 animate-spin" /> : <FileDown className="w-4 h-4" />}
              <span>{isPrinting ? 'Saving PDF...' : 'Download PDF'}</span>
            </button>
            <button
              onClick={handleExportCSV}
              className="flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-xs font-semibold transition"
            >
              <Download className="w-4 h-4" />
              <span>Export CSV</span>
            </button>
          </div>
        </div>
      </div>

      {/* Pending Edit Requests */}
      {canEditSale && (
        <div className="mb-5 p-4 bg-amber-500/10 border border-amber-500/30 rounded-xl">
          <div className="flex items-center justify-between mb-3">
            <h3 className="text-sm font-bold text-amber-300 flex items-center gap-2">
              <Clock className="w-4 h-4" />
              Pending Edit Requests ({pendingRequests.length})
            </h3>
            <div className="flex items-center gap-2">
              <button
                onClick={refreshEditRequests}
                disabled={isRefreshing}
                className="flex items-center gap-1 text-xs text-blue-400 hover:text-blue-300 transition"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
                {isRefreshing ? 'Refreshing...' : 'Refresh'}
              </button>
              <button
                onClick={() => setShowEditRequests(!showEditRequests)}
                className="text-xs text-slate-400 hover:text-white transition"
              >
                {showEditRequests ? 'Hide' : 'Show'}
              </button>
            </div>
          </div>

          {showEditRequests && pendingRequests.length > 0 && pendingRequests.map(request => (
            <div key={request.id} className="p-3 bg-slate-950 rounded-lg border border-slate-800 mb-2">
              <div className="flex justify-between items-start">
                <div className="flex-1">
                  <div className="flex items-center gap-2 mb-1">
                    <span className="font-semibold text-white text-xs">From: {request.requestedByName}</span>
                    <span className="text-[10px] text-slate-500">{formatDateTime(request.createdAt)}</span>
                  </div>
                  <p className="text-xs text-slate-400 mb-1">
                    <strong>Reason:</strong> {request.reason}
                  </p>
                  <div className="text-[11px] text-slate-500">
                    <strong>Original:</strong> {formatCurrency(request.originalValues.total, settings.currencySymbol)} →{' '}
                    <strong>New:</strong> {formatCurrency(request.newValues.total, settings.currencySymbol)}
                  </div>
                  <div className="text-[11px] text-slate-500 mt-1">
                    <strong>Items:</strong>{' '}
                    {request.originalValues.items.length} → {request.newValues.items.length}
                  </div>
                  {request.originalValues.paymentMethod &&
                    request.newValues.paymentMethod &&
                    request.originalValues.paymentMethod !== request.newValues.paymentMethod && (
                      <div className="text-[11px] text-amber-300 font-medium mt-1">
                        <strong>Payment Method:</strong>{' '}
                        {request.originalValues.paymentMethod.replace('_', ' ')} →{' '}
                        {request.newValues.paymentMethod.replace('_', ' ')}
                      </div>
                    )}
                </div>
                {isAdmin && (
                  <div className="flex gap-2 ml-4">
                    <button
                      onClick={() => handleReviewRequest(request, 'APPROVE')}
                      className="px-3 py-1.5 rounded bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold transition"
                    >
                      <Check className="w-3 h-3 inline mr-1" />
                      Approve
                    </button>
                    <button
                      onClick={() => handleReviewRequest(request, 'REJECT')}
                      className="px-3 py-1.5 rounded bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold transition"
                    >
                      <X className="w-3 h-3 inline mr-1" />
                      Reject
                    </button>
                  </div>
                )}
              </div>
            </div>
          ))}

          {showEditRequests && pendingRequests.length === 0 && (
            <div className="p-4 text-center text-slate-500 text-xs">
              No pending edit requests.
            </div>
          )}
        </div>
      )}

      {/* Filter Toolbar */}
      <div className="bg-slate-900 border border-slate-800 rounded-xl p-3.5 mb-5 space-y-3 text-xs">
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative flex-1 min-w-[220px]">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
            <input
              type="text"
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              placeholder="Search receipt, seller, items..."
              className="w-full bg-slate-950 border border-slate-800 rounded-lg pl-9 pr-3 py-2 text-xs text-white placeholder-slate-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
            />
          </div>

          <select
            value={shopFilter}
            onChange={e => setShopFilter(e.target.value)}
            className="bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:ring-1 focus:ring-blue-500"
          >
            <option value="ALL">🏪 All Shops</option>
            {shops.map(s => (
              <option key={s.id} value={s.id}>🏪 {s.name}</option>
            ))}
          </select>

          <select
            value={sellerFilter}
            onChange={e => setSellerFilter(e.target.value)}
            className="bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:ring-1 focus:ring-blue-500"
          >
            <option value="ALL">All Sellers</option>
            {sellers.map(s => (
              <option key={s.id} value={s.id}>{s.name} (@{s.username})</option>
            ))}
          </select>

          <select
            value={paymentFilter}
            onChange={e => setPaymentFilter(e.target.value)}
            className="bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:ring-1 focus:ring-blue-500"
          >
            <option value="ALL">All Payment Methods</option>
            <option value="CASH">Cash</option>
            <option value="CARD">Card</option>
            <option value="MOBILE_MONEY">Mobile Money</option>
            <option value="BANK">Bank</option>
            <option value="OTHER">Other</option>
          </select>

          <select
            value={statusFilter}
            onChange={e => setStatusFilter(e.target.value)}
            className="bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:ring-1 focus:ring-blue-500"
          >
            <option value="ALL">All Statuses</option>
            <option value="COMPLETED">Completed</option>
            <option value="VOIDED">Voided</option>
          </select>
        </div>

        {/* Period Preset Pills + Custom date range */}
        <div className="pt-3 border-t border-slate-800/80">
          <div className="flex items-center gap-2 mb-2">
            <Calendar className="w-3.5 h-3.5 text-slate-400" />
            <span className="text-slate-400 text-[11px] font-semibold uppercase tracking-wider">
              Period
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Colored Preset Pills */}
            <div className="flex items-center gap-1.5">
              {presets.map(p => {
                const isActive = datePreset === p.id;
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => setDatePreset(p.id)}
                    className={`px-4 py-2 rounded-lg border text-xs font-semibold transition active:scale-95 ${
                      isActive ? p.activeClass : p.idleClass
                    }`}
                  >
                    {p.label}
                  </button>
                );
              })}
            </div>

            {/* Custom date inputs — inline on PC, only when Custom selected */}
            {datePreset === 'CUSTOM' && (
              <div className="flex items-center gap-2 pl-3 border-l border-slate-800 animate-in fade-in duration-150">
                <label className="text-[10px] text-slate-500 uppercase tracking-wider">From</label>
                <input
                  type="date"
                  value={startDate}
                  onChange={e => setStartDate(e.target.value)}
                  className="bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-1.5 text-xs text-white focus:outline-none focus:ring-1 focus:ring-amber-500"
                />
                <label className="text-[10px] text-slate-500 uppercase tracking-wider">To</label>
                <input
                  type="date"
                  value={endDate}
                  onChange={e => setEndDate(e.target.value)}
                  className="bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-1.5 text-xs text-white focus:outline-none focus:ring-1 focus:ring-amber-500"
                />
              </div>
            )}
          </div>
        </div>

        {hasActiveFilters && (
          <div className="pt-2 border-t border-slate-800/80 flex justify-end">
            <button
              onClick={() => {
                setSearchQuery('');
                setSellerFilter('ALL');
                setPaymentFilter('ALL');
                setStatusFilter('ALL');
                setShopFilter('ALL');
                setDatePreset('TODAY');
                // startDate / endDate auto-updated by useEffect
              }}
              className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 font-semibold transition"
            >
              Reset Filters
            </button>
          </div>
        )}
      </div>

      {/* Sales Table */}
      <div className="bg-slate-900 border border-slate-800 rounded-xl overflow-hidden shadow-xl">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-800 bg-slate-950/60 text-slate-400">
                <th className="py-3 px-4 font-semibold">Receipt</th>
                <th className="py-3 px-4 font-semibold">Date & Time</th>
                <th className="py-3 px-4 font-semibold">Shop</th>
                <th className="py-3 px-4 font-semibold">Seller</th>
                <th className="py-3 px-4 font-semibold">Products</th>
                <th className="py-3 px-4 font-semibold">Payment</th>
                <th className="py-3 px-4 text-right font-semibold">Total</th>
                <th className="py-3 px-4 text-right font-semibold">Profit</th>
                <th className="py-3 px-4 text-center font-semibold">Status</th>
                <th className="py-3 px-4 text-right font-semibold">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60">
              {sales.length === 0 ? (
                <tr>
                  <td colSpan={10} className="py-10 text-center text-slate-500">
                    <Receipt className="w-8 h-8 mx-auto mb-2 opacity-40" />
                    <p>No transaction records found.</p>
                  </td>
                </tr>
              ) : (
                visibleSales.map(sale => {
                  const isVoided = sale.status === 'VOIDED';

                  return (
                    <tr key={sale.id} className={`hover:bg-slate-850/60 transition ${isVoided ? 'opacity-65' : ''}`}>
                      <td className="py-3 px-4 font-mono font-bold text-white">{sale.receiptNumber}</td>
                      <td className="py-3 px-4 text-slate-400">{formatDateTime(sale.createdAt)}</td>
                      <td className="py-3 px-4">
                        <span className="px-2 py-0.5 rounded bg-blue-950/70 text-blue-300 border border-blue-800/50 text-[10px] font-semibold">
                          🏪 {sale.shopName || 'N/A'}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-slate-300 font-medium">{sale.sellerName}</td>
                      <td className="py-3 px-4 max-w-xs">
                        <div className="flex flex-wrap gap-1">
                          {(sale.items || []).map((item, idx) => (
                            <span
                              key={idx}
                              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-800 border border-slate-700/60 text-[11px] text-slate-200"
                            >
                              <span className="font-bold text-blue-400">{item.quantity}x</span>
                              <span className="truncate max-w-[120px]">{item.productName}</span>
                            </span>
                          ))}
                        </div>
                      </td>
                      <td className="py-3 px-4">
                        <span className="px-2 py-0.5 rounded bg-slate-800 text-slate-300 text-[10px] uppercase font-medium">
                          {sale.paymentMethod}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-right font-mono font-bold text-white">
                        {formatCurrency(sale.total, settings.currencySymbol)}
                      </td>
                      <td className="py-3 px-4 text-right font-mono font-bold text-emerald-400">
                        {isVoided ? formatCurrency(0, settings.currencySymbol) : `+${formatCurrency(sale.grossProfit, settings.currencySymbol)}`}
                      </td>
                      <td className="py-3 px-4 text-center">
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                            !isVoided
                              ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                              : 'bg-rose-500/20 text-rose-400 border border-rose-500/30'
                          }`}
                        >
                          {sale.status}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-right space-x-1.5 whitespace-nowrap">
                        <button
                          onClick={() => showReceipt(sale)}
                          className="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 text-[11px] font-medium transition"
                        >
                          Receipt
                        </button>
                        {!isVoided && (
                          <>
                            {canEditSale && (
                              <button
                                onClick={() => openEditSale(sale)}
                                className="px-2 py-1 rounded bg-blue-500/15 hover:bg-blue-600 hover:text-white text-blue-300 text-[11px] font-semibold border border-blue-500/30 transition"
                              >
                                <Pencil className="w-3 h-3 inline mr-0.5" />
                                Edit
                              </button>
                            )}
                            {canVoidSale && (
                              <button
                                onClick={() => {
                                  setVoidingSale(sale);
                                  setVoidReason('');
                                }}
                                className="px-2 py-1 rounded bg-rose-500/15 hover:bg-rose-600 hover:text-white text-rose-300 text-[11px] font-semibold border border-rose-500/30 transition"
                              >
                                Void
                              </button>
                            )}
                          </>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
        {sales.length > PAGE_SIZE && (
          <div className="px-4 py-3 border-t border-slate-800 bg-slate-950/40 flex items-center justify-between text-xs">
            <span className="text-slate-400">
              Showing <strong className="text-white">{visibleSales.length}</strong> of{' '}
              <strong className="text-white">{sales.length}</strong> transactions
            </span>
            <div className="flex items-center gap-2">
              {visibleCount > PAGE_SIZE && (
                <button
                  onClick={() => setVisibleCount(PAGE_SIZE)}
                  className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 font-semibold transition"
                >
                  Show Less
                </button>
              )}
              {hasMoreSales && (
                <button
                  onClick={() => setVisibleCount(prev => prev + PAGE_SIZE)}
                  className="flex items-center gap-1 px-3.5 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white font-semibold transition"
                >
                  <ChevronDown className="w-3.5 h-3.5" />
                  <span>Show More ({Math.min(PAGE_SIZE, remainingSales)} of {remainingSales})</span>
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Edit Sale Modal */}
      {editingSale && canEditSale && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 backdrop-blur-sm p-4 overflow-y-auto">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl max-w-2xl w-full p-6 shadow-2xl animate-in fade-in zoom-in-95 my-auto">
            <div className="flex items-center justify-between pb-3 border-b border-slate-800 mb-4">
              <div className="flex items-center gap-2 text-blue-400">
                <Pencil className="w-5 h-5" />
                <h3 className="text-base font-bold text-white">Edit Sale #{editingSale.receiptNumber}</h3>
              </div>
              <button onClick={() => setEditingSale(null)} className="text-slate-400 hover:text-white p-1">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-3 bg-amber-500/10 border border-amber-500/30 rounded-xl text-amber-200 text-xs mb-4">
              <strong>Stock Recalculation:</strong> Editing this sale will reverse the original
              quantities and apply the new ones automatically.
            </div>

            <div className="space-y-3 mb-4">
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="block text-slate-300 font-medium text-xs">
                    Payment Method
                  </label>
                  {editPaymentMethod !== editingSale.paymentMethod && (
                    <span className="text-[10px] font-semibold text-amber-300 bg-amber-500/15 border border-amber-500/30 px-2 py-0.5 rounded-full">
                      {editingSale.paymentMethod.replace('_', ' ')} →{' '}
                      {editPaymentMethod.replace('_', ' ')}
                    </span>
                  )}
                </div>
                <div className="grid grid-cols-4 gap-2">
                  {[
                    { id: 'CASH' as PaymentMethod, label: 'Cash', icon: DollarSign },
                    { id: 'MOBILE_MONEY' as PaymentMethod, label: 'Phone / M-Pesa', icon: Smartphone },
                    { id: 'CARD' as PaymentMethod, label: 'Card', icon: CreditCard },
                    { id: 'BANK' as PaymentMethod, label: 'Bank', icon: Landmark },
                  ].map(m => {
                    const Icon = m.icon;
                    const active = editPaymentMethod === m.id;
                    return (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => setEditPaymentMethod(m.id)}
                        className={`flex flex-col items-center justify-center py-2 px-2 rounded-lg text-[11px] font-semibold border transition active:scale-95 ${
                          active
                            ? 'bg-blue-600 border-blue-500 text-white shadow-sm'
                            : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-slate-200 hover:bg-slate-800'
                        }`}
                      >
                        <Icon className="w-4 h-4 mb-1" />
                        <span className="truncate max-w-full">{m.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <label className="block text-slate-300 font-medium text-xs mb-1">
                  Edit Reason (Optional)
                </label>
                <input
                  type="text"
                  value={editReason}
                  onChange={e => setEditReason(e.target.value)}
                  placeholder="Optional - e.g. Changed payment from Cash to Bank"
                  className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-white text-xs"
                />
              </div>

              <div className="space-y-2 max-h-64 overflow-y-auto">
                {editItems.map((item, idx) => {
                  const product = products.find(p => p.id === item.productId);
                  return (
                    <div key={idx} className="p-2.5 rounded-lg bg-slate-950 border border-slate-800 flex items-center gap-2">
                      <div className="flex-1 min-w-0">
                        <span className="text-white text-xs font-semibold block truncate">{product?.name || 'Unknown'}</span>
                        <span className="text-slate-500 text-[10px] font-mono block">{product?.sku || ''}</span>
                      </div>
                      <div className="w-20">
                        <label className="text-[10px] text-slate-400 block">Qty</label>
                        <input
                          type="number"
                          min="0"
                          step="any"
                          value={item.quantity}
                          onChange={e => {
                            const val = e.target.value;
                            const newItems = [...editItems];
                            newItems[idx] = {
                              ...newItems[idx],
                              quantity: val === '' ? ('' as any) : parseFloat(val) || 0,
                            };
                            setEditItems(newItems);
                          }}
                          className="w-full bg-slate-900 border border-slate-800 rounded px-2 py-1 text-white font-mono text-center text-xs"
                        />
                      </div>
                      <div className="w-24">
                        <label className="text-[10px] text-slate-400 block">Price</label>
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          value={item.unitPrice}
                          onChange={e => {
                            const val = e.target.value;
                            const newItems = [...editItems];
                            newItems[idx] = {
                              ...newItems[idx],
                              unitPrice: val === '' ? ('' as any) : parseFloat(val) || 0,
                            };
                            setEditItems(newItems);
                          }}
                          className="w-full bg-slate-900 border border-slate-800 rounded px-2 py-1 text-white font-mono text-xs"
                        />
                      </div>
                      <div className="w-20">
                        <label className="text-[10px] text-slate-400 block">Discount</label>
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          value={item.discount || 0}
                          onChange={e => {
                            const val = e.target.value;
                            const newItems = [...editItems];
                            newItems[idx] = {
                              ...newItems[idx],
                              discount: val === '' ? ('' as any) : parseFloat(val) || 0,
                            };
                            setEditItems(newItems);
                          }}
                          className="w-full bg-slate-900 border border-slate-800 rounded px-2 py-1 text-white font-mono text-xs"
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-3 border-t border-slate-800">
              <button
                onClick={() => setEditingSale(null)}
                className="px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs transition"
              >
                Cancel
              </button>
              <button
                onClick={handleSaveEdit}
                disabled={isEditing}
                className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold disabled:opacity-50 transition"
              >
                {isEditing ? 'Saving...' : 'Save Changes'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Void Modal */}
      {voidingSale && canVoidSale && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 backdrop-blur-sm p-4">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl max-w-md w-full p-6 shadow-2xl animate-in fade-in zoom-in-95">
            <div className="flex items-center justify-between pb-3 border-b border-slate-800 mb-4">
              <div className="flex items-center gap-2 text-rose-400">
                <Ban className="w-5 h-5" />
                <h3 className="text-base font-bold text-white">Void Sale {voidingSale.receiptNumber}</h3>
              </div>
              <button onClick={() => setVoidingSale(null)} className="text-slate-400 hover:text-white p-1">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-3 bg-amber-500/10 border border-amber-500/30 rounded-xl text-amber-200 text-xs mb-4 flex items-start gap-2">
              <RotateCcw className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
              <div>
                <strong>Automatic Stock Restoration:</strong> Voiding will restock all{' '}
                <strong>{voidingSale.items.reduce((s, i) => s + i.quantity, 0)} units</strong> back into inventory.
              </div>
            </div>

            <div className="space-y-3 text-xs mb-5">
              <label className="block text-slate-300 font-semibold mb-1">Cancellation Reason *</label>
              <textarea
                required
                rows={3}
                value={voidReason}
                onChange={e => setVoidReason(e.target.value)}
                placeholder="e.g. Customer returned items..."
                className="w-full bg-slate-950 border border-slate-800 rounded-lg p-2.5 text-white"
              />
            </div>

            <div className="flex justify-end gap-2 pt-3 border-t border-slate-800">
              <button onClick={() => setVoidingSale(null)} className="px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs transition">Cancel</button>
              <button onClick={handleExecuteVoid} disabled={isVoiding} className="px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold disabled:opacity-50 transition">
                {isVoiding ? 'Processing...' : 'Confirm Void'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
