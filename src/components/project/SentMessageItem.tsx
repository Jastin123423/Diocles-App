import React, { useState } from 'react';
import { SentMessageRecord } from '../../types';
import { formatDateTime } from '../../utils/formatters';
import {
  CheckCircle2,
  AlertTriangle,
  XCircle,
  RotateCcw,
  Edit2,
  Trash2,
  ChevronDown,
  ChevronUp,
  Loader2,
  BookmarkPlus,
  Users,
} from 'lucide-react';

interface SentMessageItemProps {
  record: SentMessageRecord;
  showProjectName?: boolean;
  isResendingFailed: boolean;
  onResendFailed: (record: SentMessageRecord) => void;
  onEditAndResend: (record: SentMessageRecord) => void;
  onSaveAsMessage: (record: SentMessageRecord) => void;
  onDelete: (record: SentMessageRecord) => void;
  formatPhoneDisplay: (phone: string) => string;
}

export const SentMessageItem: React.FC<SentMessageItemProps> = ({
  record,
  showProjectName = false,
  isResendingFailed,
  onResendFailed,
  onEditAndResend,
  onSaveAsMessage,
  onDelete,
  formatPhoneDisplay,
}) => {
  const failedRecipients = record.recipients.filter(r => !r.success);
  const deliveredRecipients = record.recipients.filter(r => r.success);

  const [showFailedList, setShowFailedList] = useState(failedRecipients.length > 0);
  const [showDeliveredList, setShowDeliveredList] = useState(false);

  const statusMeta =
    record.status === 'SENT'
      ? {
          label: 'Delivered',
          color: 'text-emerald-400',
          Icon: CheckCircle2,
        }
      : record.status === 'PARTIAL'
      ? {
          label: 'Partial Delivery',
          color: 'text-amber-400',
          Icon: AlertTriangle,
        }
      : {
          label: 'Failed',
          color: 'text-rose-400',
          Icon: XCircle,
        };

  const StatusIcon = statusMeta.Icon;

  return (
    <article className="py-5 space-y-3.5">
      {/* Flat Facebook-style post header */}
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 space-y-0.5">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm">
            <span className="font-semibold text-white">
              {showProjectName ? record.projectName : record.sender}
            </span>
            {showProjectName && (
              <>
                <span className="text-slate-600">·</span>
                <span className="text-xs font-medium text-slate-300">
                  via {record.sender}
                </span>
              </>
            )}
            <span className="text-slate-600">·</span>
            <span
              className={`inline-flex items-center gap-1 text-xs font-semibold whitespace-nowrap ${statusMeta.color}`}
            >
              <StatusIcon className="w-3.5 h-3.5 shrink-0" />
              {statusMeta.label}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-400 tabular-nums">
            <span>{formatDateTime(record.sentAt)}</span>
            {record.sentByName && (
              <>
                <span className="text-slate-600">·</span>
                <span>by {record.sentByName}</span>
              </>
            )}
            {record.retryCount && record.retryCount > 0 ? (
              <>
                <span className="text-slate-600">·</span>
                <span>Retried {record.retryCount}x</span>
              </>
            ) : null}
          </div>
        </div>

        {/* Tabular delivery counts */}
        <div className="flex items-center gap-2.5 text-xs tabular-nums shrink-0 pt-0.5">
          <span className="text-emerald-400 font-semibold whitespace-nowrap">
            {record.stats.sent} sent
          </span>
          <span className="text-slate-700">/</span>
          <span className="text-slate-300 whitespace-nowrap">
            {record.stats.total} total
          </span>
          {record.stats.failed > 0 && (
            <>
              <span className="text-slate-700">·</span>
              <span className="text-rose-400 font-semibold whitespace-nowrap">
                {record.stats.failed} failed
              </span>
            </>
          )}
        </div>
      </div>

      {/* Flat Message Body — strictly preserves exact user spacing, blank lines, and arrangement */}
      <div className="text-[15px] text-slate-100 whitespace-pre-wrap break-words leading-relaxed font-normal">
        {record.body}
      </div>

      {/* Flat Failed Recipients Section (no outer card container, crisp top/bottom hairline) */}
      {failedRecipients.length > 0 && (
        <div className="border-t border-b border-rose-500/25 bg-rose-950/10 py-3 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => setShowFailedList(v => !v)}
              className="flex items-center gap-2 text-xs font-semibold text-rose-300 hover:text-rose-200 transition"
            >
              <AlertTriangle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
              <span className="tabular-nums">
                Failed Recipients ({failedRecipients.length})
              </span>
              {showFailedList ? (
                <ChevronUp className="w-3.5 h-3.5 text-rose-400/80" />
              ) : (
                <ChevronDown className="w-3.5 h-3.5 text-rose-400/80" />
              )}
            </button>

            <button
              type="button"
              onClick={() => onResendFailed(record)}
              disabled={isResendingFailed}
              className="px-3 py-1.5 rounded-md bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition disabled:opacity-50"
            >
              {isResendingFailed ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <RotateCcw className="w-3.5 h-3.5" />
              )}
              {isResendingFailed
                ? 'Resending...'
                : `Resend to Failed (${failedRecipients.length})`}
            </button>
          </div>

          {showFailedList && (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-rose-500/20 text-slate-400">
                    <th className="py-1.5 pr-4 font-medium">Name</th>
                    <th className="py-1.5 pr-4 font-medium">Phone Number</th>
                    <th className="py-1.5 font-medium">Failure Reason</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-rose-500/15">
                  {failedRecipients.map((r, idx) => (
                    <tr key={`${r.contactId || r.phone}_${idx}`}>
                      <td className="py-2 pr-4 font-medium text-slate-200 whitespace-nowrap">
                        {r.name || 'Unnamed'}
                      </td>
                      <td className="py-2 pr-4 font-mono tabular-nums text-slate-300 whitespace-nowrap">
                        {formatPhoneDisplay(r.phone)}
                      </td>
                      <td className="py-2 text-rose-300">
                        {r.error || 'Delivery failed'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Flat Delivered Recipients Toggle */}
      {deliveredRecipients.length > 0 && (
        <div>
          <button
            type="button"
            onClick={() => setShowDeliveredList(v => !v)}
            className="inline-flex items-center gap-1.5 text-xs text-slate-400 hover:text-slate-200 transition tabular-nums"
          >
            <Users className="w-3.5 h-3.5" />
            <span>
              {showDeliveredList ? 'Hide' : 'View'} delivered recipients ({deliveredRecipients.length})
            </span>
            {showDeliveredList ? (
              <ChevronUp className="w-3.5 h-3.5" />
            ) : (
              <ChevronDown className="w-3.5 h-3.5" />
            )}
          </button>

          {showDeliveredList && (
            <div className="mt-2 border-t border-slate-800/80 pt-2 overflow-x-auto max-h-56 overflow-y-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-800 text-slate-400">
                    <th className="py-1.5 pr-4 font-medium">Name</th>
                    <th className="py-1.5 pr-4 font-medium">Phone Number</th>
                    <th className="py-1.5 font-medium text-right">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60">
                  {deliveredRecipients.map((r, idx) => (
                    <tr key={`${r.contactId || r.phone}_${idx}`}>
                      <td className="py-1.5 pr-4 text-slate-200 whitespace-nowrap">
                        {r.name || 'Unnamed'}
                      </td>
                      <td className="py-1.5 pr-4 font-mono tabular-nums text-slate-400 whitespace-nowrap">
                        {formatPhoneDisplay(r.phone)}
                      </td>
                      <td className="py-1.5 text-right text-emerald-400 font-medium whitespace-nowrap">
                        Delivered
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Flat Facebook-style Action Row */}
      <div className="pt-1 flex flex-wrap items-center gap-x-5 gap-y-2 text-xs">
        <button
          type="button"
          onClick={() => onEditAndResend(record)}
          className="text-slate-300 hover:text-white font-medium inline-flex items-center gap-1.5 whitespace-nowrap transition"
        >
          <Edit2 className="w-3.5 h-3.5" />
          Edit &amp; Resend
        </button>
        <button
          type="button"
          onClick={() => onSaveAsMessage(record)}
          className="text-slate-400 hover:text-slate-100 font-medium inline-flex items-center gap-1.5 whitespace-nowrap transition"
        >
          <BookmarkPlus className="w-3.5 h-3.5" />
          Save Message
        </button>
        <button
          type="button"
          onClick={() => onDelete(record)}
          className="text-slate-400 hover:text-rose-400 font-medium inline-flex items-center gap-1.5 whitespace-nowrap transition"
        >
          <Trash2 className="w-3.5 h-3.5" />
          Delete
        </button>
      </div>
    </article>
  );
};
