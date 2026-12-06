import {
  BEEM_SENDERS,
  BeemSender,
  DebtAutoNotifyFrequency,
  DebtAutoNotifySettings,
  DebtRecord,
  DebtReminderLog,
  User,
} from '../types';
import { DebtService } from './debtService';
import { normalizePhone, sendDebtReminder } from './beemService';

const SETTINGS_KEY = 'diocres_debt_auto_notify_settings_v1';
const SENT_LOG_KEY = 'diocres_debt_auto_notify_sent_map_v1';

export const AUTO_NOTIFY_INTERVAL_MS: Record<Exclude<DebtAutoNotifyFrequency, 'OFF'>, number> = {
  ONCE_PER_2_DAYS: 48 * 60 * 60 * 1000,
  ONCE_PER_DAY: 24 * 60 * 60 * 1000,
  TWICE_PER_DAY: 12 * 60 * 60 * 1000,
};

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
    description: 'Automatically sends SMS every 48 hours to due-today and overdue customers.',
  },
  {
    value: 'ONCE_PER_DAY',
    label: 'Once per day',
    shortLabel: '1x / day',
    description: 'Automatically sends SMS once every 24 hours to due-today and overdue customers.',
  },
  {
    value: 'TWICE_PER_DAY',
    label: 'Twice per day',
    shortLabel: '2x / day',
    description: 'Automatically sends SMS every 12 hours to due-today and overdue customers.',
  },
];

let isDispatchInProgress = false;

export function loadAutoNotifySettings(): DebtAutoNotifySettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<DebtAutoNotifySettings>;
      const validFreq: DebtAutoNotifyFrequency[] = [
        'OFF',
        'ONCE_PER_2_DAYS',
        'ONCE_PER_DAY',
        'TWICE_PER_DAY',
      ];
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
  return {
    frequency: 'OFF',
    defaultSender: BEEM_SENDERS[0],
  };
}

export function saveAutoNotifySettings(settings: DebtAutoNotifySettings): DebtAutoNotifySettings {
  const next: DebtAutoNotifySettings = {
    ...settings,
    updatedAt: new Date().toISOString(),
  };
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
  } catch {
    /* ignore */
  }
  return next;
}

function loadLastSentMap(): Record<string, string> {
  try {
    const raw = localStorage.getItem(SENT_LOG_KEY);
    return raw ? (JSON.parse(raw) as Record<string, string>) : {};
  } catch {
    return {};
  }
}

function saveLastSentMap(map: Record<string, string>): void {
  try {
    localStorage.setItem(SENT_LOG_KEY, JSON.stringify(map));
  } catch {
    /* ignore */
  }
}

/**
 * Returns customers (WE_DEMAND) who are NOT frozen, have a valid phone,
 * remaining balance > 0, and whose due date is today or already passed.
 */
export function getEligibleAutoNotifyDebts(debts: DebtRecord[]): DebtRecord[] {
  return debts.filter(debt => {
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
  });
}

export function isDebtReadyForAutoSend(
  debt: DebtRecord,
  frequency: DebtAutoNotifyFrequency,
  nowMs: number = Date.now(),
  sentMap: Record<string, string> = loadLastSentMap()
): boolean {
  if (frequency === 'OFF') return false;
  if (debt.isFrozen) return false;

  const intervalMs = AUTO_NOTIFY_INTERVAL_MS[frequency];
  const lastAutoIso = sentMap[debt.id];
  const lastReminderIso = debt.lastReminderSentAt;

  let latestSentMs = 0;
  if (lastAutoIso) {
    const t = Date.parse(lastAutoIso);
    if (Number.isFinite(t)) latestSentMs = Math.max(latestSentMs, t);
  }
  if (lastReminderIso) {
    const t = Date.parse(lastReminderIso);
    if (Number.isFinite(t)) latestSentMs = Math.max(latestSentMs, t);
  }

  if (latestSentMs === 0) return true;
  return nowMs - latestSentMs >= intervalMs;
}

const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

export interface AutoNotifyRunSummary {
  skippedReason?: 'OFF' | 'IN_PROGRESS' | 'NO_USER';
  eligibleCount: number;
  attempted: number;
  sent: number;
  failed: number;
  alreadyNotified: number;
}

/**
 * Checks due-today and overdue non-frozen WE_DEMAND debts and automatically sends
 * SMS reminders to any customer whose frequency window has elapsed.
 */
export async function runAutoNotifyCheck(params: {
  currentUser: User | null | undefined;
  currencySymbol?: string;
  settingsOverride?: DebtAutoNotifySettings;
  ignoreCooldown?: boolean;
}): Promise<AutoNotifyRunSummary> {
  const { currentUser, currencySymbol = 'TSh', settingsOverride, ignoreCooldown = false } = params;
  if (!currentUser) {
    return { skippedReason: 'NO_USER', eligibleCount: 0, attempted: 0, sent: 0, failed: 0, alreadyNotified: 0 };
  }

  const config = settingsOverride || loadAutoNotifySettings();
  if (config.frequency === 'OFF') {
    return { skippedReason: 'OFF', eligibleCount: 0, attempted: 0, sent: 0, failed: 0, alreadyNotified: 0 };
  }

  if (isDispatchInProgress) {
    return { skippedReason: 'IN_PROGRESS', eligibleCount: 0, attempted: 0, sent: 0, failed: 0, alreadyNotified: 0 };
  }

  isDispatchInProgress = true;
  try {
    const allDebts = DebtService.getAllDebts(currentUser);
    const eligible = getEligibleAutoNotifyDebts(allDebts);
    const sentMap = loadLastSentMap();
    const nowMs = Date.now();

    const toSend = ignoreCooldown
      ? eligible
      : eligible.filter(d => isDebtReadyForAutoSend(d, config.frequency, nowMs, sentMap));

    let sent = 0;
    let failed = 0;

    for (let i = 0; i < toSend.length; i++) {
      const debt = toSend[i];
      // Double-check freeze state immediately prior to send
      if (debt.isFrozen) continue;

      const sender: BeemSender =
        debt.preferredSender && (BEEM_SENDERS as readonly string[]).includes(debt.preferredSender)
          ? (debt.preferredSender as BeemSender)
          : config.defaultSender || BEEM_SENDERS[0];

      const res = await sendDebtReminder(debt, {
        currencySymbol,
        senderOverride: sender,
        sentById: currentUser.id,
      });

      const log: DebtReminderLog | undefined = res.log
        ? { ...res.log, sentBy: currentUser.id || 'AUTO' }
        : undefined;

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

      if (res.success) {
        sent++;
        sentMap[debt.id] = new Date().toISOString();
        saveLastSentMap(sentMap);
      } else {
        failed++;
      }

      if (i < toSend.length - 1) {
        await delay(250);
      }
    }

    const updatedSettings: DebtAutoNotifySettings = {
      ...config,
      lastRunAt: new Date().toISOString(),
    };
    saveAutoNotifySettings(updatedSettings);

    return {
      eligibleCount: eligible.length,
      attempted: toSend.length,
      sent,
      failed,
      alreadyNotified: Math.max(0, eligible.length - toSend.length),
    };
  } finally {
    isDispatchInProgress = false;
  }
}
