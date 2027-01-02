import React from 'react';
import ReactDOM from 'react-dom/client';
import { QueryClientProvider } from '@tanstack/react-query';
import { ErrorBoundary } from 'react-error-boundary';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import App from './App';
import { queryClient } from './queryClient';
import { ToastProvider } from './components/ToastProvider';
import './index.css';

if ('serviceWorker' in navigator && window.location.protocol === 'https:') {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  });
}

function ArabicErrorFallback({ error, resetErrorBoundary }: { error: unknown; resetErrorBoundary: () => void }) {
  const errMsg = error instanceof Error ? error.message : String(error || '');
  return (
    <div dir="rtl" className="min-h-screen bg-[#faf8f7] flex items-center justify-center p-6">
      <div className="bg-white rounded-3xl border border-red-200 shadow-xl max-w-md w-full p-6 text-center space-y-4">
        <div className="w-14 h-14 rounded-2xl bg-red-100 text-red-600 flex items-center justify-center mx-auto">
          <AlertTriangle className="w-7 h-7" />
        </div>
        <h1 className="text-lg font-extrabold text-slate-900">حدث خطأ غير متوقع في عرض الصفحة</h1>
        <p className="text-xs text-slate-600 leading-relaxed">
          بياناتك ومحفظة الطلبات محفوظة بأمان ولم تتأثر. اضغطي على «إعادة المحاولة» للمتابعة فوراً.
        </p>
        {errMsg && (
          <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200 text-[11px] text-slate-500 font-mono break-all">
            {errMsg}
          </div>
        )}
        <div className="flex flex-wrap justify-center gap-2 pt-1">
          <button
            type="button"
            onClick={resetErrorBoundary}
            className="inline-flex items-center gap-2 bg-rose-600 hover:bg-rose-700 text-white px-5 py-2.5 rounded-xl text-xs font-extrabold cursor-pointer"
          >
            <RefreshCw className="w-4 h-4" />
            إعادة المحاولة
          </button>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="bg-slate-100 hover:bg-slate-200 text-slate-800 px-4 py-2.5 rounded-xl text-xs font-bold cursor-pointer"
          >
            تحديث التطبيق
          </button>
        </div>
      </div>
    </div>
  );
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ErrorBoundary FallbackComponent={ArabicErrorFallback}>
      <QueryClientProvider client={queryClient}>
        <ToastProvider>
          <App />
        </ToastProvider>
      </QueryClientProvider>
    </ErrorBoundary>
  </React.StrictMode>
);
