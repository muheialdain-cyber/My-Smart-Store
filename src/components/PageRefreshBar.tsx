import React from 'react';
import { RefreshCw, Clock } from 'lucide-react';
import { formatLastUpdatedClock } from '../utils/dateTime';

interface Props {
  updatedAt?: number;
  isFetching?: boolean;
  onRefresh: () => void;
  label?: string;
}

export default function PageRefreshBar({ updatedAt, isFetching, onRefresh, label = 'تحديث' }: Props) {
  return (
    <div className="inline-flex items-center gap-2 bg-white border border-slate-200 rounded-xl px-2.5 py-1.5 text-[11px] text-slate-600 shadow-2xs">
      <span className="inline-flex items-center gap-1 font-semibold">
        <Clock className="w-3.5 h-3.5 text-slate-400" />
        <span>آخر تحديث: {formatLastUpdatedClock(updatedAt)}</span>
      </span>
      <button
        type="button"
        disabled={Boolean(isFetching)}
        onClick={onRefresh}
        className="inline-flex items-center gap-1 bg-slate-100 hover:bg-rose-50 hover:text-rose-700 text-slate-800 px-2 py-1 rounded-lg font-bold transition cursor-pointer disabled:opacity-50"
      >
        <RefreshCw className={`w-3.5 h-3.5 ${isFetching ? 'animate-spin text-rose-600' : ''}`} />
        <span>{label}</span>
      </button>
    </div>
  );
}
