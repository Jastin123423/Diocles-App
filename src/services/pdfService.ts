import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import {
  BusinessSettings,
  DebtRecord,
  DebtType,
  InventoryMovement,
  Product,
  Project,
  Purchase,
  Sale,
  Shop,
} from '../types';
import {
  formatCurrency,
  formatDate,
  formatDateTime,
  toEATYMD,
} from '../utils/formatters';
import { saveAndOpenPdf, SaveDocumentResult } from './documentStorageService';

function getLastAutoTableY(doc: jsPDF, fallbackY: number): number {
  const anyDoc = doc as any;
  return typeof anyDoc?.lastAutoTable?.finalY === 'number'
    ? anyDoc.lastAutoTable.finalY
    : fallbackY;
}

function addPageFooters(doc: jsPDF, footerLeft: string): void {
  const pageCount = doc.getNumberOfPages();
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();

  for (let i = 1; i <= pageCount; i++) {
    doc.setPage(i);
    doc.setDrawColor(226, 232, 240);
    doc.setLineWidth(0.3);
    doc.line(14, pageHeight - 13, pageWidth - 14, pageHeight - 13);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(100, 116, 139);
    doc.text(footerLeft, 14, pageHeight - 8);
    doc.text(`Page ${i} of ${pageCount}`, pageWidth - 14, pageHeight - 8, {
      align: 'right',
    });
  }
}

function drawDocumentHeader(
  doc: jsPDF,
  title: string,
  subtitle: string,
  metaLines: string[],
  accentRgb: [number, number, number] = [30, 64, 175]
): number {
  const pageWidth = doc.internal.pageSize.getWidth();

  // Top accent bar
  doc.setFillColor(accentRgb[0], accentRgb[1], accentRgb[2]);
  doc.rect(0, 0, pageWidth, 4, 'F');

  let y = 14;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(16);
  doc.setTextColor(15, 23, 42);
  doc.text(title, 14, y);

  y += 5.5;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(10);
  doc.setTextColor(71, 85, 105);
  doc.text(subtitle, 14, y);

  // Meta lines right-aligned
  let metaY = 12;
  doc.setFontSize(8.5);
  doc.setTextColor(100, 116, 139);
  metaLines.forEach(line => {
    doc.text(line, pageWidth - 14, metaY, { align: 'right' });
    metaY += 4.2;
  });

  y = Math.max(y + 4, metaY + 1);
  doc.setDrawColor(accentRgb[0], accentRgb[1], accentRgb[2]);
  doc.setLineWidth(0.6);
  doc.line(14, y, pageWidth - 14, y);

  return y + 6;
}

function drawKpiRow(
  doc: jsPDF,
  startY: number,
  cards: {
    label: string;
    value: string;
    bgRgb: [number, number, number];
    borderRgb: [number, number, number];
    valueRgb: [number, number, number];
  }[]
): number {
  const pageWidth = doc.internal.pageSize.getWidth();
  const margin = 14;
  const gap = 4;
  const totalWidth = pageWidth - margin * 2;
  const cardWidth = (totalWidth - gap * (cards.length - 1)) / cards.length;
  const cardHeight = 18;

  cards.forEach((card, idx) => {
    const x = margin + idx * (cardWidth + gap);
    doc.setFillColor(card.bgRgb[0], card.bgRgb[1], card.bgRgb[2]);
    doc.setDrawColor(card.borderRgb[0], card.borderRgb[1], card.borderRgb[2]);
    doc.setLineWidth(0.35);
    doc.roundedRect(x, startY, cardWidth, cardHeight, 2, 2, 'FD');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.5);
    doc.setTextColor(100, 116, 139);
    doc.text(card.label.toUpperCase(), x + cardWidth / 2, startY + 6, {
      align: 'center',
    });

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.setTextColor(card.valueRgb[0], card.valueRgb[1], card.valueRgb[2]);
    doc.text(card.value, x + cardWidth / 2, startY + 13.5, {
      align: 'center',
    });
  });

  return startY + cardHeight + 6;
}

// ============================================================================
// 1. COMMERCIAL POS RECEIPT PDF
// ============================================================================
export async function downloadReceiptPdf(
  sale: Sale,
  settings: BusinessSettings
): Promise<SaveDocumentResult> {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a5' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const sym = settings.currencySymbol || 'TSh';

  // Header banner
  doc.setFillColor(15, 23, 42);
  doc.rect(0, 0, pageWidth, 28, 'F');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(14);
  doc.setTextColor(255, 255, 255);
  doc.text((settings.businessName || 'DIOCRES POS').toUpperCase(), pageWidth / 2, 10, {
    align: 'center',
  });

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(203, 213, 225);
  if (settings.tagline) {
    doc.text(settings.tagline, pageWidth / 2, 15.5, { align: 'center' });
  }
  const contactLine = [settings.address, settings.phone ? `Tel: ${settings.phone}` : '']
    .filter(Boolean)
    .join(' | ');
  if (contactLine) {
    doc.text(contactLine, pageWidth / 2, 21.5, { align: 'center' });
  }

  let y = 34;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.setTextColor(15, 23, 42);
  doc.text('SALES RECEIPT', 12, y);

  doc.setFontSize(9);
  if (sale.status === 'COMPLETED') {
    doc.setTextColor(22, 163, 74);
  } else {
    doc.setTextColor(220, 38, 38);
  }
  doc.text(sale.status, pageWidth - 12, y, { align: 'right' });

  y += 5;
  doc.setDrawColor(203, 213, 225);
  doc.setLineWidth(0.3);
  doc.line(12, y, pageWidth - 12, y);

  y += 5;
  const metaRows: [string, string][] = [
    ['Receipt #:', sale.receiptNumber],
    ['Date & Time:', `${formatDateTime(sale.createdAt)} EAT`],
    ['Cashier:', sale.sellerName],
  ];
  if (sale.shopName) {
    metaRows.push(['Shop:', sale.shopName]);
  }
  if (sale.voidReason) {
    metaRows.push(['Void Reason:', sale.voidReason]);
  }

  doc.setFontSize(8.5);
  metaRows.forEach(([label, val]) => {
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(100, 116, 139);
    doc.text(label, 12, y);
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(15, 23, 42);
    doc.text(val, pageWidth - 12, y, { align: 'right' });
    y += 4.8;
  });

  y += 2;
  autoTable(doc, {
    startY: y,
    margin: { left: 12, right: 12 },
    head: [['Item', 'Qty', 'Price', 'Total']],
    body: (sale.items || []).map(item => [
      item.sku ? `${item.productName}\n(${item.sku})` : item.productName,
      String(item.quantity || 0),
      formatCurrency(item.unitPrice || 0, sym),
      formatCurrency(item.total || 0, sym),
    ]),
    styles: {
      fontSize: 8,
      cellPadding: 2.2,
      textColor: [15, 23, 42],
    },
    headStyles: {
      fillColor: [30, 41, 59],
      textColor: [255, 255, 255],
      fontStyle: 'bold',
    },
    columnStyles: {
      0: { cellWidth: 'auto' },
      1: { halign: 'center', cellWidth: 14 },
      2: { halign: 'right', cellWidth: 26 },
      3: { halign: 'right', cellWidth: 28, fontStyle: 'bold' },
    },
    alternateRowStyles: { fillColor: [248, 250, 252] },
  });

  y = getLastAutoTableY(doc, y + 20) + 6;
  const pageHeight = doc.internal.pageSize.getHeight();
  if (y > pageHeight - 48) {
    doc.addPage();
    y = 16;
  }

  // Totals block
  doc.setFillColor(248, 250, 252);
  doc.setDrawColor(226, 232, 240);
  const blockHeight = sale.discount > 0 ? 34 : 29;
  doc.roundedRect(12, y, pageWidth - 24, blockHeight, 2, 2, 'FD');

  let ty = y + 5.5;
  const writeTotalRow = (label: string, value: string, bold = false, accent?: [number, number, number]) => {
    doc.setFont('helvetica', bold ? 'bold' : 'normal');
    doc.setFontSize(bold ? 10 : 8.5);
    doc.setTextColor(accent ? accent[0] : 51, accent ? accent[1] : 65, accent ? accent[2] : 85);
    doc.text(label, 16, ty);
    doc.text(value, pageWidth - 16, ty, { align: 'right' });
    ty += bold ? 6 : 4.8;
  };

  writeTotalRow('Subtotal', formatCurrency(sale.subtotal, sym));
  if (sale.discount > 0) {
    writeTotalRow('Discount', `-${formatCurrency(sale.discount, sym)}`, false, [22, 163, 74]);
  }
  writeTotalRow('TOTAL DUE', formatCurrency(sale.total, sym), true, [15, 23, 42]);
  writeTotalRow('Payment Method', sale.paymentMethod);
  writeTotalRow('Amount Tendered', formatCurrency(sale.amountReceived, sym));
  writeTotalRow('Change Returned', formatCurrency(sale.change, sym), true, [15, 23, 42]);

  y += blockHeight + 8;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(100, 116, 139);
  if (settings.receiptHeaderNote) {
    doc.text(settings.receiptHeaderNote, pageWidth / 2, y, { align: 'center' });
    y += 4.5;
  }
  if (settings.receiptFooterNote) {
    doc.text(settings.receiptFooterNote, pageWidth / 2, y, { align: 'center' });
    y += 5;
  }
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.5);
  doc.setTextColor(148, 163, 184);
  doc.text('*** THANK YOU FOR YOUR BUSINESS ***', pageWidth / 2, y, {
    align: 'center',
  });

  const fileName = `Receipt_${sale.receiptNumber}.pdf`;
  return saveAndOpenPdf(doc, fileName);
}

// ============================================================================
// 2. SALES TRANSACTIONS REPORT PDF
// ============================================================================
export async function downloadSalesReportPdf(params: {
  sales: Sale[];
  shopName: string;
  startDate: string;
  endDate: string;
  totalVolume: number;
  totalProfit: number;
  settings: BusinessSettings;
}): Promise<SaveDocumentResult> {
  const { sales, shopName, startDate, endDate, totalVolume, totalProfit, settings } = params;
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  const sym = settings.currencySymbol || 'TSh';

  let y = drawDocumentHeader(
    doc,
    settings.businessName || 'Diocres POS',
    'Sales & Transactions Report',
    [
      `Shop: ${shopName}`,
      `Period: ${startDate || 'Beginning'} to ${endDate || 'Present'}`,
      `Generated: ${formatDateTime(new Date().toISOString())} EAT`,
    ],
    [37, 99, 235]
  );

  y = drawKpiRow(doc, y, [
    {
      label: 'Total Revenue',
      value: formatCurrency(totalVolume, sym),
      bgRgb: [239, 246, 255],
      borderRgb: [147, 197, 253],
      valueRgb: [30, 64, 175],
    },
    {
      label: 'Gross Profit',
      value: formatCurrency(totalProfit, sym),
      bgRgb: [240, 253, 244],
      borderRgb: [134, 239, 172],
      valueRgb: [22, 163, 74],
    },
    {
      label: 'Transactions',
      value: String(sales.length),
      bgRgb: [254, 243, 199],
      borderRgb: [252, 211, 77],
      valueRgb: [180, 83, 9],
    },
  ]);

  autoTable(doc, {
    startY: y,
    margin: { left: 14, right: 14, bottom: 18 },
    head: [[
      'Receipt #',
      'Date & Time',
      'Shop',
      'Seller',
      'Products Sold',
      'Payment',
      'Status',
      'Total',
      'Profit',
    ]],
    body:
      sales.length > 0
        ? sales.map(sale => [
            sale.receiptNumber,
            formatDateTime(sale.createdAt),
            sale.shopName || 'N/A',
            sale.sellerName,
            (sale.items || []).map(i => `${i.quantity}x ${i.productName}`).join(', '),
            sale.paymentMethod,
            sale.status,
            formatCurrency(sale.total, sym),
            sale.status === 'COMPLETED'
              ? formatCurrency(sale.grossProfit, sym)
              : formatCurrency(0, sym),
          ])
        : [['No sales transactions found for the selected filter.', '', '', '', '', '', '', '', '']],
    styles: {
      fontSize: 8,
      cellPadding: 2.3,
      textColor: [15, 23, 42],
    },
    headStyles: {
      fillColor: [30, 41, 59],
      textColor: [255, 255, 255],
      fontStyle: 'bold',
    },
    columnStyles: {
      0: { fontStyle: 'bold', cellWidth: 28 },
      1: { cellWidth: 30 },
      2: { cellWidth: 26 },
      3: { cellWidth: 24 },
      4: { cellWidth: 'auto' },
      5: { cellWidth: 20 },
      6: { cellWidth: 20, halign: 'center' },
      7: { cellWidth: 26, halign: 'right', fontStyle: 'bold' },
      8: { cellWidth: 26, halign: 'right' },
    },
    alternateRowStyles: { fillColor: [248, 250, 252] },
    didParseCell: data => {
      if (data.section === 'body' && data.column.index === 6) {
        const val = String(data.cell.raw || '');
        if (val === 'COMPLETED') {
          data.cell.styles.textColor = [22, 163, 74];
          data.cell.styles.fontStyle = 'bold';
        } else if (val === 'VOIDED') {
          data.cell.styles.textColor = [220, 38, 38];
          data.cell.styles.fontStyle = 'bold';
        }
      }
    },
  });

  addPageFooters(
    doc,
    `${settings.businessName || 'Diocres POS'} - Sales Report | ${settings.phone || ''}`
  );

  const safeShop = shopName.toLowerCase().replace(/\s+/g, '_');
  return saveAndOpenPdf(doc, `Sales_Report_${safeShop}_${toEATYMD()}.pdf`);
}

// ============================================================================
// 3. LOW STOCK & RESTOCK REPORT PDF
// ============================================================================
export async function downloadLowStockPdf(params: {
  shops: Shop[];
  lowStockProducts: Product[];
  settings: BusinessSettings;
}): Promise<SaveDocumentResult> {
  const { shops, lowStockProducts, settings } = params;
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const sym = settings.currencySymbol || 'TSh';

  const lowStockByShop = shops
    .map(shop => ({
      shop,
      products: lowStockProducts.filter(p => p.shopId === shop.id),
    }))
    .filter(g => g.products.length > 0);

  const totalUnitsNeeded = lowStockProducts.reduce(
    (sum, p) => sum + Math.max(0, p.minStock - p.currentStock),
    0
  );
  const estimatedRestockCost = lowStockProducts.reduce(
    (sum, p) => sum + Math.max(0, p.minStock - p.currentStock) * p.purchasePrice,
    0
  );

  let y = drawDocumentHeader(
    doc,
    settings.businessName || 'Diocres POS',
    'Low Stock & Restock Report',
    [
      'Scope: All Shops Combined',
      `Generated: ${formatDateTime(new Date().toISOString())} EAT`,
    ],
    [217, 119, 6]
  );

  y = drawKpiRow(doc, y, [
    {
      label: 'Low Stock Items',
      value: String(lowStockProducts.length),
      bgRgb: [254, 243, 199],
      borderRgb: [252, 211, 77],
      valueRgb: [180, 83, 9],
    },
    {
      label: 'Units To Restock',
      value: String(totalUnitsNeeded),
      bgRgb: [243, 232, 255],
      borderRgb: [216, 180, 254],
      valueRgb: [126, 34, 206],
    },
    {
      label: 'Est. Restock Cost',
      value: formatCurrency(estimatedRestockCost, sym),
      bgRgb: [254, 242, 242],
      borderRgb: [252, 165, 165],
      valueRgb: [185, 28, 28],
    },
  ]);

  if (lowStockByShop.length === 0) {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(12);
    doc.setTextColor(22, 163, 74);
    doc.text('All Good! No low stock items found across any shop.', 14, y + 10);
  } else {
    lowStockByShop.forEach(group => {
      const pageHeight = doc.internal.pageSize.getHeight();
      if (y > pageHeight - 40) {
        doc.addPage();
        y = 18;
      }

      doc.setFillColor(30, 41, 59);
      doc.roundedRect(14, y, doc.internal.pageSize.getWidth() - 28, 8, 1.5, 1.5, 'F');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(9.5);
      doc.setTextColor(255, 255, 255);
      doc.text(group.shop.name, 17, y + 5.3);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8);
      doc.setTextColor(203, 213, 225);
      doc.text(
        `Code: ${group.shop.code || 'UNIT'} | ${group.products.length} ${group.products.length === 1 ? 'item' : 'items'}`,
        doc.internal.pageSize.getWidth() - 17,
        y + 5.3,
        { align: 'right' }
      );

      autoTable(doc, {
        startY: y + 9,
        margin: { left: 14, right: 14, bottom: 18 },
        head: [['Product', 'SKU', 'Stock', 'Min', 'Needed', 'Cost/Unit', 'Restock Cost', 'Status']],
        body: group.products.map(p => {
          const unitsNeeded = Math.max(0, p.minStock - p.currentStock);
          const restockCost = unitsNeeded * p.purchasePrice;
          return [
            p.name,
            p.sku,
            `${p.currentStock} ${p.unit}`,
            `${p.minStock} ${p.unit}`,
            String(unitsNeeded),
            formatCurrency(p.purchasePrice, sym),
            formatCurrency(restockCost, sym),
            p.currentStock <= 0 ? 'OUT' : 'LOW',
          ];
        }),
        styles: { fontSize: 8, cellPadding: 2, textColor: [15, 23, 42] },
        headStyles: { fillColor: [241, 245, 249], textColor: [51, 65, 85], fontStyle: 'bold' },
        columnStyles: {
          0: { fontStyle: 'bold' },
          2: { halign: 'center', textColor: [220, 38, 38], fontStyle: 'bold' },
          3: { halign: 'center' },
          4: { halign: 'center', textColor: [180, 83, 9], fontStyle: 'bold' },
          5: { halign: 'right' },
          6: { halign: 'right', textColor: [220, 38, 38], fontStyle: 'bold' },
          7: { halign: 'center', fontStyle: 'bold' },
        },
        alternateRowStyles: { fillColor: [248, 250, 252] },
        didParseCell: data => {
          if (data.section === 'body' && data.column.index === 7) {
            const val = String(data.cell.raw || '');
            data.cell.styles.textColor = val === 'OUT' ? [185, 28, 28] : [180, 83, 9];
          }
        },
      });

      y = getLastAutoTableY(doc, y + 25) + 7;
    });
  }

  addPageFooters(
    doc,
    `${settings.businessName || 'Diocres POS'} - Low Stock Report`
  );

  return saveAndOpenPdf(doc, `Low_Stock_Report_${toEATYMD()}.pdf`);
}

// ============================================================================
// 4. STOCK LOSS REPORT PDF
// ============================================================================
export async function downloadStockLossPdf(params: {
  losses: InventoryMovement[];
  period: string;
  totalLossValue: number;
  totalLossUnits: number;
  settings: BusinessSettings;
}): Promise<SaveDocumentResult> {
  const { losses, period, totalLossValue, totalLossUnits, settings } = params;
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const sym = settings.currencySymbol || 'TSh';

  let y = drawDocumentHeader(
    doc,
    settings.businessName || 'Diocres POS',
    'Stock Loss Report',
    [
      `Period: ${period.toUpperCase()}`,
      `Generated: ${formatDateTime(new Date().toISOString())} EAT`,
    ],
    [220, 38, 38]
  );

  y = drawKpiRow(doc, y, [
    {
      label: 'Total Loss Value',
      value: formatCurrency(totalLossValue, sym),
      bgRgb: [254, 242, 242],
      borderRgb: [252, 165, 165],
      valueRgb: [185, 28, 28],
    },
    {
      label: 'Total Units Lost',
      value: String(totalLossUnits),
      bgRgb: [254, 243, 199],
      borderRgb: [252, 211, 77],
      valueRgb: [180, 83, 9],
    },
    {
      label: 'Loss Records',
      value: String(losses.length),
      bgRgb: [243, 232, 255],
      borderRgb: [216, 180, 254],
      valueRgb: [126, 34, 206],
    },
  ]);

  autoTable(doc, {
    startY: y,
    margin: { left: 14, right: 14, bottom: 18 },
    head: [['Date', 'Product', 'Type', 'Qty Lost', 'Loss Value', 'Reason', 'Recorded By']],
    body:
      losses.length > 0
        ? losses.map(m => [
            formatDateTime(m.createdAt),
            m.productName,
            m.type,
            String(Math.abs(m.changeQty)),
            formatCurrency(m.costValue || 0, sym),
            m.reason || '-',
            m.userName || '-',
          ])
        : [['No loss records found for this period.', '', '', '', '', '', '']],
    styles: { fontSize: 8, cellPadding: 2.2, textColor: [15, 23, 42] },
    headStyles: { fillColor: [30, 41, 59], textColor: [255, 255, 255], fontStyle: 'bold' },
    columnStyles: {
      1: { fontStyle: 'bold' },
      2: { textColor: [220, 38, 38], fontStyle: 'bold' },
      3: { halign: 'center' },
      4: { halign: 'right', fontStyle: 'bold' },
    },
    alternateRowStyles: { fillColor: [254, 242, 242] },
  });

  addPageFooters(
    doc,
    `${settings.businessName || 'Diocres POS'} - Stock Loss Report`
  );

  return saveAndOpenPdf(doc, `Stock_Loss_Report_${period}_${toEATYMD()}.pdf`);
}

// ============================================================================
// 5. FINANCIAL REPORT PDF
// ============================================================================
export async function downloadFinancialReportPdf(params: {
  summary: any;
  shopName: string;
  range: { from?: string; to?: string };
  settings: BusinessSettings;
}): Promise<SaveDocumentResult> {
  const { summary: s, shopName, range, settings } = params;
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const sym = settings.currencySymbol || 'TSh';

  let y = drawDocumentHeader(
    doc,
    settings.businessName || 'Diocres POS',
    'Financial Performance Report',
    [
      `Shop: ${shopName}`,
      `Period: ${range.from || 'Beginning'} to ${range.to || 'Present'}`,
      `Generated: ${formatDateTime(new Date().toISOString())} EAT`,
    ],
    [37, 99, 235]
  );

  const drawSectionTitle = (label: string, currentY: number): number => {
    const pageHeight = doc.internal.pageSize.getHeight();
    if (currentY > pageHeight - 36) {
      doc.addPage();
      currentY = 18;
    }
    doc.setFillColor(239, 246, 255);
    doc.rect(14, currentY, doc.internal.pageSize.getWidth() - 28, 7.5, 'F');
    doc.setFillColor(37, 99, 235);
    doc.rect(14, currentY, 2.2, 7.5, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10);
    doc.setTextColor(30, 41, 59);
    doc.text(label, 19, currentY + 5.2);
    return currentY + 9.5;
  };

  // Income Statement
  y = drawSectionTitle('Income Statement', y);
  autoTable(doc, {
    startY: y,
    margin: { left: 14, right: 14, bottom: 18 },
    head: [['Line Item', 'Amount']],
    body: [
      ['Gross Revenue', formatCurrency(s.totalGrossSales || 0, sym)],
      ['Less: Cost of Goods Sold (COGS)', `-${formatCurrency(s.totalCostOfGoods || 0, sym)}`],
      [
        `Gross Profit (${s.profitMarginPercent || 0}% Margin)`,
        formatCurrency(s.totalGrossProfit || 0, sym),
      ],
      ['Less: Operating Expenses', `-${formatCurrency(s.totalExpenses || 0, sym)}`],
      [
        `NET PROFIT (${s.netMarginPercent || 0}% Net Return)`,
        formatCurrency(s.netProfit || 0, sym),
      ],
    ],
    styles: { fontSize: 9, cellPadding: 2.8, textColor: [15, 23, 42] },
    headStyles: { fillColor: [30, 41, 59], textColor: [255, 255, 255] },
    columnStyles: {
      0: { fontStyle: 'bold' },
      1: { halign: 'right', fontStyle: 'bold' },
    },
    didParseCell: data => {
      if (data.section === 'body' && data.row.index === 4) {
        data.cell.styles.fillColor = (s.netProfit || 0) >= 0 ? [240, 253, 244] : [254, 242, 242];
        data.cell.styles.textColor = (s.netProfit || 0) >= 0 ? [22, 163, 74] : [220, 38, 38];
      }
    },
  });

  // Shop Performance
  y = getLastAutoTableY(doc, y + 35) + 7;
  y = drawSectionTitle('Shop Performance', y);
  autoTable(doc, {
    startY: y,
    margin: { left: 14, right: 14, bottom: 18 },
    head: [['Shop', 'Sales Count', 'Revenue', 'Gross Profit']],
    body:
      (s.shopSalesBreakdown || []).length > 0
        ? (s.shopSalesBreakdown || []).map((sh: any) => [
            sh.name,
            String(sh.salesCount),
            formatCurrency(sh.totalSales, sym),
            formatCurrency(sh.grossProfit, sym),
          ])
        : [['No shop sales in this period.', '-', '-', '-']],
    styles: { fontSize: 8.5, cellPadding: 2.3 },
    headStyles: { fillColor: [30, 41, 59], textColor: [255, 255, 255] },
    columnStyles: {
      1: { halign: 'right' },
      2: { halign: 'right', fontStyle: 'bold' },
      3: { halign: 'right', textColor: [22, 163, 74], fontStyle: 'bold' },
    },
    alternateRowStyles: { fillColor: [248, 250, 252] },
  });

  // Product Profitability
  y = getLastAutoTableY(doc, y + 25) + 7;
  y = drawSectionTitle('Product Profitability', y);
  autoTable(doc, {
    startY: y,
    margin: { left: 14, right: 14, bottom: 18 },
    head: [['Product', 'SKU', 'Units Sold', 'Revenue', 'Profit']],
    body:
      (s.topProducts || []).length > 0
        ? (s.topProducts || []).map((p: any) => [
            p.name,
            p.sku || '-',
            String(p.unitsSold),
            formatCurrency(p.revenue, sym),
            formatCurrency(p.profit, sym),
          ])
        : [['No product sales in this period.', '-', '-', '-', '-']],
    styles: { fontSize: 8, cellPadding: 2.2 },
    headStyles: { fillColor: [30, 41, 59], textColor: [255, 255, 255] },
    columnStyles: {
      2: { halign: 'right' },
      3: { halign: 'right', fontStyle: 'bold' },
      4: { halign: 'right', textColor: [22, 163, 74], fontStyle: 'bold' },
    },
    alternateRowStyles: { fillColor: [248, 250, 252] },
  });

  // Seller Performance
  y = getLastAutoTableY(doc, y + 25) + 7;
  y = drawSectionTitle('Seller Performance', y);
  autoTable(doc, {
    startY: y,
    margin: { left: 14, right: 14, bottom: 18 },
    head: [['Seller', 'Orders', 'Revenue', 'Profit']],
    body:
      (s.sellerSales || []).length > 0
        ? (s.sellerSales || []).map((se: any) => [
            se.name,
            String(se.count),
            formatCurrency(se.total, sym),
            formatCurrency(se.profit, sym),
          ])
        : [['No seller activity in this period.', '-', '-', '-']],
    styles: { fontSize: 8.5, cellPadding: 2.3 },
    headStyles: { fillColor: [30, 41, 59], textColor: [255, 255, 255] },
    columnStyles: {
      1: { halign: 'right' },
      2: { halign: 'right', fontStyle: 'bold' },
      3: { halign: 'right', textColor: [22, 163, 74], fontStyle: 'bold' },
    },
    alternateRowStyles: { fillColor: [248, 250, 252] },
  });

  addPageFooters(
    doc,
    `${settings.businessName || 'Diocres POS'} - Financial Report | ${settings.phone || ''}`
  );

  const safeShop = shopName.toLowerCase().replace(/\s+/g, '_');
  return saveAndOpenPdf(doc, `Financial_Report_${safeShop}_${toEATYMD()}.pdf`);
}

// ============================================================================
// 6. PRICE DEVIATION AUDIT PDF
// ============================================================================
export async function downloadPriceDeviationsPdf(params: {
  deviations: {
    receiptNumber: string;
    createdAt: string;
    shopName: string;
    sellerName: string;
    productName: string;
    sku: string;
    referencePrice: number;
    soldPrice: number;
    diff: number;
    quantity: number;
    totalImpact: number;
    direction: 'ABOVE' | 'BELOW';
    belowCost: boolean;
    usedSnapshot: boolean;
  }[];
  stats: {
    belowCount: number;
    belowCostCount: number;
    aboveCount: number;
  };
  shopName: string;
  range: { from?: string; to?: string };
  direction: string;
  settings: BusinessSettings;
}): Promise<SaveDocumentResult> {
  const { deviations, stats, shopName, range, direction, settings } = params;
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  const sym = settings.currencySymbol || 'TSh';

  let y = drawDocumentHeader(
    doc,
    settings.businessName || 'Diocres POS',
    'Price Deviation Audit Report',
    [
      `Shop: ${shopName} | Filter: ${direction}`,
      `Period: ${range.from || 'Beginning'} to ${range.to || 'Present'}`,
      `Generated: ${formatDateTime(new Date().toISOString())} EAT`,
    ],
    [220, 38, 38]
  );

  y = drawKpiRow(doc, y, [
    {
      label: 'Below Reference',
      value: String(stats.belowCount),
      bgRgb: [254, 242, 242],
      borderRgb: [252, 165, 165],
      valueRgb: [185, 28, 28],
    },
    {
      label: 'Below Cost (Loss)',
      value: String(stats.belowCostCount),
      bgRgb: [255, 247, 237],
      borderRgb: [253, 186, 116],
      valueRgb: [194, 65, 12],
    },
    {
      label: 'Above Reference',
      value: String(stats.aboveCount),
      bgRgb: [240, 253, 244],
      borderRgb: [134, 239, 172],
      valueRgb: [22, 163, 74],
    },
  ]);

  autoTable(doc, {
    startY: y,
    margin: { left: 14, right: 14, bottom: 18 },
    head: [[
      'Date',
      'Receipt',
      'Shop',
      'Seller',
      'Product',
      'SKU',
      'Ref Price',
      'Sold At',
      'Diff',
      'Qty',
      'Impact',
    ]],
    body: deviations.map(d => [
      formatDateTime(d.createdAt),
      d.receiptNumber,
      d.shopName,
      d.sellerName,
      d.belowCost ? `${d.productName} [LOSS]` : d.productName,
      d.sku,
      d.referencePrice > 0
        ? `${formatCurrency(d.referencePrice, sym)}${!d.usedSnapshot ? '*' : ''}`
        : '-',
      formatCurrency(d.soldPrice, sym),
      d.referencePrice > 0
        ? `${d.diff > 0 ? '+' : ''}${formatCurrency(d.diff, sym)}`
        : '-',
      String(d.quantity),
      d.referencePrice > 0
        ? `${d.totalImpact > 0 ? '+' : ''}${formatCurrency(d.totalImpact, sym)}`
        : '-',
    ]),
    styles: { fontSize: 7.5, cellPadding: 2, textColor: [15, 23, 42] },
    headStyles: { fillColor: [30, 41, 59], textColor: [255, 255, 255], fontStyle: 'bold' },
    columnStyles: {
      6: { halign: 'right' },
      7: { halign: 'right', fontStyle: 'bold' },
      8: { halign: 'right', fontStyle: 'bold' },
      9: { halign: 'center' },
      10: { halign: 'right', fontStyle: 'bold' },
    },
    didParseCell: data => {
      if (data.section === 'body') {
        const row = deviations[data.row.index];
        if (!row) return;
        if (row.belowCost) {
          data.cell.styles.fillColor = [255, 247, 237];
        } else if (row.direction === 'BELOW') {
          data.cell.styles.fillColor = [254, 242, 242];
        } else {
          data.cell.styles.fillColor = [240, 253, 244];
        }
        if (data.column.index === 8 || data.column.index === 10) {
          data.cell.styles.textColor =
            row.direction === 'BELOW' ? [220, 38, 38] : [22, 163, 74];
        }
      }
    },
  });

  addPageFooters(
    doc,
    `${settings.businessName || 'Diocres POS'} - Price Deviation Audit`
  );

  const safeShop = shopName.toLowerCase().replace(/\s+/g, '_');
  return saveAndOpenPdf(doc, `Price_Deviations_${safeShop}_${toEATYMD()}.pdf`);
}

// ============================================================================
// 7. DEBT MANAGEMENT PDF (RESPECTS ALL / TUNADAI / WANATUDAI SELECTION)
// ============================================================================
export async function downloadDebtsPdf(params: {
  debts: DebtRecord[];
  activeTypeTab: 'ALL' | DebtType;
  statusFilter: string;
  startDate?: string;
  endDate?: string;
  settings: BusinessSettings;
}): Promise<SaveDocumentResult> {
  const { debts, activeTypeTab, statusFilter, startDate, endDate, settings } = params;
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  const sym = settings.currencySymbol || 'TSh';

  const tabMeta: Record<
    'ALL' | DebtType,
    { title: string; fileSlug: string; accent: [number, number, number] }
  > = {
    ALL: {
      title: 'Debt Report - All Debts (Zote: Tunadai & Wanatudai)',
      fileSlug: 'All_Debts',
      accent: [37, 99, 235],
    },
    WE_DEMAND: {
      title: 'Debt Report - Tunadai (Receivables / Customers Who Owe Us)',
      fileSlug: 'Tunadai_Debts',
      accent: [5, 150, 105],
    },
    THEY_DEMAND: {
      title: 'Debt Report - Wanatudai (Payables / Suppliers We Owe)',
      fileSlug: 'Wanatudai_Debts',
      accent: [217, 119, 6],
    },
  };

  const selectedMeta = tabMeta[activeTypeTab];

  const totalAmount = debts.reduce((s, d) => s + (d.amount || 0), 0);
  const totalPaid = debts.reduce((s, d) => s + (d.paidAmount || 0), 0);
  const totalRemaining = debts.reduce(
    (s, d) => s + (d.remainingAmount ?? Math.max(0, (d.amount || 0) - (d.paidAmount || 0))),
    0
  );

  const statusLabels: Record<string, string> = {
    ALL: 'All Statuses',
    PENDING: 'Pending',
    PARTIALLY_PAID: 'Partially Paid',
    DUE_TODAY: 'Due Today',
    OVERDUE: 'Overdue',
    PAID: 'Paid',
    CANCELLED: 'Cancelled',
    ARCHIVED: 'Archived',
  };

  const periodText =
    startDate || endDate
      ? `Due/Date: ${startDate || 'Beginning'} to ${endDate || 'Present'}`
      : 'Period: All Dates';

  let y = drawDocumentHeader(
    doc,
    settings.businessName || 'Diocres POS',
    selectedMeta.title,
    [
      `Status Filter: ${statusLabels[statusFilter] || statusFilter}`,
      periodText,
      `Generated: ${formatDateTime(new Date().toISOString())} EAT`,
    ],
    selectedMeta.accent
  );

  y = drawKpiRow(doc, y, [
    {
      label: 'Total Records',
      value: String(debts.length),
      bgRgb: [241, 245, 249],
      borderRgb: [203, 213, 225],
      valueRgb: [15, 23, 42],
    },
    {
      label: 'Total Debt Value',
      value: formatCurrency(totalAmount, sym),
      bgRgb: [239, 246, 255],
      borderRgb: [147, 197, 253],
      valueRgb: [30, 64, 175],
    },
    {
      label: 'Total Paid',
      value: formatCurrency(totalPaid, sym),
      bgRgb: [240, 253, 244],
      borderRgb: [134, 239, 172],
      valueRgb: [22, 163, 74],
    },
    {
      label: 'Remaining Balance',
      value: formatCurrency(totalRemaining, sym),
      bgRgb: [254, 242, 242],
      borderRgb: [252, 165, 165],
      valueRgb: [185, 28, 28],
    },
  ]);

  const showTypeColumn = activeTypeTab === 'ALL';
  const headRow = showTypeColumn
    ? [
        '#',
        'Name',
        'Type',
        'Contact',
        'Product / Description',
        'Total',
        'Paid',
        'Remaining',
        'Due Date',
        'Status',
      ]
    : [
        '#',
        'Name',
        'Contact',
        'Product / Description',
        'Total',
        'Paid',
        'Remaining',
        'Due Date',
        'Status',
      ];

  const bodyRows =
    debts.length > 0
      ? debts.map((d, index) => {
          const typeLabel = d.type === 'WE_DEMAND' ? 'Tunadai' : 'Wanatudai';
          const statusLabel = statusLabels[d.status] || d.status;
          const dueText = d.dueDate ? formatDate(d.dueDate) : '-';
          const desc = [d.productDescription, d.notes].filter(Boolean).join(' - ') || '-';
          const origAmount = d.amount || 0;
          const paidAmt = d.paidAmount || 0;
          const remAmt = d.remainingAmount ?? Math.max(0, origAmount - paidAmt);

          return showTypeColumn
            ? [
                String(index + 1),
                d.debtorName,
                typeLabel,
                d.contact || '-',
                desc,
                formatCurrency(origAmount, sym),
                formatCurrency(paidAmt, sym),
                formatCurrency(remAmt, sym),
                dueText,
                statusLabel,
              ]
            : [
                String(index + 1),
                d.debtorName,
                d.contact || '-',
                desc,
                formatCurrency(origAmount, sym),
                formatCurrency(paidAmt, sym),
                formatCurrency(remAmt, sym),
                dueText,
                statusLabel,
              ];
        })
      : [
          showTypeColumn
            ? ['-', 'No debt records match the selected filter.', '', '', '', '', '', '', '', '']
            : ['-', 'No debt records match the selected filter.', '', '', '', '', '', '', ''],
        ];

  const amountStartIdx = showTypeColumn ? 5 : 4;
  const statusIdx = showTypeColumn ? 9 : 8;

  autoTable(doc, {
    startY: y,
    margin: { left: 14, right: 14, bottom: 18 },
    head: [headRow],
    body: bodyRows,
    styles: {
      fontSize: 8,
      cellPadding: 2.3,
      textColor: [15, 23, 42],
    },
    headStyles: {
      fillColor: [30, 41, 59],
      textColor: [255, 255, 255],
      fontStyle: 'bold',
    },
    columnStyles: {
      0: { cellWidth: 10, halign: 'center' },
      1: { fontStyle: 'bold' },
      [amountStartIdx]: { halign: 'right' },
      [amountStartIdx + 1]: { halign: 'right', textColor: [22, 163, 74] },
      [amountStartIdx + 2]: { halign: 'right', fontStyle: 'bold', textColor: [185, 28, 28] },
      [amountStartIdx + 3]: { halign: 'center' },
      [statusIdx]: { halign: 'center', fontStyle: 'bold' },
    },
    alternateRowStyles: { fillColor: [248, 250, 252] },
    didParseCell: data => {
      if (data.section === 'body') {
        if (showTypeColumn && data.column.index === 2) {
          const val = String(data.cell.raw || '');
          data.cell.styles.fontStyle = 'bold';
          data.cell.styles.textColor =
            val === 'Tunadai' ? [5, 150, 105] : [217, 119, 6];
        }
        if (data.column.index === statusIdx) {
          const val = String(data.cell.raw || '');
          if (val === 'Overdue') {
            data.cell.styles.textColor = [220, 38, 38];
          } else if (val === 'Paid') {
            data.cell.styles.textColor = [22, 163, 74];
          } else if (val === 'Due Today') {
            data.cell.styles.textColor = [217, 119, 6];
          }
        }
      }
    },
  });

  addPageFooters(
    doc,
    `${settings.businessName || 'Diocres POS'} - Debt Management Report | ${settings.phone || ''}`
  );

  return saveAndOpenPdf(doc, `Debt_Report_${selectedMeta.fileSlug}_${toEATYMD()}.pdf`);
}

// ============================================================================
// 8. SUPPLIER PURCHASES REPORT PDF
// ============================================================================
export async function downloadPurchasesPdf(params: {
  purchases: Purchase[];
  shopName: string;
  periodLabel: string;
  startDate?: string;
  endDate?: string;
  settings: BusinessSettings;
}): Promise<SaveDocumentResult> {
  const { purchases, shopName, periodLabel, startDate, endDate, settings } = params;
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  const sym = settings.currencySymbol || 'TSh';

  const totalSpend = purchases.reduce((sum, p) => sum + (p.totalAmount || 0), 0);
  const totalUnits = purchases.reduce(
    (sum, p) =>
      sum + (p.items || []).reduce((itemSum, item) => itemSum + (item.quantity || 0), 0),
    0
  );
  const paidSpend = purchases
    .filter(p => p.paymentStatus === 'PAID')
    .reduce((sum, p) => sum + (p.totalAmount || 0), 0);
  const unpaidSpend = Math.max(0, totalSpend - paidSpend);

  const rangeText =
    startDate && endDate
      ? startDate === endDate
        ? `Date: ${startDate} (${periodLabel})`
        : `Period: ${startDate} to ${endDate} (${periodLabel})`
      : `Period: ${periodLabel}`;

  let y = drawDocumentHeader(
    doc,
    settings.businessName || 'Diocres POS',
    'Supplier Purchases Report',
    [
      `Shop: ${shopName}`,
      rangeText,
      `Generated: ${formatDateTime(new Date().toISOString())} EAT`,
    ],
    [37, 99, 235]
  );

  y = drawKpiRow(doc, y, [
    {
      label: 'Purchase Orders',
      value: String(purchases.length),
      bgRgb: [241, 245, 249],
      borderRgb: [203, 213, 225],
      valueRgb: [15, 23, 42],
    },
    {
      label: 'Total Units Received',
      value: String(totalUnits),
      bgRgb: [243, 232, 255],
      borderRgb: [216, 180, 254],
      valueRgb: [126, 34, 206],
    },
    {
      label: 'Total Spend',
      value: formatCurrency(totalSpend, sym),
      bgRgb: [239, 246, 255],
      borderRgb: [147, 197, 253],
      valueRgb: [30, 64, 175],
    },
    {
      label: 'Unpaid / Partial',
      value: formatCurrency(unpaidSpend, sym),
      bgRgb: [254, 243, 199],
      borderRgb: [252, 211, 77],
      valueRgb: [180, 83, 9],
    },
  ]);

  autoTable(doc, {
    startY: y,
    margin: { left: 14, right: 14, bottom: 18 },
    head: [[
      '#',
      'Date & Time',
      'PO #',
      'Shop',
      'Supplier',
      'Invoice #',
      'Items Received',
      'Payment',
      'Total',
    ]],
    body:
      purchases.length > 0
        ? purchases.map((p, idx) => [
            String(idx + 1),
            formatDateTime(p.createdAt),
            p.purchaseNumber || '-',
            p.shopName || 'N/A',
            p.supplierName || 'Walk-in Supplier',
            p.invoiceNumber || '-',
            (p.items || [])
              .map(
                i =>
                  `${i.quantity}x ${i.productName} (@ ${formatCurrency(i.unitCost, sym)})`
              )
              .join(', '),
            p.paymentStatus,
            formatCurrency(p.totalAmount, sym),
          ])
        : [['-', 'No purchases found for the selected period.', '', '', '', '', '', '', '']],
    styles: {
      fontSize: 8,
      cellPadding: 2.3,
      textColor: [15, 23, 42],
    },
    headStyles: {
      fillColor: [30, 41, 59],
      textColor: [255, 255, 255],
      fontStyle: 'bold',
    },
    columnStyles: {
      0: { cellWidth: 10, halign: 'center' },
      1: { cellWidth: 30 },
      2: { cellWidth: 26, fontStyle: 'bold' },
      3: { cellWidth: 24 },
      4: { cellWidth: 28, fontStyle: 'bold' },
      5: { cellWidth: 22 },
      6: { cellWidth: 'auto' },
      7: { cellWidth: 20, halign: 'center', fontStyle: 'bold' },
      8: { cellWidth: 28, halign: 'right', fontStyle: 'bold' },
    },
    alternateRowStyles: { fillColor: [248, 250, 252] },
    didParseCell: data => {
      if (data.section === 'body' && data.column.index === 7) {
        const val = String(data.cell.raw || '');
        if (val === 'PAID') {
          data.cell.styles.textColor = [22, 163, 74];
        } else if (val === 'PARTIAL') {
          data.cell.styles.textColor = [217, 119, 6];
        } else if (val === 'UNPAID') {
          data.cell.styles.textColor = [220, 38, 38];
        }
      }
    },
  });

  addPageFooters(
    doc,
    `${settings.businessName || 'Diocres POS'} - Purchases Report | ${settings.phone || ''}`
  );

  const safePeriod = periodLabel.toLowerCase().replace(/\s+/g, '_');
  const safeShop = shopName.toLowerCase().replace(/\s+/g, '_');
  return saveAndOpenPdf(doc, `Purchases_${safeShop}_${safePeriod}_${toEATYMD()}.pdf`);
}

// ============================================================================
// 9. OPERATING EXPENSES REPORT PDF
// ============================================================================
export async function downloadExpensesPdf(params: {
  expenses: {
    id: string;
    title: string;
    category: string;
    categoryLabel: string;
    amount: number;
    paymentMethod: string;
    reference?: string;
    notes?: string;
    createdAt: string;
    createdByName: string;
  }[];
  periodLabel: string;
  startDate?: string;
  endDate?: string;
  searchQuery?: string;
  categoryFilterLabel?: string;
  topCategoryLabel: string;
  settings: BusinessSettings;
}): Promise<SaveDocumentResult> {
  const {
    expenses,
    periodLabel,
    startDate,
    endDate,
    searchQuery,
    categoryFilterLabel,
    topCategoryLabel,
    settings,
  } = params;

  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  const sym = settings.currencySymbol || 'TSh';

  // ---- Totals & category breakdown ----
  const totalSpent = expenses.reduce((s, e) => s + (e.amount || 0), 0);

  const byCategory: Record<string, { label: string; total: number; count: number }> = {};
  expenses.forEach(e => {
    if (!byCategory[e.category]) {
      byCategory[e.category] = { label: e.categoryLabel, total: 0, count: 0 };
    }
    byCategory[e.category].total += e.amount || 0;
    byCategory[e.category].count += 1;
  });
  const categoryRows = Object.values(byCategory).sort((a, b) => b.total - a.total);

  // ---- Filter context line ----
  const filterBits: string[] = [];
  if (startDate || endDate) {
    filterBits.push(`Range: ${startDate || 'Beginning'} → ${endDate || 'Present'}`);
  }
  if (searchQuery) filterBits.push(`Search: "${searchQuery}"`);
  if (categoryFilterLabel && categoryFilterLabel !== 'All Categories') {
    filterBits.push(`Category: ${categoryFilterLabel}`);
  }

  // ---- Header ----
  let y = drawDocumentHeader(
    doc,
    settings.businessName || 'Diocres POS',
    'Operating Expenses Report',
    [
      `Period: ${periodLabel}`,
      filterBits.length > 0 ? filterBits.join(' • ') : 'No extra filters',
      `Generated: ${formatDateTime(new Date().toISOString())} EAT`,
    ],
    [185, 28, 28]
  );

  // ---- KPI cards ----
  y = drawKpiRow(doc, y, [
    {
      label: 'Total Spend',
      value: formatCurrency(totalSpent, sym),
      bgRgb: [254, 242, 242],
      borderRgb: [252, 165, 165],
      valueRgb: [185, 28, 28],
    },
    {
      label: 'Transactions',
      value: String(expenses.length),
      bgRgb: [239, 246, 255],
      borderRgb: [147, 197, 253],
      valueRgb: [30, 64, 175],
    },
    {
      label: 'Top Category',
      value: topCategoryLabel || 'No data',
      bgRgb: [243, 232, 255],
      borderRgb: [216, 180, 254],
      valueRgb: [126, 34, 206],
    },
  ]);

  // ---- Category breakdown (only when 2+ categories) ----
  if (categoryRows.length > 1) {
    const pageHeight = doc.internal.pageSize.getHeight();
    if (y > pageHeight - 40) {
      doc.addPage();
      y = 18;
    }

    doc.setFillColor(239, 246, 255);
    doc.rect(14, y, doc.internal.pageSize.getWidth() - 28, 7.5, 'F');
    doc.setFillColor(37, 99, 235);
    doc.rect(14, y, 2.2, 7.5, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10);
    doc.setTextColor(30, 41, 59);
    doc.text('Spend by Category', 19, y + 5.2);
    y += 9.5;

    autoTable(doc, {
      startY: y,
      margin: { left: 14, right: 14, bottom: 18 },
      head: [['Category', 'Transactions', 'Total', '% of Spend']],
      body: categoryRows.map(r => [
        r.label,
        String(r.count),
        formatCurrency(r.total, sym),
        totalSpent > 0 ? `${((r.total / totalSpent) * 100).toFixed(1)}%` : '0%',
      ]),
      styles: { fontSize: 8.5, cellPadding: 2.3, textColor: [15, 23, 42] },
      headStyles: { fillColor: [30, 41, 59], textColor: [255, 255, 255], fontStyle: 'bold' },
      columnStyles: {
        1: { halign: 'right' },
        2: { halign: 'right', fontStyle: 'bold', textColor: [185, 28, 28] },
        3: { halign: 'right', textColor: [100, 116, 139] },
      },
      alternateRowStyles: { fillColor: [248, 250, 252] },
    });

    y = getLastAutoTableY(doc, y + 25) + 7;
  }

  // ---- Transactions table ----
  const pageHeight2 = doc.internal.pageSize.getHeight();
  if (y > pageHeight2 - 40) {
    doc.addPage();
    y = 18;
  }

  doc.setFillColor(239, 246, 255);
  doc.rect(14, y, doc.internal.pageSize.getWidth() - 28, 7.5, 'F');
  doc.setFillColor(37, 99, 235);
  doc.rect(14, y, 2.2, 7.5, 'F');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.setTextColor(30, 41, 59);
  doc.text('Transactions', 19, y + 5.2);
  y += 9.5;

  autoTable(doc, {
    startY: y,
    margin: { left: 14, right: 14, bottom: 18 },
    head: [['Date', 'Title', 'Category', 'Payment', 'Reference', 'Recorded By', 'Amount']],
    body:
      expenses.length > 0
        ? expenses.map(e => [
            formatDateTime(e.createdAt),
            e.title,
            e.categoryLabel,
            e.paymentMethod,
            e.reference || '-',
            e.createdByName,
            formatCurrency(e.amount, sym),
          ])
        : [['No expenses match the selected filters.', '', '', '', '', '', '']],
    styles: { fontSize: 8, cellPadding: 2.3, textColor: [15, 23, 42] },
    headStyles: { fillColor: [30, 41, 59], textColor: [255, 255, 255], fontStyle: 'bold' },
    columnStyles: {
      0: { cellWidth: 32 },
      1: { cellWidth: 'auto', fontStyle: 'bold' },
      2: { cellWidth: 34 },
      3: { cellWidth: 24, halign: 'center' },
      4: { cellWidth: 28 },
      5: { cellWidth: 28 },
      6: { cellWidth: 28, halign: 'right', fontStyle: 'bold', textColor: [185, 28, 28] },
    },
    alternateRowStyles: { fillColor: [254, 242, 242] },
  });

  addPageFooters(
    doc,
    `${settings.businessName || 'Diocres POS'} - Expenses Report | ${settings.phone || ''}`
  );

  return saveAndOpenPdf(
    doc,
    `Expenses_Report_${periodLabel.replace(/\s+/g, '_')}_${toEATYMD()}.pdf`
  );
}

// ============================================================================
// 10. PROJECT CONTACTS DIRECTORY PDF
// ============================================================================
export async function downloadProjectContactsPdf(params: {
  project: Project;
  settings: BusinessSettings;
}): Promise<SaveDocumentResult> {
  const { project, settings } = params;
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });

  const formatPhone = (p: string) => {
    const digits = String(p || '').replace(/[^\d]/g, '');
    if (digits.startsWith('255') && digits.length === 12) {
      return `0${digits.slice(3, 6)} ${digits.slice(6, 9)} ${digits.slice(9)}`;
    }
    return p || '-';
  };

  let y = drawDocumentHeader(
    doc,
    settings.businessName || 'Diocres POS',
    `Project Contacts: ${project.name}`,
    [
      `Contacts: ${project.contacts.length}`,
      project.description ? `Note: ${project.description}` : 'Directory Export',
      `Generated: ${formatDateTime(new Date().toISOString())} EAT`,
    ],
    [37, 99, 235]
  );

  autoTable(doc, {
    startY: y,
    margin: { left: 14, right: 14, bottom: 18 },
    head: [['#', 'Contact Name', 'Phone Number', 'Notes']],
    body:
      project.contacts.length > 0
        ? project.contacts.map((c, idx) => [
            String(idx + 1),
            c.name,
            formatPhone(c.phone),
            c.notes || '-',
          ])
        : [['-', 'No contacts recorded in this project yet.', '', '']],
    styles: {
      fontSize: 8.5,
      cellPadding: 2.5,
      textColor: [15, 23, 42],
    },
    headStyles: {
      fillColor: [30, 41, 59],
      textColor: [255, 255, 255],
      fontStyle: 'bold',
    },
    columnStyles: {
      0: { cellWidth: 12, halign: 'center' },
      1: { fontStyle: 'bold', cellWidth: 54 },
      2: { cellWidth: 42 },
      3: { cellWidth: 'auto' },
    },
    alternateRowStyles: { fillColor: [248, 250, 252] },
  });

  addPageFooters(
    doc,
    `${settings.businessName || 'Diocres POS'} - Project Contacts | ${settings.phone || ''}`
  );

  const safeName = project.name.replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_|_$/g, '') || 'Project';
  return saveAndOpenPdf(doc, `${safeName}_Contacts_${toEATYMD()}.pdf`);
}
