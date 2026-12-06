import {
  BEEM_SENDERS,
  BeemSender,
  DebtAutoNotifyFrequency,
  DebtAutoNotifySettings,
  DebtRecord,
  DebtReminderLog,
  User,
} from '../types';
import { db } from '../db/storage';
import { generateUUID } from '../utils/crypto';
import { DebtService } from './debtService';
import { normalizePhone, sendDebtReminder } from './beemService';
import { SyncService } from './syncService';

const SETTINGS_KEY = 'diocres_debt_auto_notify_settings_v1';
const HISTORY_KEY = 'diocres_debt_auto_notify_history_v2';
const LEGACY_SENT_LOG_KEY = 'diocres_debt_auto_notify_sent_map_v1';

// Strict scheduling constants (local clock)
const MORNING_START_HOUR = 7; // Earliest local hour (7:00 AM) to start sending morning reminders
const TWICE_DAILY_MIN_GAP_MS = 9.5 * 60 * 60 * 1000; // 9.5 hours (right inside 9–10 hours gap)
const ONCE_DAILY_MIN_GAP_MS = 20 * 60 * 60 * 1000; // Minimum 20h gap + max 1 per calendar day
const ONCE_PER_2_DAYS_MIN_GAP_MS = 46 * 60 * 60 * 1000; // ~2 days minimum gap
const FAILED_ATTEMPT_COOLDOWN_MS = 2 * 60 * 60 * 1000; // Wait 2h after a failed attempt before auto-retrying

export const AUTO_NOTIFY_OPTIONS: Array<{
  value: DebtAutoNotifyFrequency;
  label: string;
  shortLabel: string;
  description: string;
}> = [
  {
    value: 'OFF',
    label: 'Off (Manual Only)',
    shortLabel: 'Off',
    description: 'Do not send automatic SMS reminders.',
  },
  {
    value: 'ONCE_PER_2_DAYS',
    label: 'Once per 2 days',
    shortLabel: '1x / 2 days',
    description: 'Sends 1 SMS every 2 days (starting morning) to due-today and overdue customers.',
  },
  {
    value: 'ONCE_PER_DAY',
    label: 'Once per day',
    shortLabel: '1x / day',
    description: 'Sends at most 1 SMS per day (starting morning) to due-today and overdue customers.',
  },
  {
    value: 'TWICE_PER_DAY',
    label: 'Twice per day',
    shortLabel: '2x / day',
    description: 'Sends 1st SMS in the morning and 2nd SMS after a 9–10 hour gap (max 2 per day).',
  },
];

export interface DebtAutoSendHistoryEntry {
  lastSentAt?: string;
  lastAttemptAt?: string;
  dailyCounts: Record<string, number>;
}

let isDispatchInProgress = false;

export function getLocalDateKey(date: Date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function loadAutoNotifySettings(): DebtAutoNotifySettings {
  const validFreq: DebtAutoNotifyFrequency[] = [
    'OFF',
    'ONCE_PER_2_DAYS',
    'ONCE_PER_DAY',
    'TWICE_PER_DAY',
  ];

  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<DebtAutoNotifySettings>;
      const frequency =
        parsed.frequency && validFreq.includes(parsed.frequency) ? parsed.frequency : 'OFF';
      const defaultSender =
        parsed.defaultSender && (BEEM_SENDERS as readonly string[]).includes(parsed.defaultSender)
          ? (parsed.defaultSender as BeemSender)
          : BEEM_SENDERS[0];
      return {
        frequency,
        defaultSender,
        updatedAt: parsed.updatedAt,
        lastRunAt: parsed.lastRunAt,
      };
    }
  } catch {
    /* ignore */
  }

  // Fallback to D1-synced settings if localStorage was cleared
  try {
    const appSettings = db.getSettings();
    const frequency =
      appSettings.debtAutoNotifyFrequency &&
      validFreq.includes(appSettings.debtAutoNotifyFrequency)
        ? appSettings.debtAutoNotifyFrequency
        : 'OFF';
    const defaultSender =
      appSettings.debtAutoNotifySender &&
      (BEEM_SENDERS as readonly string[]).includes(appSettings.debtAutoNotifySender)
        ? (appSettings.debtAutoNotifySender as BeemSender)
        : BEEM_SENDERS[0];
    return {
      frequency,
      defaultSender,
      lastRunAt: appSettings.debtAutoNotifyLastRunAt,
    };
  } catch {
    /* ignore */
  }

  return {
    frequency: 'OFF',
    defaultSender: BEEM_SENDERS[0],
  };
}

export function saveAutoNotifySettings(
  settings: DebtAutoNotifySettings,
  syncToCloud = true
): DebtAutoNotifySettings {
  const now = new Date().toISOString();
  const next: DebtAutoNotifySettings = {
    ...settings,
    updatedAt: now,
  };
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
  } catch {
    /* ignore */
  }

  if (syncToCloud) {
    try {
      const currentSettings = db.getSettings();
      const updatedSettings = {
        ...currentSettings,
        debtAutoNotifyFrequency: next.frequency,
        debtAutoNotifySender: next.defaultSender,
        debtAutoNotifyLastRunAt: next.lastRunAt,
      };
      db.saveSettings(updatedSettings);
      db.enqueueSync({
        id: generateUUID(),
        operation: 'UPDATE_SETTINGS',
        entityType: 'SETTINGS',
        entityId: 'global',
        payload: updatedSettings,
        status: 'PENDING',
        createdAt: now,
      });
      void SyncService.processSyncQueue(undefined, true).catch(() => {});
    } catch {
      /* ignore */
    }
  }

  return next;
}

function loadHistoryMap(): Record<string, DebtAutoSendHistoryEntry> {
  try {
    const raw = localStorage.getItem(HISTORY_KEY);
    if (raw) {
      return JSON.parse(raw) as Record<string, DebtAutoSendHistoryEntry>;
    }
    // One-time migration from legacy sent map
    const legacyRaw = localStorage.getItem(LEGACY_SENT_LOG_KEY);
    if (legacyRaw) {
      const legacy = JSON.parse(legacyRaw) as Record<string, string>;
      const migrated: Record<string, DebtAutoSendHistoryEntry> = {};
      for (const [debtId, iso] of Object.entries(legacy)) {
        const dt = new Date(iso);
        if (!Number.isNaN(dt.getTime())) {
          const dayKey = getLocalDateKey(dt);
          migrated[debtId] = {
            lastSentAt: iso,
            dailyCounts: { [dayKey]: 1 },
          };
        }
      }
      saveHistoryMap(migrated);
      return migrated;
    }
  } catch {
    /* ignore */
  }
  return {};
}

function saveHistoryMap(map: Record<string, DebtAutoSendHistoryEntry>): void {
  try {
    // Prune dailyCounts older than 7 days to keep storage tiny
    const cutoffDate = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
    const cutoffKey = getLocalDateKey(cutoffDate);
    const cleaned: Record<string, DebtAutoSendHistoryEntry> = {};
    for (const [id, entry] of Object.entries(map)) {
      const nextCounts: Record<string, number> = {};
      for (const [dayKey, count] of Object.entries(entry.dailyCounts || {})) {
        if (dayKey >= cutoffKey) nextCounts[dayKey] = count;
      }
      cleaned[id] = { ...entry, dailyCounts: nextCounts };
    }
    localStorage.setItem(HISTORY_KEY, JSON.stringify(cleaned));
  } catch {
    /* ignore */
  }
}

/**
 * Resolves the effective Auto-Notify frequency for a given debt.
 * Frozen debts are ALWAYS 'OFF'.
 * Otherwise, customer-specific override takes precedence over global setting.
 */
export function getEffectiveAutoNotifyFrequency(
  debt: DebtRecord,
  globalSettings: DebtAutoNotifySettings
): DebtAutoNotifyFrequency {
  if (debt.isFrozen) return 'OFF';
  if (debt.autoNotifyFrequency !== undefined) {
    return debt.autoNotifyFrequency;
  }
  return globalSettings.frequency;
}

/**
 * Returns how many reminders have been sent to this debt today (local calendar day)
 * and the latest sent timestamp (combining auto history + debt's reminder log).
 */
export function getDebtTodaySendInfo(
  debt: DebtRecord,
  now: Date = new Date(),
  historyMap: Record<string, DebtAutoSendHistoryEntry> = loadHistoryMap()
): { sentToday: number; lastSentMs: number; lastAttemptMs: number } {
  const todayKey = getLocalDateKey(now);
  const entry = historyMap[debt.id];

  let sentTodayFromHistory = entry?.dailyCounts?.[todayKey] || 0;
  let lastSentMs = entry?.lastSentAt ? Date.parse(entry.lastSentAt) : 0;
  if (!Number.isFinite(lastSentMs)) lastSentMs = 0;

  let lastAttemptMs = entry?.lastAttemptAt ? Date.parse(entry.lastAttemptAt) : 0;
  if (!Number.isFinite(lastAttemptMs)) lastAttemptMs = 0;

  // Also count successful reminders recorded directly on debt.reminders today
  let sentTodayFromDebtLogs = 0;
  if (Array.isArray(debt.reminders)) {
    for (const r of debt.reminders) {
      if (!r.success || !r.sentAt) continue;
      const dt = new Date(r.sentAt);
      const t = dt.getTime();
      if (!Number.isFinite(t)) continue;
      if (t > lastSentMs) lastSentMs = t;
      if (getLocalDateKey(dt) === todayKey) {
        sentTodayFromDebtLogs++;
      }
    }
  }

  if (debt.lastReminderSentAt) {
    const dt = new Date(debt.lastReminderSentAt);
    const t = dt.getTime();
    if (Number.isFinite(t)) {
      if (t > lastSentMs) lastSentMs = t;
      if (getLocalDateKey(dt) === todayKey && sentTodayFromDebtLogs === 0) {
        sentTodayFromDebtLogs = 1;
      }
    }
  }

  return {
    sentToday: Math.max(sentTodayFromHistory, sentTodayFromDebtLogs),
    lastSentMs,
    lastAttemptMs,
  };
}

/**
 * Checks whether a single debt is eligible for Auto-Notify right now.
 */
export function isDebtBasicEligible(debt: DebtRecord): boolean {
  if (debt.isFrozen) return false;
  if (debt.type !== 'WE_DEMAND') return false;
  if (debt.status !== 'DUE_TODAY' && debt.status !== 'OVERDUE') return false;
  const remaining =
    debt.remainingAmount !== undefined
      ? debt.remainingAmount
      : Math.max(0, debt.amount - (debt.paidAmount || 0));
  if (remaining <= 0) return false;
  if (!debt.contact || !normalizePhone(debt.contact)) return false;
  return true;
}

/**
 * Returns customers (WE_DEMAND) who are NOT frozen, have a valid phone,
 * remaining balance > 0, due today or overdue, AND have an active effective Auto-Notify frequency.
 */
export function getEligibleAutoNotifyDebts(
  debts: DebtRecord[],
  globalSettings: DebtAutoNotifySettings = loadAutoNotifySettings()
): DebtRecord[] {
  return debts.filter(
    debt =>
      isDebtBasicEligible(debt) &&
      getEffectiveAutoNotifyFrequency(debt, globalSettings) !== 'OFF'
  );
}

/**
 * Returns ALL due-today / overdue non-frozen WE_DEMAND debts with valid phone
 * (used to preview how many customers would receive messages when global Auto-Notify is enabled).
 */
export function getDueOrOverdueNonFrozenDebts(debts: DebtRecord[]): DebtRecord[] {
  return debts.filter(isDebtBasicEligible);
}

export interface SendEligibilityResult {
  canSend: boolean;
  reason?:
    | 'OFF'
    | 'FROZEN'
    | 'BEFORE_MORNING'
    | 'DAILY_LIMIT_REACHED'
    | 'GAP_NOT_ELAPSED'
    | 'FAILED_COOLDOWN';
  nextEligibleAt?: string;
}

/**
 * Strictly enforces:
 * - No sending before 7:00 AM local time (morning window)
 * - TWICE_PER_DAY: max 2/day, 1st in morning, 2nd ONLY after 9.5 hours (9–10 hour gap)
 * - ONCE_PER_DAY: max 1/day, min 20 hours since last message
 * - ONCE_PER_2_DAYS: max 1 every 2 days (min 46 hours since last message)
 * - Failed attempts cool down for 2 hours so failed numbers are never spammed
 */
export function evaluateDebtSendWindow(
  debt: DebtRecord,
  frequency: DebtAutoNotifyFrequency,
  now: Date = new Date(),
  historyMap: Record<string, DebtAutoSendHistoryEntry> = loadHistoryMap()
): SendEligibilityResult {
  if (debt.isFrozen) return { canSend: false, reason: 'FROZEN' };
  if (frequency === 'OFF') return { canSend: false, reason: 'OFF' };

  const nowMs = now.getTime();
  const localHour = now.getHours();
  const { sentToday, lastSentMs, lastAttemptMs } = getDebtTodaySendInfo(debt, now, historyMap);

  // Guard against rapid retries after a network/gateway failure
  if (lastAttemptMs > lastSentMs && nowMs - lastAttemptMs < FAILED_ATTEMPT_COOLDOWN_MS) {
    return {
      canSend: false,
      reason: 'FAILED_COOLDOWN',
      nextEligibleAt: new Date(lastAttemptMs + FAILED_ATTEMPT_COOLDOWN_MS).toISOString(),
    };
  }

  // Respect morning start hour (7:00 AM local) for the first message of the day
  if (sentToday === 0 && localHour < MORNING_START_HOUR) {
    const nextMorning = new Date(now);
    nextMorning.setHours(MORNING_START_HOUR, 0, 0, 0);
    return {
      canSend: false,
      reason: 'BEFORE_MORNING',
      nextEligibleAt: nextMorning.toISOString(),
    };
  }

  if (frequency === 'TWICE_PER_DAY') {
    if (sentToday >= 2) {
      const tomorrowMorning = new Date(now);
      tomorrowMorning.setDate(tomorrowMorning.getDate() + 1);
      tomorrowMorning.setHours(MORNING_START_HOUR, 0, 0, 0);
      return {
        canSend: false,
        reason: 'DAILY_LIMIT_REACHED',
        nextEligibleAt: tomorrowMorning.toISOString(),
      };
    }

    // Both 1st->2nd same-day AND previous-evening->next-morning require at least 9.5 hours gap
    if (lastSentMs > 0 && nowMs - lastSentMs < TWICE_DAILY_MIN_GAP_MS) {
      return {
        canSend: false,
        reason: 'GAP_NOT_ELAPSED',
        nextEligibleAt: new Date(lastSentMs + TWICE_DAILY_MIN_GAP_MS).toISOString(),
      };
    }

    return { canSend: true };
  }

  if (frequency === 'ONCE_PER_DAY') {
    if (sentToday >= 1) {
      const tomorrowMorning = new Date(now);
      tomorrowMorning.setDate(tomorrowMorning.getDate() + 1);
      tomorrowMorning.setHours(MORNING_START_HOUR, 0, 0, 0);
      return {
        canSend: false,
        reason: 'DAILY_LIMIT_REACHED',
        nextEligibleAt: tomorrowMorning.toISOString(),
      };
    }
    if (lastSentMs > 0 && nowMs - lastSentMs < ONCE_DAILY_MIN_GAP_MS) {
      return {
        canSend: false,
        reason: 'GAP_NOT_ELAPSED',
        nextEligibleAt: new Date(lastSentMs + ONCE_DAILY_MIN_GAP_MS).toISOString(),
      };
    }
    return { canSend: true };
  }

  if (frequency === 'ONCE_PER_2_DAYS') {
    if (sentToday >= 1) {
      return {
        canSend: false,
        reason: 'DAILY_LIMIT_REACHED',
        nextEligibleAt: new Date(nowMs + ONCE_PER_2_DAYS_MIN_GAP_MS).toISOString(),
      };
    }
    if (lastSentMs > 0 && nowMs - lastSentMs < ONCE_PER_2_DAYS_MIN_GAP_MS) {
      return {
        canSend: false,
        reason: 'GAP_NOT_ELAPSED',
        nextEligibleAt: new Date(lastSentMs + ONCE_PER_2_DAYS_MIN_GAP_MS).toISOString(),
      };
    }
    return { canSend: true };
  }

  return { canSend: false, reason: 'OFF' };
}

const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

export interface AutoNotifyRunSummary {
  skippedReason?: 'OFF' | 'IN_PROGRESS' | 'NO_USER';
  eligibleCount: number;
  attempted: number;
  sent: number;
  failed: number;
  waitingForWindow: number;
}

/**
 * Checks due-today and overdue non-frozen WE_DEMAND debts (supporting BOTH global
 * and per-customer Auto-Notify settings) and sends reminders strictly respecting
 * morning window, 9–10 hour gap for twice/day, and daily caps.
 */
export async function runAutoNotifyCheck(params: {
  currentUser: User | null | undefined;
  currencySymbol?: string;
  settingsOverride?: DebtAutoNotifySettings;
  onlyDebtId?: string;
}): Promise<AutoNotifyRunSummary> {
  const { currentUser, currencySymbol = 'TSh', settingsOverride, onlyDebtId } = params;
  if (!currentUser) {
    return {
      skippedReason: 'NO_USER',
      eligibleCount: 0,
      attempted: 0,
      sent: 0,
      failed: 0,
      waitingForWindow: 0,
    };
  }

  const config = settingsOverride || loadAutoNotifySettings();

  if (isDispatchInProgress) {
    return {
      skippedReason: 'IN_PROGRESS',
      eligibleCount: 0,
      attempted: 0,
      sent: 0,
      failed: 0,
      waitingForWindow: 0,
    };
  }

  isDispatchInProgress = true;
  try {
    const allDebts = DebtService.getAllDebts(currentUser);
    const scopedDebts = onlyDebtId ? allDebts.filter(d => d.id === onlyDebtId) : allDebts;

    const eligible = getEligibleAutoNotifyDebts(scopedDebts, config);
    if (eligible.length === 0) {
      if (config.frequency === 'OFF' && !onlyDebtId) {
        return {
          skippedReason: 'OFF',
          eligibleCount: 0,
          attempted: 0,
          sent: 0,
          failed: 0,
          waitingForWindow: 0,
        };
      }
      return {
        eligibleCount: 0,
        attempted: 0,
        sent: 0,
        failed: 0,
        waitingForWindow: 0,
      };
    }

    const historyMap = loadHistoryMap();
    const now = new Date();
    const todayKey = getLocalDateKey(now);

    const toSend = eligible.filter(debt => {
      const freq = getEffectiveAutoNotifyFrequency(debt, config);
      return evaluateDebtSendWindow(debt, freq, now, historyMap).canSend;
    });

    let sent = 0;
    let failed = 0;

    for (let i = 0; i < toSend.length; i++) {
      const debt = toSend[i];
      if (debt.isFrozen) continue;

      const sender: BeemSender =
        debt.preferredSender && (BEEM_SENDERS as readonly string[]).includes(debt.preferredSender)
          ? (debt.preferredSender as BeemSender)
          : config.defaultSender || BEEM_SENDERS[0];

      // Record attempt timestamp BEFORE calling network to prevent duplicate triggers
      const prevEntry = historyMap[debt.id] || { dailyCounts: {} };
      historyMap[debt.id] = {
        ...prevEntry,
        lastAttemptAt: new Date().toISOString(),
      };
      saveHistoryMap(historyMap);

      const res = await sendDebtReminder(debt, {
        currencySymbol,
        senderOverride: sender,
        sentById: currentUser.id,
      });

      const log: DebtReminderLog | undefined = res.log
        ? { ...res.log, sentBy: currentUser.id || 'AUTO' }
        : undefined;

      if (res.success) {
        sent++;
        const sentIso = log?.sentAt || new Date().toISOString();
        const existingCount = historyMap[debt.id]?.dailyCounts?.[todayKey] || 0;
        historyMap[debt.id] = {
          lastSentAt: sentIso,
          lastAttemptAt: sentIso,
          dailyCounts: {
            ...(historyMap[debt.id]?.dailyCounts || {}),
            [todayKey]: existingCount + 1,
          },
        };
        saveHistoryMap(historyMap);
      } else {
        failed++;
      }

      if (log) {
        const existingLogs = debt.reminders || [];
        DebtService.updateDebt(
          debt.id,
          {
            reminders: [...existingLogs, log],
            ...(res.success ? { lastReminderSentAt: log.sentAt } : {}),
          },
          currentUser
        );
      }

      if (i < toSend.length - 1) {
        await delay(300);
      }
    }

    if (toSend.length > 0 && !onlyDebtId) {
      saveAutoNotifySettings({
        ...config,
        lastRunAt: new Date().toISOString(),
      });
    }

    return {
      eligibleCount: eligible.length,
      attempted: toSend.length,
      sent,
      failed,
      waitingForWindow: Math.max(0, eligible.length - toSend.length),
    };
  } finally {
    isDispatchInProgress = false;
  }
}
