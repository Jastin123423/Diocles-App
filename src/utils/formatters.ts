export const EAT_TIMEZONE = 'Africa/Dar_es_Salaam';
export const EAT_OFFSET_MS = 3 * 60 * 60 * 1000; // East Africa Time (UTC+3, no DST)

export function formatCurrency(amount: number, currencySymbol: string = 'TSh'): string {
  const sym = (currencySymbol || 'TSh').trim();
  if (isNaN(amount) || amount === null || amount === undefined) {
    return `${sym} 0`;
  }
  const formatted = amount.toLocaleString('en-US', {
    minimumFractionDigits: amount % 1 !== 0 ? 2 : 0,
    maximumFractionDigits: 2,
  });
  return `${sym} ${formatted}`;
}

export function formatDate(isoString: string): string {
  try {
    const d = new Date(isoString);
    return d.toLocaleDateString('en-US', {
      timeZone: EAT_TIMEZONE,
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    });
  } catch {
    return isoString;
  }
}

export function formatDateTime(isoString: string): string {
  try {
    const d = new Date(isoString);
    return d.toLocaleDateString('en-US', {
      timeZone: EAT_TIMEZONE,
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return isoString;
  }
}

export function formatTime(isoString: string): string {
  try {
    const d = new Date(isoString);
    return d.toLocaleTimeString('en-US', {
      timeZone: EAT_TIMEZONE,
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return isoString;
  }
}

/**
 * Returns YYYY-MM-DD in East Africa Time (UTC+3 / Africa/Dar_es_Salaam).
 */
export function toEATYMD(date: Date | string | number = new Date()): string {
  const d = date instanceof Date ? date : new Date(date);
  if (isNaN(d.getTime())) return '';
  const eat = new Date(d.getTime() + EAT_OFFSET_MS);
  const y = eat.getUTCFullYear();
  const m = String(eat.getUTCMonth() + 1).padStart(2, '0');
  const day = String(eat.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/**
 * Backwards-compatible alias — always returns YYYY-MM-DD in East Africa Time (UTC+3).
 */
export function toLocalYMD(date: Date = new Date()): string {
  return toEATYMD(date);
}

/**
 * Returns YYYY-MM-DD shifted by `daysOffset` days in East Africa Time (e.g. -1 for yesterday).
 */
export function getEATDateOffsetYMD(daysOffset: number, baseDate: Date = new Date()): string {
  const eatNow = new Date(baseDate.getTime() + EAT_OFFSET_MS);
  const shifted = new Date(
    Date.UTC(eatNow.getUTCFullYear(), eatNow.getUTCMonth(), eatNow.getUTCDate() + daysOffset)
  );
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const day = String(shifted.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/**
 * Returns YYYY-MM-01 for the current month in East Africa Time.
 */
export function getEATMonthStartYMD(baseDate: Date = new Date()): string {
  const eatNow = new Date(baseDate.getTime() + EAT_OFFSET_MS);
  const y = eatNow.getUTCFullYear();
  const m = String(eatNow.getUTCMonth() + 1).padStart(2, '0');
  return `${y}-${m}-01`;
}

/**
 * Returns YYYY-01-01 for the current year in East Africa Time.
 */
export function getEATYearStartYMD(baseDate: Date = new Date()): string {
  const eatNow = new Date(baseDate.getTime() + EAT_OFFSET_MS);
  return `${eatNow.getUTCFullYear()}-01-01`;
}

/**
 * Returns epoch ms for 00:00:00.000 East Africa Time (UTC+3) on the given YYYY-MM-DD date.
 */
export function parseLocalStartOfDay(dateStr: string): number {
  const parts = dateStr.split('-').map(Number);
  if (parts.length === 3 && !parts.some(isNaN)) {
    return Date.UTC(parts[0], parts[1] - 1, parts[2], 0, 0, 0, 0) - EAT_OFFSET_MS;
  }
  return new Date(dateStr).getTime();
}

/**
 * Returns epoch ms for 23:59:59.999 East Africa Time (UTC+3) on the given YYYY-MM-DD date.
 */
export function parseLocalEndOfDay(dateStr: string): number {
  const parts = dateStr.split('-').map(Number);
  if (parts.length === 3 && !parts.some(isNaN)) {
    return Date.UTC(parts[0], parts[1] - 1, parts[2], 23, 59, 59, 999) - EAT_OFFSET_MS;
  }
  return new Date(dateStr).getTime() + 86399999;
}

/**
 * Builds a Date representing the chosen EAT calendar date (YYYY-MM-DD)
 * while keeping the current East Africa wall-clock time.
 */
export function buildEATDateWithCurrentTime(dateStr: string, now: Date = new Date()): Date {
  const parts = dateStr.split('-').map(Number);
  if (parts.length !== 3 || parts.some(isNaN)) {
    return new Date(NaN);
  }
  const eatNow = new Date(now.getTime() + EAT_OFFSET_MS);
  const utcMs =
    Date.UTC(
      parts[0],
      parts[1] - 1,
      parts[2],
      eatNow.getUTCHours(),
      eatNow.getUTCMinutes(),
      eatNow.getUTCSeconds(),
      eatNow.getUTCMilliseconds()
    ) - EAT_OFFSET_MS;
  return new Date(utcMs);
}

export function generateReceiptNumber(date?: Date): string {
  const d = date || new Date();
  const dateStr = toEATYMD(d).replace(/-/g, '');
  const rand = Math.floor(1000 + Math.random() * 9000);
  return `REC-${dateStr}-${rand}`;
}

export function generatePurchaseNumber(): string {
  const dateStr = toEATYMD(new Date()).replace(/-/g, '');
  const rand = Math.floor(1000 + Math.random() * 9000);
  return `PO-${dateStr}-${rand}`;
}
