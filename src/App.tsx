import React, { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  LayoutDashboard,
  MessageSquare,
  Users,
  Calculator,
  Store,
  Layers,
  ScanLine,
  Settings,
  Sparkles,
  Wifi,
  WifiOff,
  Menu,
  X,
  Download,
  Smartphone,
  RefreshCw,
  AlertTriangle,
  Kanban,
  BarChart3,
} from 'lucide-react';
import { DashboardData } from './types';
import { apiFetch, isPureLocalRuntime } from './api';
import { isNativeAndroid, startNativeIncomingBridge } from './nativeWhatsApp';
import { ingestIncomingPhoneMessage, runDailyAutoBackup } from './demoStore';
import { invalidateStoreQueries, queryClient } from './queryClient';
import DashboardView from './components/DashboardView';
import ChatsView from './components/ChatsView';
import CustomersView from './components/CustomersView';
import OrdersPipelineView from './components/OrdersPipelineView';
import SheinPricerView from './components/SheinPricerView';
import CatalogView from './components/CatalogView';
import BatchesView from './components/BatchesView';
import SorterView from './components/SorterView';
import ReportsView from './components/ReportsView';
import SettingsView from './components/SettingsView';
import DownloadModal from './components/DownloadModal';
import WelcomeMigrationModal, { WELCOME_DONE_KEY } from './components/WelcomeMigrationModal';

const NAV_ITEMS = [
  { id: 'dashboard', label: 'الرئيسية', icon: LayoutDashboard },
  { id: 'chats', label: 'المحادثات والأرشيف', icon: MessageSquare },
  { id: 'customers', label: 'سلال الزبونات والفواتير', icon: Users },
  { id: 'pipeline', label: 'لوحة مراحل الطلبات', icon: Kanban },
  { id: 'shein', label: 'تسعير شي إن (الأحمر)', icon: Calculator },
  { id: 'catalog', label: 'كتالوج التجار المحليين', icon: Store },
  { id: 'batches', label: 'مجمّع الدفعات والأرباح', icon: Layers },
  { id: 'sorter', label: 'ماسح الفرز بالكاميرا', icon: ScanLine },
  { id: 'reports', label: 'التقارير والأرباح', icon: BarChart3 },
  { id: 'settings', label: 'ربط واتساب والإعدادات', icon: Settings },
];

export default function App() {
  const [tab, setTab] = useState('dashboard');
  const [mobileMenu, setMobileMenu] = useState(false);
  const [installPrompt, setInstallPrompt] = useState<any>(null);
  const [showDownloadModal, setShowDownloadModal] = useState(false);
  const [showWelcomeModal, setShowWelcomeModal] = useState(false);
  const [welcomeChecked, setWelcomeChecked] = useState(false);
  const [serverOfflineMsg, setServerOfflineMsg] = useState('');

  const isInstalledApp =
    typeof window !== 'undefined' &&
    (window.matchMedia('(display-mode: standalone)').matches ||
      Boolean((window as any).Capacitor?.isNativePlatform?.()) ||
      /Electron/i.test(navigator.userAgent));

  const dashboardQuery = useQuery<DashboardData>({
    queryKey: ['dashboard'],
    queryFn: () => apiFetch<DashboardData>('/api/dashboard'),
    refetchInterval: 8000,
  });

  const dashboard = dashboardQuery.data ?? null;

  useEffect(() => {
    if (dashboard && !welcomeChecked) {
      setWelcomeChecked(true);
      try {
        const alreadyDone = localStorage.getItem(WELCOME_DONE_KEY) === '1';
        if (!alreadyDone && dashboard.stats.customersCount === 0 && (dashboard.stats.totalPieces || 0) === 0) {
          setShowWelcomeModal(true);
        }
      } catch {
        // ignore
      }
    }
  }, [dashboard, welcomeChecked]);

  useEffect(() => {
    const handler = (e: Event) => {
      e.preventDefault();
      setInstallPrompt(e);
    };
    window.addEventListener('beforeinstallprompt', handler);
    return () => window.removeEventListener('beforeinstallprompt', handler);
  }, []);

  useEffect(() => {
    const onConn = (e: Event) => {
      const detail = (e as CustomEvent)?.detail;
      if (detail?.offline) {
        setServerOfflineMsg(detail.message || 'انقطع الاتصال بالخادم — تحقق من الشبكة أو اضغط لإعادة المحاولة');
      } else {
        setServerOfflineMsg('');
      }
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        queryClient.invalidateQueries({ queryKey: ['dashboard'] });
        queryClient.invalidateQueries({ queryKey: ['chats'] });
        queryClient.invalidateQueries({ queryKey: ['whatsapp-status'] });
      }
    };
    window.addEventListener('mss:server-connection', onConn);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener('mss:server-connection', onConn);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);

  useEffect(() => {
    if (isPureLocalRuntime()) {
      runDailyAutoBackup().catch(() => {});
    }
    const stopNative = isNativeAndroid()
      ? startNativeIncomingBridge(async (msg) => {
          const added = await ingestIncomingPhoneMessage(msg);
          if (added) {
            invalidateStoreQueries();
          }
        })
      : () => {};
    return () => {
      stopNative();
    };
  }, []);

  async function handlePwaInstall() {
    if (!installPrompt) return;
    installPrompt.prompt();
    await installPrompt.userChoice;
    setInstallPrompt(null);
  }

  function refreshGlobal() {
    invalidateStoreQueries();
    dashboardQuery.refetch();
  }

  function navigate(nextTab: string) {
    setTab(nextTab);
    setMobileMenu(false);
    dashboardQuery.refetch();
  }

  const pendingDrafts = dashboard?.stats.pendingDrafts || 0;
  const awaitingSort = dashboard?.stats.awaitingSort || 0;
  const isConnected = dashboard?.whatsapp.status === 'connected';

  return (
    <div className="min-h-screen flex bg-[#faf8f7] text-slate-900">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:flex-col w-68 bg-white border-l border-slate-200/80 shadow-xs shrink-0 no-print">
        <div className="p-5 border-b border-slate-100">
          <div className="flex items-center gap-2.5">
            <div className="w-10 h-10 rounded-2xl bg-gradient-to-br from-teal-700 to-rose-600 text-white flex items-center justify-center shadow-md shadow-rose-200">
              <Sparkles className="w-5 h-5" />
            </div>
            <div>
              <div className="font-extrabold text-base text-slate-900 leading-tight">متجري الذكي</div>
              <div className="text-[11px] font-semibold text-rose-600">الإصدار الرسمي 2.0</div>
            </div>
          </div>
        </div>

        <nav className="flex-1 p-3 space-y-1">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            const badge =
              item.id === 'chats' && pendingDrafts > 0
                ? pendingDrafts
                : item.id === 'sorter' && awaitingSort > 0
                ? awaitingSort
                : 0;

            return (
              <button
                key={item.id}
                onClick={() => navigate(item.id)}
                className={`w-full flex items-center justify-between px-3.5 py-2.5 rounded-xl text-sm font-bold transition cursor-pointer ${
                  active
                    ? 'bg-rose-600 text-white shadow-sm shadow-rose-200'
                    : 'text-slate-600 hover:bg-rose-50 hover:text-rose-700'
                }`}
              >
                <span className="flex items-center gap-2.5">
                  <Icon className="w-4 h-4 shrink-0" />
                  <span>{item.label}</span>
                </span>
                {badge > 0 && (
                  <span
                    className={`text-[11px] px-2 py-0.5 rounded-full font-extrabold ${
                      active ? 'bg-white text-rose-600' : 'bg-rose-100 text-rose-700'
                    }`}
                  >
                    {badge}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-slate-100 space-y-2">
          {!isInstalledApp && (
            <button
              onClick={() => setShowDownloadModal(true)}
              className="w-full flex items-center justify-center gap-2 px-3 py-2.5 rounded-xl text-xs font-extrabold bg-slate-900 hover:bg-slate-800 text-white shadow-xs transition cursor-pointer"
            >
              <Download className="w-4 h-4" />
              <span>تحميل التطبيق مباشرة</span>
            </button>
          )}

          {installPrompt && !isInstalledApp && (
            <button
              onClick={handlePwaInstall}
              className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-xl text-xs font-bold bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 transition cursor-pointer"
            >
              <Smartphone className="w-4 h-4" />
              <span>تثبيت على الشاشة الرئيسية</span>
            </button>
          )}

          <button
            onClick={() => navigate('settings')}
            className={`w-full flex items-center justify-between px-3 py-2.5 rounded-xl text-xs font-bold border transition cursor-pointer ${
              isConnected
                ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                : 'bg-slate-50 border-slate-200 text-slate-600 hover:bg-rose-50 hover:text-rose-700'
            }`}
          >
            <span className="flex items-center gap-2">
              {isConnected ? <Wifi className="w-4 h-4 text-emerald-600" /> : <WifiOff className="w-4 h-4 text-slate-400" />}
              <span>
                {isConnected
                  ? 'واتساب متصل ويعمل'
                  : dashboard?.whatsapp.status === 'reconnecting'
                  ? 'يعيد الاتصال بواتساب...'
                  : 'ربط واتساب'}
              </span>
            </span>
          </button>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Mobile Header */}
        <header className="lg:hidden bg-white border-b border-slate-200 px-4 py-3 flex items-center justify-between sticky top-0 z-30 no-print">
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-xl bg-gradient-to-br from-teal-700 to-rose-600 text-white flex items-center justify-center">
              <Sparkles className="w-4 h-4" />
            </div>
            <span className="font-extrabold text-sm">متجري الذكي</span>
          </div>
          <div className="flex items-center gap-2">
            {!isInstalledApp && (
              <button
                onClick={() => setShowDownloadModal(true)}
                className="flex items-center gap-1.5 bg-slate-900 hover:bg-slate-800 text-white px-3 py-1.5 rounded-xl text-xs font-bold cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span>تحميل</span>
              </button>
            )}
            <button
              onClick={() => setMobileMenu(!mobileMenu)}
              className="p-2 rounded-xl bg-slate-100 text-slate-700 cursor-pointer"
              aria-label="القائمة"
            >
              {mobileMenu ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
            </button>
          </div>
        </header>

        {/* Server Disconnection Banner */}
        {serverOfflineMsg && (
          <div className="bg-red-600 text-white px-4 py-2.5 text-xs font-bold flex flex-wrap items-center justify-between gap-2 no-print">
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{serverOfflineMsg}</span>
            </div>
            <button
              type="button"
              onClick={() => refreshGlobal()}
              className="inline-flex items-center gap-1 bg-white text-red-700 hover:bg-red-50 px-3 py-1 rounded-lg font-extrabold cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              إعادة المحاولة
            </button>
          </div>
        )}

        {/* Mobile Drawer */}
        {mobileMenu && (
          <div className="lg:hidden bg-white border-b border-slate-200 p-3 grid grid-cols-2 gap-2 no-print">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.id}
                  onClick={() => navigate(item.id)}
                  className={`flex items-center gap-2 px-3 py-2.5 rounded-xl text-xs font-bold cursor-pointer ${
                    tab === item.id ? 'bg-rose-600 text-white' : 'bg-slate-50 text-slate-700'
                  }`}
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  <span className="truncate">{item.label}</span>
                </button>
              );
            })}
          </div>
        )}

        <main className="flex-1 p-4 sm:p-6 lg:p-8 pb-24 lg:pb-8 max-w-7xl w-full mx-auto">
          {tab === 'dashboard' && (
            <DashboardView
              data={dashboard}
              updatedAt={dashboardQuery.dataUpdatedAt}
              isFetching={dashboardQuery.isFetching}
              onRefresh={refreshGlobal}
              onNavigate={navigate}
              onOpenDownload={!isInstalledApp ? () => setShowDownloadModal(true) : undefined}
            />
          )}
          {tab === 'chats' && <ChatsView onGlobalRefresh={refreshGlobal} />}
          {tab === 'customers' && <CustomersView onGlobalRefresh={refreshGlobal} />}
          {tab === 'pipeline' && <OrdersPipelineView onGlobalRefresh={refreshGlobal} />}
          {tab === 'shein' && <SheinPricerView onGlobalRefresh={refreshGlobal} />}
          {tab === 'catalog' && <CatalogView onGlobalRefresh={refreshGlobal} />}
          {tab === 'batches' && <BatchesView onGlobalRefresh={refreshGlobal} />}
          {tab === 'sorter' && <SorterView onGlobalRefresh={refreshGlobal} />}
          {tab === 'reports' && <ReportsView />}
          {tab === 'settings' && (
            <SettingsView
              onGlobalRefresh={refreshGlobal}
              onOpenMigrationWizard={() => setShowWelcomeModal(true)}
            />
          )}
        </main>
      </div>

      {/* Native-style Mobile Bottom Navigation Bar */}
      <nav className="lg:hidden fixed bottom-0 inset-x-0 bg-white/95 backdrop-blur border-t border-slate-200 z-40 px-1 py-1.5 grid grid-cols-6 gap-0.5 no-print">
        {[
          { id: 'dashboard', label: 'الرئيسية', icon: LayoutDashboard },
          { id: 'chats', label: 'المحادثات', icon: MessageSquare, badge: pendingDrafts },
          { id: 'customers', label: 'الزبونات', icon: Users },
          { id: 'shein', label: 'شي إن', icon: Calculator },
          { id: 'sorter', label: 'الفرز', icon: ScanLine, badge: awaitingSort },
          { id: 'settings', label: 'الإعدادات', icon: Settings },
        ].map((item) => {
          const Icon = item.icon;
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              onClick={() => navigate(item.id)}
              className={`relative flex flex-col items-center justify-center py-1.5 rounded-xl text-[10px] font-bold transition cursor-pointer ${
                active ? 'text-rose-600 bg-rose-50' : 'text-slate-500'
              }`}
            >
              <Icon className="w-4 h-4 mb-0.5" />
              <span>{item.label}</span>
              {item.badge && item.badge > 0 ? (
                <span className="absolute top-0.5 left-1.5 min-w-4 h-4 px-1 rounded-full bg-rose-600 text-white text-[9px] font-extrabold flex items-center justify-center">
                  {item.badge}
                </span>
              ) : null}
            </button>
          );
        })}
      </nav>

      <DownloadModal
        open={showDownloadModal}
        onClose={() => setShowDownloadModal(false)}
        canInstallPwa={Boolean(installPrompt)}
        onInstallPwa={handlePwaInstall}
      />

      <WelcomeMigrationModal
        open={showWelcomeModal}
        dashboard={dashboard}
        onClose={() => setShowWelcomeModal(false)}
        onCompleted={refreshGlobal}
      />
    </div>
  );
}
