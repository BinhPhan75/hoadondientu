import {PmktPurchaseTransfer} from './components/PmktPurchaseTransfer';
/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useMemo, useEffect } from 'react';
import { Header } from './components/Header';
import { Sidebar, CrawlerCredentials } from './components/Sidebar';
import { SearchFilterBar } from './components/SearchFilterBar';
import { TaxSummaryDashboard } from './components/TaxSummaryDashboard';
import { InvoiceTable } from './components/InvoiceTable';
import { ConsoleDock } from './components/ConsoleDock';
import { AccountConfigModal } from './components/AccountConfigModal';
import { BatchDownloadModal } from './components/BatchDownloadModal';
import { InvoiceDetailModal } from './components/InvoiceDetailModal';
import { MultiMonthSyncModal } from './components/MultiMonthSyncModal';
import { FloatingSyncBadge } from './components/FloatingSyncBadge';
import { GDTAccountConfig, GDTInvoice, FilterParams, SeleniumLogEntry, MultiMonthSyncState, MonthSyncChunk } from './types';
import { generateGDTInvoiceXml } from './utils/xmlGenerator';
import { exportInvoicesToExcel, exportComprehensiveMultiMonthReport } from './utils/excelExporter';
import { ImportXmlModal } from './components/ImportXmlModal';
import { PosCaptchaModal } from './components/PosCaptchaModal';
import { isMultiMonthRange, generateMonthChunks, generateDayChunks } from './utils/dateChunker';
import { ensureInvoiceItems, hasGenuineItems } from './utils/xmlParser';
import { getInvoiceOriginalCacheKey } from './utils/invoiceOriginalCache';
import { resolveInvoiceProvider } from './utils/providerRouting';
import { loadOriginalInvoice } from './services/originalInvoiceLoader';
import { executeGdtLogin, executeGdtInvoiceQuery, executeGdtInvoiceDetail, executeGdtPosCaptcha, executeGdtPosCaptchaSolve } from './utils/gdtQueryClient';
import type { PosCaptchaResult, PosCaptchaSolveResult, QueryInvoicesResult, QueryInvoicesOptions } from './utils/gdtQueryClient';
import { RefreshCw, ArrowDownLeft, ArrowUpRight, FileText, ShieldAlert } from 'lucide-react';
import { useNotification } from './context/NotificationContext';
import { LoginScreen } from './components/LoginScreen';
import { UserManagementModal } from './components/UserManagementModal';
import { VatTaxDeclarationView } from './components/VatTaxDeclarationView';
import { InvoiceRiskView } from './components/InvoiceRiskView';
import { resolveTaxpayerInfo } from './services/taxpayerLookupService';
import {
  analyzeInvoicesRisk,
  loadRiskConfig,
  loadTaxpayerStatusCache,
  loadWatchlist,
  RiskConfig,
  saveRiskConfig,
  saveTaxpayerStatusCache,
  saveWatchlist,
  TaxpayerStatusInfo,
  WatchlistEnterprise
} from './services/invoiceRiskEngine';
import { 
  validateAccountSession,
  sendAccountHeartbeat, 
  logoutSupabase, 
  SupabaseUser 
} from './services/supabaseClient';
import { safeStorage, cleanTransientCache } from './utils/safeStorage';

// Query each invoice direction independently: do not lose successful data if
// the other direction times out or is rejected by GDT.
async function executeReportInvoiceQuery(
  options: QueryInvoicesOptions,
  onPartial?: (type: 'purchase' | 'sold', invoices: GDTInvoice[]) => void
): Promise<QueryInvoicesResult> {
  if (options.invoiceType !== 'both' || options.posOnly || options.includePos) {
    return executeGdtInvoiceQuery(options);
  }

  // Mirror the separate GDT tabs: complete purchase before starting sold.
  const purchase = await executeGdtInvoiceQuery({ ...options, invoiceType: 'purchase' });
  if (purchase.success) onPartial?.('purchase', purchase.invoices);

  await new Promise(resolve => setTimeout(resolve, 900));

  let sold = await executeGdtInvoiceQuery({ ...options, invoiceType: 'sold' });
  if (sold.success) onPartial?.('sold', sold.invoices);

  if (sold.success && sold.invoices.length === 0 && purchase.success) {
    await new Promise(resolve => setTimeout(resolve, 1400));
    const retry = await executeGdtInvoiceQuery({ ...options, invoiceType: 'sold' });
    if (retry.success && retry.invoices.length > 0) {
      sold = retry;
      onPartial?.('sold', sold.invoices);
    }
  }

  const byIdentity = new Map<string, GDTInvoice>();
  if (sold.success) for (const inv of sold.invoices) byIdentity.set(`sold|${inv.id}`, inv);
  if (purchase.success) for (const inv of purchase.invoices) byIdentity.set(`purchase|${inv.id}`, inv);

  if (!sold.success || !purchase.success) {
    const failures = [
      !sold.success ? `Bán ra: ${sold.message || sold.error || 'Không lấy được dữ liệu'}` : '',
      !purchase.success ? `Mua vào: ${purchase.message || purchase.error || 'Không lấy được dữ liệu'}` : ''
    ].filter(Boolean);
    return {
      success: false,
      status: !sold.success ? sold.status : purchase.status,
      invoices: Array.from(byIdentity.values()),
      message: `Chỉ hoàn tất một phần tra cứu. ${failures.join('; ')}`
    };
  }

  return {
    success: true,
    invoices: Array.from(byIdentity.values()),
    source: 'proxy'
  };
}

export default function App() {
  const { toast, showAlert } = useNotification();

  // Supabase User Authentication Gate
  const [currentUser, setCurrentUser] = useState<SupabaseUser | null>(null);
  const [checkingAccount, setCheckingAccount] = useState(true);
  useEffect(() => {
    let alive = true;
    let running = false;
    const check = async () => {
      if (running) return;
      running = true;
      try {
        const user = await validateAccountSession();
        if (alive) setCurrentUser(user);
      } catch {
        if (alive) setCurrentUser(null);
      } finally {
        running = false;
        if (alive) setCheckingAccount(false);
      }
    };
    void check();
    const timer = window.setInterval(check, 30000);
    window.addEventListener('focus', check);
    return () => { alive = false; window.clearInterval(timer); window.removeEventListener('focus', check); };
  }, []);
  const [isUserManagementOpen, setIsUserManagementOpen] = useState(false);
  const accountUserId = currentUser?.id;
  useEffect(() => {
    if (!accountUserId) return;
    let running = false;
    const beat = async () => {
      if (running) return;
      running = true;
      try { await sendAccountHeartbeat(); } finally { running = false; }
    };
    void beat();
    const timer = window.setInterval(beat, 60000);
    window.addEventListener('focus', beat);
    return () => { window.clearInterval(timer); window.removeEventListener('focus', beat); };
  }, [accountUserId]);

  // Account Configuration State (Lưu lại thông tin MST và Mật khẩu ở local máy người dùng)
  const [account, setAccount] = useState<GDTAccountConfig>(() => {
    let parsed: any = null;
    try {
      const saved = localStorage.getItem('gdt_account_config');
      if (saved) parsed = JSON.parse(saved);
    } catch {}

    // Nạp lại thông tin MST và mật khẩu đã lưu ở local máy người dùng, không bắt nhập lại khi reload
    const savedMst = parsed?.taxCode || localStorage.getItem('gdt_saved_tax_code') || '';
    const savedPwd = parsed?.password || localStorage.getItem('gdt_saved_password') || '';
    const hasActiveSession = Boolean(sessionStorage.getItem('gdt_session_tokens'));

    return {
      taxCode: savedMst,
      password: savedPwd,
      customApiKey: parsed?.customApiKey || '',
      taxpayerName: parsed?.taxpayerName && !parsed.taxpayerName.startsWith('DOANH NGHIỆP NỘP THUẾ') ? parsed.taxpayerName : '',
      address: parsed?.address || '',
      rememberMe: parsed?.rememberMe ?? true,
      autoSaveSession: parsed?.autoSaveSession ?? true,
      useHeadlessBrowser: parsed?.useHeadlessBrowser ?? true,
      includeElectronicInvoices: parsed?.includeElectronicInvoices ?? true,
      includePosInvoices: parsed?.includePosInvoices ?? true,
      isRealGDT: hasActiveSession ? Boolean(parsed?.isRealGDT) : false
    };
  });

  // Master Invoices State (Real Data from Live GDT or Imported XML)
  // Xóa dữ liệu kết quả cũ khi mở lại app/reload web, hiển thị trang trống, chỉ xuất hiện khi tra cứu
  const [invoices, setInvoices] = useState<GDTInvoice[]>(() => {
    try {
      localStorage.removeItem('gdt_saved_invoices');
    } catch {}
    return [];
  });
  // Scope results to the tax account and period. Keep the other report type only
  // when loading the same scope; never mix invoices from different periods.
  const queryScopeRef = React.useRef('');
  const queriedReportScopesRef = React.useRef<Set<string>>(new Set());
  const [hasSearched, setHasSearched] = useState<boolean>(false);
  const [selectedInvoices, setSelectedInvoices] = useState<GDTInvoice[]>([]);
  const [dataSourceType, setDataSourceType] = useState<'live_gdt' | 'imported_xml'>('live_gdt');

  // Filter Parameters State - Mặc định năm hiện tại
  const [filters, setFilters] = useState<FilterParams>(() => {
    const currentYear = new Date().getFullYear();
    return {
      invoiceType: 'purchase',
      fromDate: `${currentYear}-01-01`,
      toDate: `${currentYear}-12-31`,
      status: 'all',
      cqtCodeStatus: 'all',
      sellerTaxCode: '',
      buyerTaxCode: '',
      searchKeyword: '',
      taxRateFilter: 'all',
      riskFilter: 'all'
    };
  });

  // Active Report Tab: 'purchase' (01-2) | 'sold' (01-1) | 'declaration' (01/GTGT) | 'risk' (Cảnh báo rủi ro)
  const [activeReportTab, setActiveReportTab] = useState<'purchase' | 'sold' | 'declaration' | 'risk'>('purchase');

  // Early Warning & Invoice Risk Engine State
  const [watchlist, setWatchlist] = useState<WatchlistEnterprise[]>(() => loadWatchlist());
  const [taxpayerStatuses, setTaxpayerStatuses] = useState<Record<string, TaxpayerStatusInfo>>(() =>
    loadTaxpayerStatusCache()
  );
  const [riskConfig, setRiskConfig] = useState<RiskConfig>(() => loadRiskConfig());

  useEffect(() => {
    saveWatchlist(watchlist);
  }, [watchlist]);

  useEffect(() => {
    saveTaxpayerStatusCache(taxpayerStatuses);
  }, [taxpayerStatuses]);

  useEffect(() => {
    saveRiskConfig(riskConfig);
  }, [riskConfig]);

  const riskSummary = useMemo(
    () => analyzeInvoicesRisk(invoices, watchlist, taxpayerStatuses, riskConfig),
    [invoices, watchlist, taxpayerStatuses, riskConfig]
  );

  useEffect(() => {
    if (activeReportTab !== 'declaration' && activeReportTab !== 'risk') {
      if (filters.invoiceType === 'sold') {
        setActiveReportTab('sold');
      } else if (filters.invoiceType === 'purchase') {
        setActiveReportTab('purchase');
      }
    }
  }, [filters.invoiceType]);

  // Tự động đối soát và điền Tên doanh nghiệp & Địa chỉ trụ sở theo MST từ HĐ hoặc CSDL doanh nghiệp
  const taxpayerAutoSyncedRef = React.useRef<string>('');
  useEffect(() => {
    const rawMst = account.taxCode?.trim().replace(/\s+/g, '');
    if (!rawMst) return;

    const isNameMissing = !account.taxpayerName?.trim() || account.taxpayerName.trim().startsWith('DOANH NGHIỆP NỘP THUẾ');
    const isAddressMissing = !account.address?.trim() || account.address === 'Đăng ký tại Tổng cục Thuế' || account.address === 'Đăng ký tại Tổng cục Thuế Việt Nam';

    if (isNameMissing || isAddressMissing) {
      const syncKey = `${rawMst}_${invoices.length}`;
      if (taxpayerAutoSyncedRef.current !== syncKey) {
        taxpayerAutoSyncedRef.current = syncKey;
        resolveTaxpayerInfo(rawMst, invoices).then(res => {
          if (res.name || res.address) {
            setAccount(prev => {
              if (prev.taxCode?.trim().replace(/\s+/g, '') !== rawMst) return prev;
              const updated: GDTAccountConfig = {
                ...prev,
                taxpayerName: res.name || prev.taxpayerName,
                address: res.address || prev.address
              };
              try {
                const savedConfig = safeStorage.getItem('gdt_account_config');
                const parsed = savedConfig ? JSON.parse(savedConfig) : {};
                safeStorage.setItem('gdt_account_config', JSON.stringify({
                  ...parsed,
                  taxpayerName: updated.taxpayerName,
                  address: updated.address
                }));
              } catch {}
              return updated;
            });
          }
        }).catch(() => {});
      }
    }
  }, [account.taxCode, account.taxpayerName, account.address, invoices]);

  // Modals Visibility State
  const [isConfigModalOpen, setIsConfigModalOpen] = useState(false);
  const [isBatchDownloadModalOpen, setIsBatchDownloadModalOpen] = useState(false);
  const [isImportXmlModalOpen, setIsImportXmlModalOpen] = useState(false);
  const [isMultiMonthModalOpen, setIsMultiMonthModalOpen] = useState(false);
  const [pendingPosCaptcha, setPendingPosCaptcha] = useState<{
    captcha: PosCaptchaResult;
    rangeLabel: string;
    resolve: (code: string | null) => void;
  } | null>(null);
  const [showFloatingBadge, setShowFloatingBadge] = useState(false);
  const [selectedInvoiceForDetail, setSelectedInvoiceForDetail] = useState<GDTInvoice | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isMobileSidebarOpen, setIsMobileSidebarOpen] = useState(false);
  // Keep the GDT credential form visible when the module first opens.
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState<boolean>(false);



  const collapseLeftMenu = () => {
    setIsSidebarCollapsed(true);
    setIsMobileSidebarOpen(false);
  };

  const handleToggleSidebar = () => {
    if (window.innerWidth < 1024) {
      setIsMobileSidebarOpen(prev => !prev);
    } else {
      setIsSidebarCollapsed(prev => !prev);
    }
  };

  // Live Console Collapse State
  const [isConsoleCollapsed, setIsConsoleCollapsed] = useState(false);
  const consoleCollapseTimeoutRef = React.useRef<NodeJS.Timeout | null>(null);

  const autoCollapseConsole = (delay = 1200) => {
    if (consoleCollapseTimeoutRef.current) {
      clearTimeout(consoleCollapseTimeoutRef.current);
    }
    consoleCollapseTimeoutRef.current = setTimeout(() => {
      setIsConsoleCollapsed(true);
    }, delay);
  };

  const handleToggleConsole = () => {
    if (consoleCollapseTimeoutRef.current) {
      clearTimeout(consoleCollapseTimeoutRef.current);
    }
    setIsConsoleCollapsed(prev => !prev);
  };

  // Multi-Month Orchestration State
  const [syncState, setSyncState] = useState<MultiMonthSyncState>({
    isActive: false,
    isPaused: false,
    isCompleted: false,
    hasErrors: false,
    totalMonths: 0,
    completedMonths: 0,
    currentMonthIndex: 0,
    currentMonthLabel: '',
    progressPercent: 0,
    chunks: [],
    totalInvoicesFound: 0,
    totalPurchaseFound: 0,
    totalSoldFound: 0,
    totalBeforeTax: 0,
    totalTax: 0,
    totalPayment: 0,
    isPosPhase: false,
    posTotalChunks: 0,
    posCompletedChunks: 0,
    posInvoiceCount: 0,
    posCurrentRange: '',
    posLastStatus: ''
  });

  const isSyncPausedRef = React.useRef(false);
  const isSyncCancelledRef = React.useRef(false);

  // Stateless GDT Session tokens (for Vercel compatibility)
  const [gdtSession, setGdtSession] = useState<{ token: string; cookieHeader: string } | null>(() => {
    try {
      const saved = sessionStorage.getItem('gdt_session_tokens');
      return saved ? JSON.parse(saved) : null;
    } catch {
      return null;
    }
  });

  // Live Console Logs
  const [consoleLogs, setConsoleLogs] = useState<SeleniumLogEntry[]>([
    {
      id: 'init-1',
      timestamp: new Date().toLocaleTimeString('vi-VN'),
      level: 'info',
      message: 'Khởi tạo hệ thống GDT Invoice Trawler v2.5...'
    },
    {
      id: 'init-2',
      timestamp: new Date().toLocaleTimeString('vi-VN'),
      level: 'step',
      message: account.taxCode ? `Đã nạp hồ sơ MST: ${account.taxCode} - Tự động nhận diện chứng thư số CQT.` : 'Hệ thống sẵn sàng tra cứu hóa đơn điện tử Cổng Tổng Cục Thuế.'
    }
  ]);

  // Lưu thông tin MST và mật khẩu đăng nhập Cổng Thuế ở local máy người dùng một cách an toàn
  useEffect(() => {
    try {
      if (account.rememberMe) {
        safeStorage.setItem('gdt_account_config', JSON.stringify(account));
        if (account.taxCode) safeStorage.setItem('gdt_saved_tax_code', account.taxCode);
        if (account.password) safeStorage.setItem('gdt_saved_password', account.password);
      } else {
        safeStorage.removeItem('gdt_account_config');
        safeStorage.removeItem('gdt_saved_tax_code');
        safeStorage.removeItem('gdt_saved_password');
      }
    } catch (err) {
      console.warn('[App] Không thể lưu cấu hình tài khoản cục bộ:', err);
    }
  }, [account]);

  // Xóa trắng toàn bộ danh sách hóa đơn khi reload trang hoặc mở mới, dọn dẹp cache hóa đơn tạm thời
  useEffect(() => {
    setInvoices([]);
    setSelectedInvoices([]);
    setHasSearched(false);
    try {
      cleanTransientCache();
      safeStorage.removeItem('gdt_saved_invoices');
      safeStorage.removeItem('gdt_sidebar_collapsed');
    } catch {}
    // Bắt buộc mở menu bên trái khi khách hàng mở webapp để nhập thông tin đăng nhập
    setIsSidebarCollapsed(false);
    if (window.innerWidth < 1024 && !account.isRealGDT) {
      setIsMobileSidebarOpen(true);
    }
  }, []);

  // Tự động tắt thông báo "hoàn tất đồng bộ toàn kỳ" sau khi tải đủ hóa đơn về
  useEffect(() => {
    if (syncState.isCompleted) {
      const timer = setTimeout(() => {
        setShowFloatingBadge(false);
      }, 3500);
      return () => clearTimeout(timer);
    }
  }, [syncState.isCompleted]);

  // Filter Invoices according to all criteria (Strictly Purchase Invoices Only)
  const filteredInvoices = useMemo(() => {
    return invoices.filter((inv) => {
      // Combined loading still displays one direction at a time in report tabs.
      const visibleType = filters.invoiceType === 'both'
        ? (activeReportTab === 'declaration' ? 'both' : activeReportTab)
        : filters.invoiceType;
      if (visibleType === 'purchase' && inv.loaiHdon !== 'purchase') {
        return false;
      }
      if (visibleType === 'sold' && inv.loaiHdon !== 'sold') {
        return false;
      }

      // 2. Date Range Filter
      const invDate = inv.tdlap.substring(0, 10);
      if (filters.fromDate && invDate < filters.fromDate) return false;
      if (filters.toDate && invDate > filters.toDate) return false;

      // 3. Invoice Status Filter (1: Gốc, 2: Thay thế, 3: Điều chỉnh, 4: Hủy)
      if (filters.status !== 'all' && String(inv.tthdon) !== filters.status) {
        return false;
      }

      // 4. Tax Authority Code Status
      if (filters.cqtCodeStatus === 'with_code' && !inv.hsgcma) return false;
      if (filters.cqtCodeStatus === 'without_code' && inv.hsgcma) return false;

      // 5. Tax Rate Filter (0%, 5%, 8%, 10%, kct)
      if (filters.taxRateFilter !== 'all') {
        const matchTax = inv.items.some((it) => {
          if (filters.taxRateFilter === 'kct') {
            return it.taxRate.toUpperCase().includes('KCT') || it.taxRatePercent === 0;
          }
          return it.taxRate.includes(filters.taxRateFilter);
        });
        if (!matchTax) return false;
      }

      // 6. Search Keyword (in Invoice number, seller name, buyer name, tax code, items)
      if (filters.searchKeyword.trim()) {
        const kw = filters.searchKeyword.toLowerCase().trim();
        const inInvoiceNo = inv.shdon.toLowerCase().includes(kw);
        const inSymbol = inv.khhdon.toLowerCase().includes(kw);
        const inSeller = inv.nbten.toLowerCase().includes(kw) || inv.nbmst.includes(kw);
        const inBuyer = inv.nmten.toLowerCase().includes(kw) || inv.nmmst.includes(kw);
        const inItems = inv.items.some((it) => it.itemName.toLowerCase().includes(kw));
        const inCqtCode = (inv.mhdon || '').toLowerCase().includes(kw);

        if (!inInvoiceNo && !inSymbol && !inSeller && !inBuyer && !inItems && !inCqtCode) {
          return false;
        }
      }

      // 7. Risk Filter
      if (filters.riskFilter && filters.riskFilter !== 'all') {
        const assess = riskSummary.assessmentsById[inv.id];
        if (!assess) return false;
        if (filters.riskFilter === 'any_risk' && assess.flags.length === 0) return false;
        if (filters.riskFilter === 'high' && assess.level !== 'high') return false;
        if (filters.riskFilter === 'medium' && assess.level !== 'medium') return false;
        if (filters.riskFilter === 'k_anomaly' && !assess.flags.some(f => f.category === 'k_coefficient')) return false;
        if (
          filters.riskFilter === 'blacklist' &&
          !assess.flags.some(f => f.category === 'blacklist' || f.category === 'taxpayer_status')
        ) {
          return false;
        }
      }

      return true;
    });
  }, [invoices, filters, activeReportTab, riskSummary]);

  // Handlers for Row Selection
  const handleToggleSelect = (invoice: GDTInvoice) => {
    setSelectedInvoices((prev) => {
      const exists = prev.some((i) => i.id === invoice.id);
      if (exists) {
        return prev.filter((i) => i.id !== invoice.id);
      } else {
        return [...prev, invoice];
      }
    });
  };

  const handleToggleSelectAll = () => {
    if (selectedInvoices.length === filteredInvoices.length) {
      setSelectedInvoices([]);
    } else {
      setSelectedInvoices([...filteredInvoices]);
    }
  };

  // Download Single XML File
  const handleDownloadXml = (invoice: GDTInvoice) => {
    const xmlContent = invoice.rawXml || generateGDTInvoiceXml(invoice);
    const blob = new Blob([xmlContent], { type: 'application/xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `HD_${invoice.khhdon}_${invoice.shdon}_${invoice.nbmst}.xml`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);

    setConsoleLogs(prev => [
      ...prev,
      {
        id: Math.random().toString(36).substring(2, 9),
        timestamp: new Date().toLocaleTimeString('vi-VN'),
        level: 'success',
        message: `Đã xuất tệp XML gốc HĐ số ${invoice.shdon} (${invoice.khhdon}) - Bên bán MST: ${invoice.nbmst}`
      }
    ]);
  };

  // Không dựng PDF nội bộ: mở chi tiết để người dùng xem/tải bản gốc từ cổng NCC.
  const handleDownloadPdf = (invoice: GDTInvoice) => setSelectedInvoiceForDetail(invoice);

  // Export Excel chuẩn Thông tư 119/2014/TT-BTC
  const handleExportExcel = (targetInvoices?: GDTInvoice[]) => {
    const listToExport = targetInvoices && targetInvoices.length > 0 ? targetInvoices : filteredInvoices;
    if (listToExport.length === 0) {
      toast.warning('Không có dữ liệu hóa đơn nào để xuất Excel.', 'Chưa Có Dữ Liệu');
      return;
    }
    const hasPurchase = listToExport.some(inv => inv.loaiHdon === 'purchase');
    const hasSold = listToExport.some(inv => inv.loaiHdon === 'sold');
    const exportType: 'purchase' | 'sold' | 'both' = hasPurchase && hasSold ? 'both' : hasSold ? 'sold' : 'purchase';
    const typeLabel = exportType === 'sold' ? 'Ban_Ra' : exportType === 'both' ? 'Mua_Vao_Ban_Ra' : 'Mua_Vao';
    exportInvoicesToExcel(
      listToExport, 
      `Bang_Ke_Hoa_Don_TT119_${typeLabel}_MST_${account.taxCode || 'GDT'}`,
      {
        taxCode: account.taxCode,
        taxpayerName: account.taxpayerName,
        periodLabel: `${filters.fromDate} đến ${filters.toDate}`,
        invoiceType: exportType
      }
    );
    autoCollapseConsole(1200);
    setConsoleLogs(prev => [
      ...prev,
      {
        id: Math.random().toString(36).substring(2, 9),
        timestamp: new Date().toLocaleTimeString('vi-VN'),
        level: 'success',
        message: `Đã xuất Excel gồm ${listToExport.length} hóa đơn (${listToExport.filter(i => i.loaiHdon === 'purchase').length} mua vào, ${listToExport.filter(i => i.loaiHdon === 'sold').length} bán ra).`
      }
    ]);
  };

  // Automated background enrichment status for goods/services line items
  const [enrichStatus, setEnrichStatus] = useState<{
    total: number;
    completed: number;
    currentInvoice: string;
    isEnriching: boolean;
  }>({
    total: 0,
    completed: 0,
    currentInvoice: '',
    isEnriching: false
  });

  const enrichQueueRef = React.useRef<GDTInvoice[]>([]);
  const isEnrichingRef = React.useRef<boolean>(false);
  const originalPrefetchRef = React.useRef<Set<string>>(new Set());

  const getInvoiceCacheKey = (invoice: GDTInvoice) =>
    `gdt_invoice_detail_${invoice.loaiHdon || 'purchase'}_${invoice.nbmst}_${invoice.khhdon}_${invoice.shdon}`;

  const readCachedInvoice = (invoice: GDTInvoice): GDTInvoice | null => {
    try {
      const raw = safeStorage.getItem(getInvoiceCacheKey(invoice));
      if (!raw) return null;
      const cached = JSON.parse(raw) as GDTInvoice;
      return cached?.sourceCompleteness === 'detail' && hasGenuineItems(cached.items) ? cached : null;
    } catch {
      return null;
    }
  };

  const writeCachedInvoice = (invoice: GDTInvoice) => {
    try {
      // Loại bỏ các chuỗi XML và Base64 dung lượng lớn để không làm đầy bộ nhớ 5MB của localStorage
      const { rawXml, pdfBase64, ...lightweight } = invoice as any;
      safeStorage.setItem(getInvoiceCacheKey(invoice), JSON.stringify(lightweight));
    } catch (error) {
      console.warn('[Local invoice cache] Không lưu được dữ liệu chi tiết:', error);
    }
  };

  const prefetchOriginalPdf = async (invoice: GDTInvoice) => {
    const provider = resolveInvoiceProvider(invoice);
    if (!invoice.rawXml || !provider) return;
    // MISA accepts the buyer's browser session but rejects the cloud backend.
    // Do not repeatedly prefetch an error for every table update.
    if (provider === 'MISA') return;
    const cacheKey = getInvoiceOriginalCacheKey(invoice);
    if (originalPrefetchRef.current.has(cacheKey)) return;
    originalPrefetchRef.current.add(cacheKey);
    try { await loadOriginalInvoice(invoice); }
    catch (error) { console.info('[Original invoice prefetch]', error); }
  };

  // Automated sequential queue to retrieve item names & goods from GDT
  // Uses polite delays and sequential requests so GDT portal never throttles (429)
  const enqueueInvoicesForEnrichment = (newInvoices: GDTInvoice[], token: string, cookie: string) => {
    const toAdd = newInvoices.filter(inv => {
      const cached = readCachedInvoice(inv);
      if (cached) {
        void prefetchOriginalPdf(cached);
        setInvoices(prev => {
          const index = prev.findIndex(item => item.id === inv.id);
          if (index < 0) return prev;
          const updated = [...prev];
          updated[index] = {...cached,...(prev[index].rawXml?{rawXml:prev[index].rawXml}:{})};
          return updated;
        });
        return false;
      }
      const isAlreadyInQueue = enrichQueueRef.current.some(q => q.id === inv.id);
      return !isAlreadyInQueue && (!hasGenuineItems(inv.items) || inv.sourceCompleteness !== 'detail');
    });
    if (toAdd.length === 0) return;

    enrichQueueRef.current.push(...toAdd);
    setEnrichStatus(prev => ({
      ...prev,
      total: prev.total + toAdd.length,
      isEnriching: true
    }));

    if (!isEnrichingRef.current) {
      void processEnrichQueue(token, cookie);
    }
  };

  const processEnrichQueue = async (token: string, cookie: string) => {
    if (isEnrichingRef.current) return;
    isEnrichingRef.current = true;
    setEnrichStatus(prev => ({ ...prev, isEnriching: true }));

    while (enrichQueueRef.current.length > 0) {
      const invoice = enrichQueueRef.current.shift();
      if (!invoice) continue;

      setEnrichStatus(prev => ({
        ...prev,
        currentInvoice: `HĐ ${invoice.shdon || ''} (${invoice.khhdon || ''})`
      }));

      try {
        const enriched = await executeGdtInvoiceDetail(invoice, token, cookie);
        if (enriched) {
          writeCachedInvoice(enriched);
          void prefetchOriginalPdf(enriched);
          setInvoices(prev => {
            const index = prev.findIndex(item => item.id === enriched.id);
            if (index === -1) return prev;
            const updated = [...prev];
            updated[index] = enriched;
            return updated;
          });
          setSelectedInvoiceForDetail(prev => {
            if (!prev || prev.id !== enriched.id) return prev;
            return enriched;
          });
        }
      } catch (err) {
        console.warn('Enrichment error for invoice:', invoice.shdon, err);
      }

      setEnrichStatus(prev => ({
        ...prev,
        completed: prev.completed + 1
      }));

      // Polite 250ms spacing between GDT calls to respect rate limits
      await new Promise(r => setTimeout(r, 250));
    }

    isEnrichingRef.current = false;
    setEnrichStatus(prev => ({
      ...prev,
      isEnriching: false,
      currentInvoice: ''
    }));
  };

  // Start original-PDF downloads as soon as detail/XML enrichment produces
  // the provider code and real lookup key. The ref inside prefetchOriginalPdf
  // keeps this effect idempotent across table updates.
  useEffect(() => {
    invoices.forEach(invoice => {
      void prefetchOriginalPdf(invoice);
    });
  }, [invoices]);

  // Tự động tải lại CAPTCHA mới để đăng nhập nếu hết phiên làm việc Cổng Thuế
  const reloginGdtSession = async (reason = 'Phiên làm việc Cổng Thuế đã hết hạn'): Promise<{ success: boolean; token?: string; cookieHeader?: string }> => {
    const mst = account.taxCode?.trim();
    const pwd = account.password?.trim();

    if (!mst || !pwd) {
      setConsoleLogs(prev => [...prev, {
        id: Math.random().toString(36).substring(2, 9),
        timestamp: new Date().toLocaleTimeString('vi-VN'),
        level: 'warning',
        message: `⚠️ [CẦN ĐĂNG NHẬP LẠI] ${reason}. Chưa có đủ MST hoặc Mật khẩu để tự động kết nối lại. Vui lòng nhập thông tin trên thanh bên trái.`
      }]);
      setAccount(prev => ({ ...prev, isRealGDT: false }));
      return { success: false };
    }

    setConsoleLogs(prev => [...prev, {
      id: Math.random().toString(36).substring(2, 9),
      timestamp: new Date().toLocaleTimeString('vi-VN'),
      level: 'warning',
      message: `⚠️ [HẾT PHIÊN CỔNG THUẾ] ${reason}. Hệ thống đang tự động tải CAPTCHA mới để đăng nhập kết nối lại Cổng Tổng cục Thuế...`
    }]);

    try {
      const loginRes = await executeGdtLogin({
        taxCode: mst,
        password: pwd,
        vietnamProxy: account.vietnamProxy,
        customApiKey: account.customApiKey
      });

      if (loginRes.success && loginRes.token) {
        const newSession = {
          token: loginRes.token,
          cookieHeader: loginRes.cookieHeader || ''
        };
        setGdtSession(newSession);
        try {
          sessionStorage.setItem('gdt_session_tokens', JSON.stringify(newSession));
        } catch {}

        setAccount(prev => ({
          ...prev,
          taxCode: mst,
          taxpayerName: loginRes.taxpayerName || prev.taxpayerName,
          address: loginRes.address || prev.address,
          isRealGDT: true
        }));

        setConsoleLogs(prev => [...prev, {
          id: Math.random().toString(36).substring(2, 9),
          timestamp: new Date().toLocaleTimeString('vi-VN'),
          level: 'success',
          message: `✓ [TỰ ĐỘNG ĐĂNG NHẬP LẠI THÀNH CÔNG] Đã cấp mới phiên làm việc Cổng Thuế cho MST ${mst}. Tiếp tục thực hiện yêu cầu...`
        }]);

        return { success: true, token: loginRes.token, cookieHeader: loginRes.cookieHeader };
      }

      setConsoleLogs(prev => [...prev, {
        id: Math.random().toString(36).substring(2, 9),
        timestamp: new Date().toLocaleTimeString('vi-VN'),
        level: 'error',
        message: `❌ [TỰ ĐỘNG ĐĂNG NHẬP LẠI THẤT BẠI] ${loginRes.error || 'Chưa vượt được Captcha tự động'}. Vui lòng nhập mã Captcha thủ công ở menu bên trái.`
      }]);
      setAccount(prev => ({ ...prev, isRealGDT: false }));
      return { success: false };
    } catch (err: any) {
      setConsoleLogs(prev => [...prev, {
        id: Math.random().toString(36).substring(2, 9),
        timestamp: new Date().toLocaleTimeString('vi-VN'),
        level: 'error',
        message: `❌ [LỖI TÁI KẾT NỐI] ${err.message}. Vui lòng thử lại thủ công.`
      }]);
      setAccount(prev => ({ ...prev, isRealGDT: false }));
      return { success: false };
    }
  };

  // Multi-Month Sequential Execution
  const runPosPhase = async (activeToken: string, activeCookie: string, queryInvoiceType: 'purchase' | 'sold' | 'both' = filters.invoiceType, queryFromDate: string = filters.fromDate, queryToDate: string = filters.toDate): Promise<{ total: number; failed: number }> => {
    // The POS endpoints are separate per invoice direction, and a CAPTCHA
    // belongs to one query. Do not share one CAPTCHA between purchase and sold.
    if (queryInvoiceType === 'both') {
      setConsoleLogs(prev => [...prev, {
        id: Math.random().toString(36).substring(2, 9),
        timestamp: new Date().toLocaleTimeString('vi-VN'),
        level: 'step',
        message: '[POS CẢ HAI] Pha 1/2: Tra cứu POS MUA VÀO. Sau khi hoàn tất sẽ chuyển sang POS BÁN RA với CAPTCHA mới.'
      }]);
      const purchase = await runPosPhase(activeToken, activeCookie, 'purchase', queryFromDate, queryToDate);
      if (isSyncCancelledRef.current) return purchase;
      setConsoleLogs(prev => [...prev, {
        id: Math.random().toString(36).substring(2, 9),
        timestamp: new Date().toLocaleTimeString('vi-VN'),
        level: 'step',
        message: '[POS CẢ HAI] Pha 2/2: Tra cứu POS BÁN RA, độc lập với CAPTCHA và kết quả mua vào.'
      }]);
      const sold = await runPosPhase(activeToken, activeCookie, 'sold', queryFromDate, queryToDate);
      setConsoleLogs(prev => [...prev, {
        id: Math.random().toString(36).substring(2, 9),
        timestamp: new Date().toLocaleTimeString('vi-VN'),
        level: purchase.failed + sold.failed > 0 ? 'warning' : 'success',
        message: `[POS CẢ HAI] Hoàn tất: mua vào ${purchase.total} hóa đơn, bán ra ${sold.total} hóa đơn; ${purchase.failed + sold.failed} đợt lỗi.`
      }]);
      return { total: purchase.total + sold.total, failed: purchase.failed + sold.failed };
    }

    const posChunks = generateDayChunks(queryFromDate, queryToDate, 10);
    if (posChunks.length === 0) return { total: 0, failed: 0 };

    setConsoleLogs(prev => [...prev, {
      id: Math.random().toString(36).substring(2, 9),
      timestamp: new Date().toLocaleTimeString('vi-VN'),
      level: 'step',
      message: `[POS ${queryInvoiceType === 'sold' ? 'BÁN RA' : 'MUA VÀO'}] Chuyển sang tra cứu ${posChunks.length} đợt, mỗi đợt tối đa 10 ngày; mỗi đợt lấy CAPTCHA mới.`
    }]);

    let total = 0;
    let failed = 0;
    setSyncState(prev => ({
      ...prev,
      isPosPhase: true,
      posTotalChunks: posChunks.length,
      posCompletedChunks: 0,
      posInvoiceCount: 0,
      posCurrentRange: `${posChunks[0].from} -> ${posChunks[0].to}`,
      posLastStatus: 'Đang chuẩn bị CAPTCHA'
    }));
    for (let i = 0; i < posChunks.length; i++) {
      if (isSyncCancelledRef.current) break;
      const chunk = posChunks[i];
      setSyncState(prev => ({
        ...prev,
        isPosPhase: true,
        posCurrentRange: `${chunk.from} -> ${chunk.to}`,
        posLastStatus: `Đang lấy CAPTCHA lần lượt cho đợt ${i + 1}/${posChunks.length}`
      }));
      let queryRes: Awaited<ReturnType<typeof executeGdtInvoiceQuery>> | null = null;
      const MAX_POS_AUTO_ATTEMPTS = 3;
      let chunkSuccess = false;

      // Vòng lặp tự động nhận diện và gửi CAPTCHA (tối đa 3 lần theo yêu cầu)
      for (let captchaAttempt = 1; captchaAttempt <= MAX_POS_AUTO_ATTEMPTS; captchaAttempt++) {
        if (isSyncCancelledRef.current) break;

        const captcha = await executeGdtPosCaptcha({
          token: activeToken,
          cookieHeader: activeCookie,
          vietnamProxy: account.vietnamProxy,
        });

        if (!captcha.success || !captcha.captchaImage) {
          setConsoleLogs(prev => [...prev, {
            id: Math.random().toString(36).substring(2, 9),
            timestamp: new Date().toLocaleTimeString('vi-VN'),
            level: 'warning',
            message: `⚠️ [MÁY TÍNH TIỀN ${i + 1}/${posChunks.length}] Không tải được CAPTCHA từ Cổng Thuế (${captcha.error || 'Lỗi mạng'}). Đang tự động tải lại (lần ${captchaAttempt}/${MAX_POS_AUTO_ATTEMPTS})...`
          }]);
          if (captchaAttempt < MAX_POS_AUTO_ATTEMPTS) {
            await new Promise(r => setTimeout(r, 600));
            continue;
          }
          break;
        }

        // Nhận diện bằng OCR Cục bộ (Template Matching client + Local Tesseract, KHÔNG DÙNG GEMINI)
        const solverResult: PosCaptchaSolveResult = await executeGdtPosCaptchaSolve({
          captchaImage: captcha.captchaImage,
          captchaKey: captcha.captchaKey,
          rawSvg: captcha.rawSvg,
        });

        const captchaCode = solverResult.success ? (solverResult.code || '').trim().toUpperCase() : '';

        // Nếu OCR cục bộ không đọc được mã (thất bại):
        if (!captchaCode || captchaCode.length < 4) {
          if (captchaAttempt < MAX_POS_AUTO_ATTEMPTS) {
            setConsoleLogs(prev => [...prev, {
              id: Math.random().toString(36).substring(2, 9),
              timestamp: new Date().toLocaleTimeString('vi-VN'),
              level: 'warning',
              message: `⚠️ [MÁY TÍNH TIỀN ${i + 1}/${posChunks.length}] OCR cục bộ chưa nhận diện được mã (lần ${captchaAttempt}/${MAX_POS_AUTO_ATTEMPTS}). Đang tự động tải lại CAPTCHA mới từ Cổng Thuế...`,
            }]);
            await new Promise(r => setTimeout(r, 600));
            continue; // TỰ ĐỘNG TẢI LẠI CAPTCHA MỚI
          } else {
            setConsoleLogs(prev => [...prev, {
              id: Math.random().toString(36).substring(2, 9),
              timestamp: new Date().toLocaleTimeString('vi-VN'),
              level: 'warning',
              message: `⚠️ [MÁY TÍNH TIỀN ${i + 1}/${posChunks.length}] Đã tự động thử lại ${MAX_POS_AUTO_ATTEMPTS} lần chưa đọc được mã. Chuyển sang yêu cầu nhập tay cho đợt này.`,
            }]);
            break; // Thoát ra luồng nhập tay bên dưới
          }
        }

        const engineLabel = solverResult.engine === 'tesseract-local' ? 'Tesseract cục bộ' : 'Bộ nhận diện cục bộ';
        setConsoleLogs(prev => [...prev, {
          id: Math.random().toString(36).substring(2, 9),
          timestamp: new Date().toLocaleTimeString('vi-VN'),
          level: 'step',
          message: `✓ [MÁY TÍNH TIỀN ${i + 1}/${posChunks.length}] Đã đọc được mã CAPTCHA bằng ${engineLabel}: "${captchaCode}" (lần ${captchaAttempt}/${MAX_POS_AUTO_ATTEMPTS}). Đang tra cứu hóa đơn máy tính tiền...`,
        }]);

        queryRes = await executeGdtInvoiceQuery({
          fromDate: chunk.from,
          toDate: chunk.to,
          invoiceType: queryInvoiceType,
          size: 50,
          token: activeToken,
          cookieHeader: activeCookie,
          includePos: true,
          posOnly: true,
          posCaptcha: { key: captcha.captchaKey, code: captchaCode, cookie: captcha.captchaCookie },
        });

        // Kiểm tra xem Cổng Thuế có báo hết phiên (401) trong lúc tải POS không
        if (queryRes.status === 401) {
          const relogin = await reloginGdtSession(`Hết phiên khi tra cứu hóa đơn máy tính tiền đợt ${i + 1}/${posChunks.length}`);
          if (relogin.success && relogin.token) {
            activeToken = relogin.token;
            activeCookie = relogin.cookieHeader || activeCookie;
            captchaAttempt--; // Thử lại lần này với phiên mới
            continue;
          }
        }

        const diagnostic = queryRes.posDiagnostics?.find(item => item.from === chunk.from && item.to === chunk.to);
        const isCaptchaRejected = /từ chối CAPTCHA|tu choi CAPTCHA|CAPTCHA_INVALID/i.test(diagnostic?.status || '') || queryRes.error === 'CAPTCHA_INVALID';

        if (!isCaptchaRejected) {
          chunkSuccess = true;
          break; // Thành công!
        }

        // Nếu Cổng Thuế từ chối CAPTCHA: Tự động tải lại CAPTCHA mới để đọc lại (tối đa 3 lần)
        if (captchaAttempt < MAX_POS_AUTO_ATTEMPTS) {
          setConsoleLogs(prev => [...prev, {
            id: Math.random().toString(36).substring(2, 9),
            timestamp: new Date().toLocaleTimeString('vi-VN'),
            level: 'warning',
            message: `⚠️ [MÁY TÍNH TIỀN ${i + 1}/${posChunks.length}] Cổng Thuế từ chối mã CAPTCHA "${captchaCode}" (lần ${captchaAttempt}/${MAX_POS_AUTO_ATTEMPTS}). Đang tự động tải lại CAPTCHA mới để đọc lại...`,
          }]);
          await new Promise(r => setTimeout(r, 600));
        } else {
          setConsoleLogs(prev => [...prev, {
            id: Math.random().toString(36).substring(2, 9),
            timestamp: new Date().toLocaleTimeString('vi-VN'),
            level: 'warning',
            message: `⚠️ [MÁY TÍNH TIỀN ${i + 1}/${posChunks.length}] Đã tự động thử lại ${MAX_POS_AUTO_ATTEMPTS} lần nhưng Cổng Thuế từ chối mã. Chuyển sang yêu cầu nhập tay cho đợt này.`,
          }]);
        }
      }

      // NẾU TỰ ĐỘNG 3 LẦN THẤT BẠI: Chuyển sang luồng nhập tay (PosCaptchaModal)
      if (!chunkSuccess && !isSyncCancelledRef.current) {
        const manualCaptcha = await executeGdtPosCaptcha({
          token: activeToken,
          cookieHeader: activeCookie,
          vietnamProxy: account.vietnamProxy,
        });

        if (manualCaptcha.success) {
          const manualCode = await new Promise<string | null>(resolve => {
            setPendingPosCaptcha({ captcha: manualCaptcha, rangeLabel: `${chunk.from} -> ${chunk.to}`, resolve });
          });

          if (manualCode) {
            setConsoleLogs(prev => [...prev, {
              id: Math.random().toString(36).substring(2, 9),
              timestamp: new Date().toLocaleTimeString('vi-VN'),
              level: 'step',
              message: `✓ [MÁY TÍNH TIỀN ${i + 1}/${posChunks.length}] Đã nhận mã xác nhận từ người dùng: "${manualCode}". Đang tra cứu hóa đơn máy tính tiền...`,
            }]);

            queryRes = await executeGdtInvoiceQuery({
              fromDate: chunk.from,
              toDate: chunk.to,
              invoiceType: queryInvoiceType,
              size: 50,
              token: activeToken,
              cookieHeader: activeCookie,
              includePos: true,
              posOnly: true,
              posCaptcha: { key: manualCaptcha.captchaKey, code: manualCode, cookie: manualCaptcha.captchaCookie },
            });
          } else {
            queryRes = { success: false, invoices: [], message: 'Người dùng đã bỏ qua CAPTCHA của đợt này.' };
          }
        }
      }
      if (!queryRes) continue;

      if (queryRes.success && Array.isArray(queryRes.invoices)) {
        const posInvoices = queryRes.invoices;
        total += posInvoices.length;
        const diagnostic = queryRes.posDiagnostics?.find(item => item.from === chunk.from && item.to === chunk.to);
        const posRequestFailed = Boolean(diagnostic?.status && (
          diagnostic.status.includes('từ chối CAPTCHA') ||
          diagnostic.status.includes('Không lấy') ||
          diagnostic.status.includes('lỗi')
        ));
        if (posRequestFailed) failed++;
        setInvoices(prev => {
          const map = new Map<string, GDTInvoice>();
          prev.forEach(item => map.set(`${item.loaiHdon}|${item.id}`, item));
          posInvoices.forEach(item => map.set(`${item.loaiHdon}|${item.id}`, item));
          return Array.from(map.values());
        });
        enqueueInvoicesForEnrichment(posInvoices, activeToken, activeCookie);
        setConsoleLogs(prev => [...prev, {
          id: Math.random().toString(36).substring(2, 9),
          timestamp: new Date().toLocaleTimeString('vi-VN'),
          level: posRequestFailed ? 'warning' : (posInvoices.length > 0 ? 'success' : 'warning'),
          message: `${posRequestFailed || posInvoices.length === 0 ? '⚠️' : '✓'} [MÁY TÍNH TIỀN ${i + 1}/${posChunks.length}] ${chunk.from} -> ${chunk.to}: nhận ${posInvoices.length} hóa đơn${diagnostic?.status ? ` (${diagnostic.status})` : ''}.`
        }]);
        setSyncState(prev => ({
          ...prev,
          posCompletedChunks: i + 1,
          posInvoiceCount: total,
          posLastStatus: `Đã nhận ${posInvoices.length} hóa đơn; CAPTCHA ${diagnostic?.attempts || 1} lần`
        }));
      } else {
        failed++;
        const diagnostic = queryRes.posDiagnostics?.find(item => item.from === chunk.from && item.to === chunk.to);
        const detail = diagnostic?.status || queryRes.message || 'Không lấy được dữ liệu';
        setConsoleLogs(prev => [...prev, {
          id: Math.random().toString(36).substring(2, 9),
          timestamp: new Date().toLocaleTimeString('vi-VN'),
          level: 'warning',
          message: `⚠️ [MÁY TÍNH TIỀN ${i + 1}/${posChunks.length}] ${chunk.from} -> ${chunk.to}: ${detail}.`
        }]);
        setSyncState(prev => ({
          ...prev,
          posCompletedChunks: i + 1,
          posInvoiceCount: total,
          posLastStatus: `Đợt lỗi: ${detail}`
        }));
      }
      if (i < posChunks.length - 1) await new Promise(r => setTimeout(r, 400));
    }
    return { total, failed };
  };

  const runMultiMonthQuery = async (
    activeToken: string,
    activeCookie: string,
    mst: string,
    includeElectronicInvoices: boolean,
    includePosInvoices: boolean,
    queryInvoiceType: 'purchase' | 'sold' | 'both',
    queryFromDate: string = filters.fromDate,
    queryToDate: string = filters.toDate,
  ) => {
    const chunks = generateMonthChunks(queryFromDate, queryToDate);
    if (chunks.length === 0) return { success: false, error: 'Khoảng thời gian không hợp lệ' };

    // The caller already cleared only the requested report type for this scope.
    setSelectedInvoices([]);
    setDataSourceType('live_gdt');

    isSyncPausedRef.current = false;
    isSyncCancelledRef.current = false;

    setSyncState({
      isActive: true,
      isPaused: false,
      isCompleted: false,
      hasErrors: false,
      totalMonths: chunks.length,
      completedMonths: 0,
      currentMonthIndex: 0,
      currentMonthLabel: chunks[0]?.label || '',
      progressPercent: 0,
      chunks: chunks,
      totalInvoicesFound: 0,
      totalPurchaseFound: 0,
      totalSoldFound: 0,
      totalBeforeTax: 0,
      totalTax: 0,
      totalPayment: 0,
      isPosPhase: false,
      posTotalChunks: 0,
      posCompletedChunks: 0,
      posInvoiceCount: 0,
      posCurrentRange: '',
      posLastStatus: ''
    });

    setIsMultiMonthModalOpen(true);
    setShowFloatingBadge(true);
    // Tự động ẩn menu bên trái để mở rộng không gian nhìn gọn màn hình
    collapseLeftMenu();

    setConsoleLogs(prev => [
      ...prev,
      {
        id: Math.random().toString(36).substring(2, 9),
        timestamp: new Date().toLocaleTimeString('vi-VN'),
        level: 'step',
        message: `[KỲ DÀI HƠN 1 THÁNG] Đã chia thành ${chunks.length} tháng (${filters.fromDate} -> ${filters.toDate}). Bắt đầu tra cứu tự động lần lượt từng tháng...`
      }
    ]);

    let runningTotalInvoices = 0;
    let runningPurchases = 0;
    let runningSolds = 0;
    let runningBeforeTax = 0;
    let runningTax = 0;
    let runningPayment = 0;
    let hasEncounteredError = false;

    for (let i = 0; i < chunks.length; i++) {
      if (isSyncCancelledRef.current) {
        setConsoleLogs(prev => [
          ...prev,
          {
            id: Math.random().toString(36).substring(2, 9),
            timestamp: new Date().toLocaleTimeString('vi-VN'),
            level: 'warning',
            message: `[ĐÃ DỪNG] Người dùng đã dừng quá trình tra cứu đa tháng.`
          }
        ]);
        break;
      }

      // Check if paused
      while (isSyncPausedRef.current) {
        await new Promise(r => setTimeout(r, 250));
        if (isSyncCancelledRef.current) break;
      }
      if (isSyncCancelledRef.current) break;

      const chunk = chunks[i];

      if (!includeElectronicInvoices) {
        setSyncState(prev => ({
          ...prev,
          currentMonthIndex: i,
          currentMonthLabel: chunk.label,
          completedMonths: i + 1,
          progressPercent: Math.round(((i + 1) / chunks.length) * 100),
          chunks: prev.chunks.map((c, idx) => idx === i ? { ...c, status: 'skipped' as const } : c)
        }));
        continue;
      }

      // Mark current chunk as running
      setSyncState(prev => ({
        ...prev,
        currentMonthIndex: i,
        currentMonthLabel: chunk.label,
        chunks: prev.chunks.map((c, idx) => idx === i ? { ...c, status: 'running' as const } : c)
      }));

      setConsoleLogs(prev => [
        ...prev,
        {
          id: Math.random().toString(36).substring(2, 9),
          timestamp: new Date().toLocaleTimeString('vi-VN'),
          level: 'step',
          message: `[TIẾN TRÌNH THÁNG ${i + 1}/${chunks.length}] Đang truy xuất ${chunk.label} (từ ${chunk.fromDate} đến ${chunk.toDate})...`
        }
      ]);

      try {
        const queryRes = await executeReportInvoiceQuery({
          fromDate: chunk.fromDate,
          toDate: chunk.toDate,
          invoiceType: queryInvoiceType,
          size: 50,
          token: activeToken,
          cookieHeader: activeCookie,
          includePos: false,
          posOnly: false
        });

        if (queryRes.success && Array.isArray(queryRes.invoices)) {
          const monthInvoices: GDTInvoice[] = queryRes.invoices;
          const purchases = monthInvoices.filter(inv => inv.loaiHdon === 'purchase');
          const solds = monthInvoices.filter(inv => inv.loaiHdon === 'sold');
          
          const pAmount = purchases.reduce((sum, inv) => sum + (inv.tgtcthue || 0), 0);
          const pTax = purchases.reduce((sum, inv) => sum + (inv.tgtthue || 0), 0);
          const sAmount = solds.reduce((sum, inv) => sum + (inv.tgtcthue || 0), 0);
          const sTax = solds.reduce((sum, inv) => sum + (inv.tgtthue || 0), 0);
          const mAmount = pAmount + sAmount;
          const mTax = pTax + sTax;
          const mPayment = mAmount + mTax;

          runningTotalInvoices += monthInvoices.length;
          runningPurchases += purchases.length;
          runningSolds += solds.length;
          runningBeforeTax += mAmount;
          runningTax += mTax;
          runningPayment += mPayment;

          // Merge into master invoices (avoid duplicates by ID)
          setInvoices(prev => {
            const map = new Map<string, GDTInvoice>();
            prev.forEach(item => map.set(item.id, item));
            monthInvoices.forEach(item => map.set(item.id, item));
            return Array.from(map.values());
          });
          setDataSourceType('live_gdt');
          enqueueInvoicesForEnrichment(monthInvoices, activeToken, activeCookie);

          // Update syncState chunk
          setSyncState(prev => {
            const completedCount = i + 1;
            const updatedChunks = prev.chunks.map((c, idx) => {
              if (idx === i) {
                return {
                  ...c,
                  status: 'completed' as const,
                  totalInvoices: monthInvoices.length,
                  purchaseCount: purchases.length,
                  soldCount: solds.length,
                  purchaseAmount: pAmount,
                  purchaseTax: pTax,
                  soldAmount: sAmount,
                  soldTax: sTax,
                  totalAmount: mAmount,
                  totalTax: mTax,
                  totalPayment: mPayment,
                  invoices: monthInvoices
                };
              }
              return c;
            });

            return {
              ...prev,
              completedMonths: completedCount,
              progressPercent: Math.round((completedCount / chunks.length) * 100),
              chunks: updatedChunks,
              totalInvoicesFound: runningTotalInvoices,
              totalPurchaseFound: runningPurchases,
              totalSoldFound: runningSolds,
              totalBeforeTax: runningBeforeTax,
              totalTax: runningTax,
              totalPayment: runningPayment
            };
          });

          const sourceTag = queryRes.source === 'direct_browser' ? ' (kết nối trực tiếp)' : '';
          setConsoleLogs(prev => [
            ...prev,
            {
              id: Math.random().toString(36).substring(2, 9),
              timestamp: new Date().toLocaleTimeString('vi-VN'),
              level: 'success',
              message: `✓ [HOÀN TẤT ${chunk.label}] Thu được ${monthInvoices.length} HĐ (${purchases.length} mua vào, ${solds.length} bán ra)${sourceTag}. Tổng lũy kế: ${runningTotalInvoices} HĐ.`
            }
          ]);
        } else if (queryRes.status === 401) {
          const relogin = await reloginGdtSession(`Hết phiên khi tra cứu ${chunk.label}`);
          if (relogin.success && relogin.token) {
            activeToken = relogin.token;
            activeCookie = relogin.cookieHeader || activeCookie;
            i--; // Thử lại tháng này với phiên kết nối mới!
            continue;
          }
          hasEncounteredError = true;
          setSyncState(prev => ({
            ...prev,
            hasErrors: true,
            chunks: prev.chunks.map((c, idx) => idx === i ? { ...c, status: 'failed' as const, errorMessage: 'Phiên Cổng Thuế cần xác thực Captcha' } : c)
          }));
          setConsoleLogs(prev => [
            ...prev,
            {
              id: Math.random().toString(36).substring(2, 9),
              timestamp: new Date().toLocaleTimeString('vi-VN'),
              level: 'warning',
              message: `[CẦN XÁC THỰC LẠI] Khi tra cứu ${chunk.label}: Cổng Thuế yêu cầu xác thực lại. Vui lòng kiểm tra lại thông tin đăng nhập.`
            }
          ]);
          break;
        } else {
          hasEncounteredError = true;
          const msg = queryRes.message || 'Lỗi tra cứu Cổng Thuế';
          setSyncState(prev => ({
            ...prev,
            hasErrors: true,
            chunks: prev.chunks.map((c, idx) => idx === i ? { ...c, status: 'failed' as const, errorMessage: msg } : c)
          }));
          setConsoleLogs(prev => [
            ...prev,
            {
              id: Math.random().toString(36).substring(2, 9),
              timestamp: new Date().toLocaleTimeString('vi-VN'),
              level: 'warning',
              message: `⚠️ [LỖI THÁNG ${chunk.label}] ${msg}. Bạn có thể bấm Thử lại tháng này trên bảng tiến trình.`
            }
          ]);
        }
      } catch (err: any) {
        hasEncounteredError = true;
        setSyncState(prev => ({
          ...prev,
          hasErrors: true,
          chunks: prev.chunks.map((c, idx) => idx === i ? { ...c, status: 'failed' as const, errorMessage: err.message } : c)
        }));
      }

      // Small pacing delay to prevent 429
      if (i < chunks.length - 1) {
        await new Promise(r => setTimeout(r, 400));
      }
    }

    // POS invoices use a separate GDT endpoint and a fresh CAPTCHA per 10-day window.
    if (includePosInvoices && !isSyncCancelledRef.current && !hasEncounteredError) {
      setSyncState(prev => ({ ...prev, currentMonthLabel: 'Hóa đơn máy tính tiền (10 ngày/lần)' }));
      const posResult = await runPosPhase(activeToken, activeCookie, queryInvoiceType, queryFromDate, queryToDate);
      runningTotalInvoices += posResult.total;
      if (queryInvoiceType === 'sold') runningSolds += posResult.total;
      else runningPurchases += posResult.total;
      hasEncounteredError = hasEncounteredError || posResult.failed > 0;
      setSyncState(prev => ({
        ...prev,
        totalInvoicesFound: runningTotalInvoices,
        totalPurchaseFound: runningPurchases,
        hasErrors: hasEncounteredError
      }));
    }

    setSyncState(prev => ({
      ...prev,
      isActive: false,
      isCompleted: true,
      hasErrors: hasEncounteredError,
      isPosPhase: false
    }));

    setConsoleLogs(prev => [
      ...prev,
      {
        id: Math.random().toString(36).substring(2, 9),
        timestamp: new Date().toLocaleTimeString('vi-VN'),
        level: 'success',
        message: `🎉 [HOÀN THÀNH TRA CỨU KỲ] Đã hoàn tất đồng bộ ${chunks.length} tháng (${filters.fromDate} -> ${filters.toDate}). Thu thập tổng cộng ${runningTotalInvoices} hóa đơn.`
      }
    ]);

    setIsRefreshing(false);
    // Tự động thu gọn thanh LIVE SELENIUM CONSOLE xuống dưới sau khi chạy kết xuất thành công dữ liệu
    autoCollapseConsole(1200);
    return { success: true };
  };

  // Retry single chunk
  const handleRetryChunk = async (chunkIndex: number) => {
    const chunk = syncState.chunks[chunkIndex];
    if (!chunk) return;

    let activeToken = gdtSession?.token || '';
    let activeCookie = gdtSession?.cookieHeader || '';

    setSyncState(prev => ({
      ...prev,
      chunks: prev.chunks.map((c, idx) => idx === chunkIndex ? { ...c, status: 'running' as const, errorMessage: undefined } : c)
    }));

    setConsoleLogs(prev => [
      ...prev,
      {
        id: Math.random().toString(36).substring(2, 9),
        timestamp: new Date().toLocaleTimeString('vi-VN'),
        level: 'step',
        message: `[THỬ LẠI RIÊNG] Đang thử lấy lại dữ liệu ${chunk.label} (${chunk.fromDate} -> ${chunk.toDate})...`
      }
    ]);

    try {
      const queryRes = await executeReportInvoiceQuery({
        fromDate: chunk.fromDate,
        toDate: chunk.toDate,
        invoiceType: filters.invoiceType,
        size: 50,
        token: activeToken,
        cookieHeader: activeCookie,
        includePos: false,
        posOnly: false
      });

      if (queryRes.success && Array.isArray(queryRes.invoices)) {
        const monthInvoices: GDTInvoice[] = queryRes.invoices;
        const purchases = monthInvoices.filter(inv => inv.loaiHdon === 'purchase');
        const solds = monthInvoices.filter(inv => inv.loaiHdon === 'sold');
        const pAmount = purchases.reduce((sum, inv) => sum + (inv.tgtcthue || 0), 0);
        const pTax = purchases.reduce((sum, inv) => sum + (inv.tgtthue || 0), 0);
        const sAmount = solds.reduce((sum, inv) => sum + (inv.tgtcthue || 0), 0);
        const sTax = solds.reduce((sum, inv) => sum + (inv.tgtthue || 0), 0);
        const mAmount = pAmount + sAmount;
        const mTax = pTax + sTax;
        const mPayment = mAmount + mTax;

        setInvoices(prev => {
          const map = new Map<string, GDTInvoice>();
          prev.forEach(item => map.set(item.id, item));
          monthInvoices.forEach(item => map.set(item.id, item));
          return Array.from(map.values());
        });
        enqueueInvoicesForEnrichment(monthInvoices, activeToken, activeCookie);

        setSyncState(prev => {
          const updatedChunks = prev.chunks.map((c, idx) => {
            if (idx === chunkIndex) {
              return {
                ...c,
                status: 'completed' as const,
                totalInvoices: monthInvoices.length,
                purchaseCount: purchases.length,
                soldCount: solds.length,
                purchaseAmount: pAmount,
                purchaseTax: pTax,
                soldAmount: sAmount,
                soldTax: sTax,
                totalAmount: mAmount,
                totalTax: mTax,
                totalPayment: mPayment,
                invoices: monthInvoices
              };
            }
            return c;
          });

          return {
            ...prev,
            chunks: updatedChunks
          };
        });

        const sourceTag = queryRes.source === 'direct_browser' ? ' (kết nối trực tiếp)' : '';
        setConsoleLogs(prev => [
          ...prev,
          {
            id: Math.random().toString(36).substring(2, 9),
            timestamp: new Date().toLocaleTimeString('vi-VN'),
            level: 'success',
            message: `✓ [THỬ LẠI THÀNH CÔNG] Đã lấy thành công ${monthInvoices.length} hóa đơn của ${chunk.label}${sourceTag}!`
          }
        ]);
      } else if (queryRes.status === 401) {
        const relogin = await reloginGdtSession(`Hết phiên khi thử lại ${chunk.label}`);
        if (relogin.success && relogin.token) {
          activeToken = relogin.token;
          activeCookie = relogin.cookieHeader || activeCookie;
          const retryRes = await executeReportInvoiceQuery({
            fromDate: chunk.fromDate,
            toDate: chunk.toDate,
            invoiceType: filters.invoiceType,
            size: 50,
            token: activeToken,
            cookieHeader: activeCookie,
            includePos: false,
            posOnly: false
          });
          if (retryRes.success && Array.isArray(retryRes.invoices)) {
            const monthInvoices: GDTInvoice[] = retryRes.invoices;
            const purchases = monthInvoices.filter(inv => inv.loaiHdon === 'purchase');
            const solds = monthInvoices.filter(inv => inv.loaiHdon === 'sold');
            const pAmount = purchases.reduce((sum, inv) => sum + (inv.tgtcthue || 0), 0);
            const pTax = purchases.reduce((sum, inv) => sum + (inv.tgtthue || 0), 0);
            const sAmount = solds.reduce((sum, inv) => sum + (inv.tgtcthue || 0), 0);
            const sTax = solds.reduce((sum, inv) => sum + (inv.tgtthue || 0), 0);
            const mAmount = pAmount + sAmount;
            const mTax = pTax + sTax;
            const mPayment = mAmount + mTax;

            setInvoices(prev => {
              const map = new Map<string, GDTInvoice>();
              prev.forEach(item => map.set(item.id, item));
              monthInvoices.forEach(item => map.set(item.id, item));
              return Array.from(map.values());
            });
            enqueueInvoicesForEnrichment(monthInvoices, activeToken, activeCookie);

            setSyncState(prev => {
              const updatedChunks = prev.chunks.map((c, idx) => {
                if (idx === chunkIndex) {
                  return {
                    ...c,
                    status: 'completed' as const,
                    totalInvoices: monthInvoices.length,
                    purchaseCount: purchases.length,
                    soldCount: solds.length,
                    purchaseAmount: pAmount,
                    purchaseTax: pTax,
                    soldAmount: sAmount,
                    soldTax: sTax,
                    totalAmount: mAmount,
                    totalTax: mTax,
                    totalPayment: mPayment,
                    invoices: monthInvoices
                  };
                }
                return c;
              });

              return {
                ...prev,
                chunks: updatedChunks
              };
            });

            setConsoleLogs(prev => [
              ...prev,
              {
                id: Math.random().toString(36).substring(2, 9),
                timestamp: new Date().toLocaleTimeString('vi-VN'),
                level: 'success',
                message: `✓ [THỬ LẠI THÀNH CÔNG] Đã lấy thành công ${monthInvoices.length} hóa đơn của ${chunk.label} sau khi tự động kết nối lại!`
              }
            ]);
            return;
          }
        }
        const errMsg = 'Phiên làm việc Cổng Thuế cần xác thực Captcha';
        setSyncState(prev => ({
          ...prev,
          chunks: prev.chunks.map((c, idx) => idx === chunkIndex ? { ...c, status: 'failed' as const, errorMessage: errMsg } : c)
        }));
      } else {
        const errMsg = queryRes.message || 'Lỗi kết nối Cổng Thuế';
        setSyncState(prev => ({
          ...prev,
          chunks: prev.chunks.map((c, idx) => idx === chunkIndex ? { ...c, status: 'failed' as const, errorMessage: errMsg } : c)
        }));
      }
    } catch (err: any) {
      setSyncState(prev => ({
        ...prev,
        chunks: prev.chunks.map((c, idx) => idx === chunkIndex ? { ...c, status: 'failed' as const, errorMessage: err.message } : c)
      }));
    }
  };

  const handlePauseSync = () => {
    isSyncPausedRef.current = true;
    setSyncState(prev => ({ ...prev, isPaused: true }));
  };

  const handleResumeSync = () => {
    isSyncPausedRef.current = false;
    setSyncState(prev => ({ ...prev, isPaused: false }));
  };

  // Run Crawler / Query real invoices from GDT
  const handleRunCrawler = async (credentials?: CrawlerCredentials, requestedType?: 'purchase' | 'sold' | 'both') => {
    // Sidebar supplies the explicit submit-time selection, not stale React state.
    const queryInvoiceType = requestedType ?? credentials?.invoiceType ?? filters.invoiceType;
    const queryFromDate = credentials?.fromDate ?? filters.fromDate;
    const queryToDate = credentials?.toDate ?? filters.toDate;
    const includeElectronicInvoices = account.includeElectronicInvoices ?? true;
    const includePosInvoices = account.includePosInvoices ?? true;
    if (!includeElectronicInvoices && !includePosInvoices) {
      toast.warning('Vui lòng chọn ít nhất một loại hóa đơn để tra cứu.', 'Chưa chọn loại hóa đơn');
      return { success: false, error: 'Chưa chọn loại hóa đơn' };
    }

    setIsRefreshing(true);
    if (consoleCollapseTimeoutRef.current) {
      clearTimeout(consoleCollapseTimeoutRef.current);
    }
    // Mở rộng console để người dùng theo dõi nhật ký thời gian thực
    setIsConsoleCollapsed(false);
    // The requested report's rows are cleared below after checking query scope.
    setSelectedInvoices([]);
    setDataSourceType('live_gdt');
    try { localStorage.removeItem('gdt_saved_invoices'); } catch {}
    const mst = credentials?.taxCode?.trim() || account.taxCode?.trim() || '';
    const pwd = credentials?.password?.trim() || account.password?.trim() || '';
    const queryScope = `${mst}|${queryFromDate}|${queryToDate}`;
    if (queryScopeRef.current !== queryScope) {
      queryScopeRef.current = queryScope;
      queriedReportScopesRef.current.clear();
      setInvoices([]);
    } else {
      setInvoices(prev => queryInvoiceType === 'both'
        ? []
        : prev.filter(inv => inv.loaiHdon !== queryInvoiceType));
    }

    if (!mst) {
      toast.warning('Vui lòng nhập Mã số thuế để tra cứu.', 'Thiếu Mã Số Thuế');
      setIsRefreshing(false);
      return { success: false, error: 'Chưa có Mã số thuế' };
    }

    // Step 1: Check if we need to authenticate with GDT
    const hasCaptcha = Boolean(credentials?.captchaCode?.trim());
    let activeToken = gdtSession?.token || '';
    let activeCookie = gdtSession?.cookieHeader || '';
    // localStorage may still say "connected" after sessionStorage was cleared.
    // Never query GDT with an empty or stale local session.
    const needLogin = !account.isRealGDT || !activeToken.trim() || (credentials && credentials.taxCode !== account.taxCode) || hasCaptcha;

    if (needLogin) {
      const attemptLabel = credentials?.attemptNumber && credentials.attemptNumber > 1
        ? ` (lần ${credentials.attemptNumber})`
        : '';
      const codeLabel = credentials?.captchaCode ? ` với mã "${credentials.captchaCode}"` : '';

      setConsoleLogs(prev => [
        ...prev,
        {
          id: Math.random().toString(36).substring(2, 9),
          timestamp: new Date().toLocaleTimeString('vi-VN'),
          level: 'step',
          message: `[XÁC THỰC CỔNG THUẾ] Đang gửi thông tin đăng nhập cho MST ${mst}${codeLabel}${attemptLabel}...`
        }
      ]);

      try {
        const loginResult = await executeGdtLogin({
          taxCode: mst,
          password: pwd,
          captchaKey: credentials?.captchaKey,
          captchaCode: credentials?.captchaCode,
          captchaCookie: credentials?.captchaCookie,
          vietnamProxy: credentials?.vietnamProxy || account.vietnamProxy,
          customApiKey: credentials?.customApiKey || account.customApiKey
        });

        if (!loginResult.success || !loginResult.token) {
          const errMsg = loginResult.error || 'Xác thực thất bại từ Cổng Tổng cục Thuế. Vui lòng kiểm tra lại MST, Mật khẩu hoặc Captcha.';
          
          if (loginResult.isWafBlocked) {
            setConsoleLogs(prev => [
              ...prev,
              {
                id: Math.random().toString(36).substring(2, 9),
                timestamp: new Date().toLocaleTimeString('vi-VN'),
                level: 'error',
                message: `[CỔNG THUẾ TỪ CHỐI IP 403] Tường lửa Cổng Thuế phát hiện kết nối từ IP đám mây. Vui lòng thử lại sau giây lát.`
              }
            ]);
            setIsRefreshing(false);
            return { success: false, error: errMsg, isWafBlocked: true };
          }

          if (loginResult.needManualCaptcha) {
            setConsoleLogs(prev => [
              ...prev,
              {
                id: Math.random().toString(36).substring(2, 9),
                timestamp: new Date().toLocaleTimeString('vi-VN'),
                level: 'warning',
                message: `⚠️ [XÁC THỰC CỔNG THUẾ] Cổng Thuế từ chối mã Captcha "${credentials?.captchaCode || ''}". Đang tự động tải ảnh mới và nhận diện lại...`
              }
            ]);
            return { success: false, error: errMsg, needManualCaptcha: true };
          }

          setConsoleLogs(prev => [
            ...prev,
            {
              id: Math.random().toString(36).substring(2, 9),
              timestamp: new Date().toLocaleTimeString('vi-VN'),
              level: 'error',
              message: `[KẾT NỐI THẤT BẠI] ${errMsg}`
            }
          ]);
          setIsRefreshing(false);
          return { success: false, error: errMsg };
        }

        // Login success!
        activeToken = loginResult.token;
        activeCookie = loginResult.cookieHeader || '';
        const newSession = { token: activeToken, cookieHeader: activeCookie };
        setGdtSession(newSession);
        try {
          sessionStorage.setItem('gdt_session_tokens', JSON.stringify(newSession));
        } catch {}

        setAccount(prev => ({
          ...prev,
          taxCode: mst,
          password: pwd,
          isRealGDT: true,
          taxpayerName: loginResult.taxpayerName || prev.taxpayerName,
          address: loginResult.address || prev.address
        }));

        // Đã kết nối thành công với Cổng Tổng cục Thuế: tự động ẩn menu bên trái để mở rộng không gian nhìn gọn màn hình
        collapseLeftMenu();

        const sourceNotice = loginResult.source === 'direct_browser' ? ' (kết nối trực tiếp)' : '';

        setConsoleLogs(prev => [
          ...prev,
          {
            id: Math.random().toString(36).substring(2, 9),
            timestamp: new Date().toLocaleTimeString('vi-VN'),
            level: 'success',
            message: `[ĐĂNG NHẬP THÀNH CÔNG] Đã xác thực thành công với Cổng Tổng cục Thuế cho MST ${mst} (${loginResult.taxpayerName || mst})${sourceNotice}.`
          }
        ]);
      } catch (authErr: any) {
        setConsoleLogs(prev => [
          ...prev,
          {
            id: Math.random().toString(36).substring(2, 9),
            timestamp: new Date().toLocaleTimeString('vi-VN'),
            level: 'error',
            message: `[LỖI KẾT NỐI MẠNG] Không thể kết nối tới máy chủ Tổng cục Thuế: ${authErr.message}`
          }
        ]);
        setIsRefreshing(false);
        return { success: false, error: `Lỗi kết nối: ${authErr.message}` };
      }
    }

    // Preserve the other report type within the same MST and date range.
    setSelectedInvoices([]);
    setDataSourceType('live_gdt');

    // Step 2: Check if multi-month range is requested (> 1 month)
    if (isMultiMonthRange(queryFromDate, queryToDate)) {
      const multiResult = await runMultiMonthQuery(activeToken, activeCookie, mst, includeElectronicInvoices, includePosInvoices, queryInvoiceType, queryFromDate, queryToDate);
      if (multiResult.success && queryScopeRef.current === queryScope && !isSyncCancelledRef.current) {
        if (queryInvoiceType === 'both') {
          queriedReportScopesRef.current.add(`${queryScope}|purchase`);
          queriedReportScopesRef.current.add(`${queryScope}|sold`);
        } else queriedReportScopesRef.current.add(`${queryScope}|${queryInvoiceType}`);
      }
      return multiResult;
    }

    // Step 3: Single-month Query from GDT
    setConsoleLogs(prev => [
      ...prev,
      {
        id: Math.random().toString(36).substring(2, 9),
        timestamp: new Date().toLocaleTimeString('vi-VN'),
        level: 'step',
        message: `[KẾT NỐI TỔNG CỤC THUẾ] Bắt đầu tra cứu ${queryInvoiceType === 'sold' ? 'HÓA ĐƠN BÁN RA' : queryInvoiceType === 'both' ? 'HÓA ĐƠN MUA VÀO & BÁN RA' : 'HÓA ĐƠN MUA VÀO'} (${[
          includeElectronicInvoices ? 'hóa đơn điện tử' : '',
          includePosInvoices ? 'hóa đơn máy tính tiền' : ''
        ].filter(Boolean).join(' và ')}) cho MST ${mst} (Kỳ: ${filters.fromDate} -> ${filters.toDate})...`
      }
    ]);

    try {
      const queryRes: QueryInvoicesResult = includeElectronicInvoices ? await executeReportInvoiceQuery({
        fromDate: queryFromDate,
        toDate: queryToDate,
        invoiceType: queryInvoiceType,
        size: 50,
        token: activeToken,
        cookieHeader: activeCookie,
        includePos: false,
        posOnly: false
      }, (type, fetched) => {
        if (queryScopeRef.current !== queryScope) return;
        // Publish each successful direction immediately instead of waiting
        // for both requests. This also protects successful partial results.
        setInvoices(prev => {
          const map = new Map<string, GDTInvoice>();
          prev.filter(inv => inv.loaiHdon !== type)
            .forEach(inv => map.set(`${inv.loaiHdon}|${inv.id}`, inv));
          fetched.forEach(inv => map.set(`${inv.loaiHdon}|${inv.id}`, inv));
          return [...map.values()];
        });
        queriedReportScopesRef.current.add(`${queryScope}|${type}`);
        setHasSearched(true);
        setConsoleLogs(prev => [...prev, {
          id: Math.random().toString(36).substring(2, 9),
          timestamp: new Date().toLocaleTimeString('vi-VN'),
          level: 'success',
          message: `[CẢ HAI - ${type === 'sold' ? 'BÁN RA' : 'MUA VÀO'}] Hoàn tất lượt riêng: ${fetched.length} hóa đơn.`
        }]);
      }) : { success: true, invoices: [] as GDTInvoice[] };

      if (queryRes.success && Array.isArray(queryRes.invoices)) {
        setConsoleLogs(prev => [...prev, {
          id: Math.random().toString(36).substring(2, 9),
          timestamp: new Date().toLocaleTimeString('vi-VN'),
          level: queryRes.invoices.length > 0 ? 'success' : 'warning',
          message: `[KẾT QUẢ API ${queryInvoiceType.toUpperCase()}] Tổng ${queryRes.invoices.length} hóa đơn (${queryRes.invoices.filter(inv => inv.loaiHdon === 'purchase').length} mua vào, ${queryRes.invoices.filter(inv => inv.loaiHdon === 'sold').length} bán ra).`
        }]);
        // Tự động ẩn menu bên trái để gọn màn hình
        collapseLeftMenu();
        setInvoices(prev => {
          const otherTypes = queryInvoiceType === 'both' ? [] : prev.filter(inv => inv.loaiHdon !== queryInvoiceType);
          const merged = new Map<string, GDTInvoice>();
          [...otherTypes, ...queryRes.invoices].forEach(inv => merged.set(`${inv.loaiHdon}|${inv.id}`, inv));
          return Array.from(merged.values());
        });
        setHasSearched(true);
        if (queryScopeRef.current === queryScope) {
          if (queryInvoiceType === 'both') {
            queriedReportScopesRef.current.add(`${queryScope}|purchase`);
            queriedReportScopesRef.current.add(`${queryScope}|sold`);
          } else queriedReportScopesRef.current.add(`${queryScope}|${queryInvoiceType}`);
        }
        setSelectedInvoices([]);
        setDataSourceType('live_gdt');
        enqueueInvoicesForEnrichment(queryRes.invoices, activeToken, activeCookie);
        if (includePosInvoices) {
          const posResult = await runPosPhase(activeToken, activeCookie, queryInvoiceType, queryFromDate, queryToDate);
          setConsoleLogs(prev => [...prev, {
            id: Math.random().toString(36).substring(2, 9),
            timestamp: new Date().toLocaleTimeString('vi-VN'),
            level: 'success',
            message: `Đã hoàn tất pha hóa đơn máy tính tiền: nhận thêm ${posResult.total} hóa đơn (${posResult.failed} đợt lỗi).`
          }]);
        }
        const sourceNotice = queryRes.source === 'direct_browser' ? ' (kết nối trực tiếp)' : '';
        if (includeElectronicInvoices) {
          setConsoleLogs(prev => [
            ...prev,
            {
              id: Math.random().toString(36).substring(2, 9),
              timestamp: new Date().toLocaleTimeString('vi-VN'),
              level: 'success',
              message: `[CỔNG THUẾ TRỰC TIẾP] Đã lấy thành công ${queryRes.invoices.length} hóa đơn thực tế từ hoadondientu.gdt.gov.vn${sourceNotice}!`
            }
          ]);
        }
        // Tự động thu gọn thanh LIVE SELENIUM CONSOLE xuống dưới sau khi chạy kết xuất thành công dữ liệu
        autoCollapseConsole(1200);
        return { success: true };
      } else if (queryRes.status === 403) {
        setHasSearched(true);
        setConsoleLogs(prev => [
          ...prev,
          {
            id: Math.random().toString(36).substring(2, 9),
            timestamp: new Date().toLocaleTimeString('vi-VN'),
            level: 'warning',
            message: `[CỔNG THUẾ CHẶN IP 403] ${queryRes.message || 'Cổng Thuế chặn IP Cloud. Phiên đăng nhập của bạn vẫn còn hiệu lực.'}`
          }
        ]);
        return { success: false, error: queryRes.message };
      } else if (queryRes.status === 401) {
        const relogin = await reloginGdtSession('Phiên tra cứu Cổng Thuế đã hết hạn');
        if (relogin.success && relogin.token) {
          activeToken = relogin.token;
          activeCookie = relogin.cookieHeader || activeCookie;
          // Tự động thử lại tra cứu với phiên kết nối mới
          const retryRes: QueryInvoicesResult = includeElectronicInvoices ? await executeReportInvoiceQuery({
            fromDate: queryFromDate,
            toDate: queryToDate,
            invoiceType: queryInvoiceType,
            size: 50,
            token: activeToken,
            cookieHeader: activeCookie,
            includePos: false,
            posOnly: false
          }) : { success: true, invoices: [] as GDTInvoice[] };

          if (retryRes.success && Array.isArray(retryRes.invoices)) {
            collapseLeftMenu();
            setInvoices(prev => {
              const otherTypes = queryInvoiceType === 'both' ? [] : prev.filter(inv => inv.loaiHdon !== queryInvoiceType);
              const merged = new Map<string, GDTInvoice>();
              [...otherTypes, ...retryRes.invoices].forEach(inv => merged.set(`${inv.loaiHdon}|${inv.id}`, inv));
              return Array.from(merged.values());
            });
            setHasSearched(true);
            if (queryScopeRef.current === queryScope) {
              if (queryInvoiceType === 'both') {
                queriedReportScopesRef.current.add(`${queryScope}|purchase`);
                queriedReportScopesRef.current.add(`${queryScope}|sold`);
              } else queriedReportScopesRef.current.add(`${queryScope}|${queryInvoiceType}`);
            }
            setSelectedInvoices([]);
            setDataSourceType('live_gdt');
            enqueueInvoicesForEnrichment(retryRes.invoices, activeToken, activeCookie);
            if (includePosInvoices) {
              const posResult = await runPosPhase(activeToken, activeCookie, queryInvoiceType, queryFromDate, queryToDate);
              setConsoleLogs(prev => [...prev, {
                id: Math.random().toString(36).substring(2, 9),
                timestamp: new Date().toLocaleTimeString('vi-VN'),
                level: 'success',
                message: `Đã hoàn tất pha hóa đơn máy tính tiền: nhận thêm ${posResult.total} hóa đơn (${posResult.failed} đợt lỗi).`
              }]);
            }
            if (includeElectronicInvoices) {
              setConsoleLogs(prev => [
                ...prev,
                {
                  id: Math.random().toString(36).substring(2, 9),
                  timestamp: new Date().toLocaleTimeString('vi-VN'),
                  level: 'success',
                  message: `[CỔNG THUẾ TRỰC TIẾP] Đã lấy thành công ${retryRes.invoices.length} hóa đơn thực tế sau khi tự động đăng nhập lại!`
                }
              ]);
            }
            autoCollapseConsole(1200);
            return { success: true };
          }
        }

        setHasSearched(true);
        setConsoleLogs(prev => [
          ...prev,
          {
            id: Math.random().toString(36).substring(2, 9),
            timestamp: new Date().toLocaleTimeString('vi-VN'),
            level: 'warning',
            message: `[YÊU CẦU XÁC THỰC LẠI] ${queryRes.message || 'Phiên làm việc cần làm mới mã Captcha.'}`
          }
        ]);
        return { success: false, error: queryRes.message };
      } else {
        setHasSearched(true);
        setConsoleLogs(prev => [
          ...prev,
          {
            id: Math.random().toString(36).substring(2, 9),
            timestamp: new Date().toLocaleTimeString('vi-VN'),
            level: 'error',
            message: `[TRA CỨU CHƯA ĐẦY ĐỦ] ${queryRes.message || 'Không thể lấy dữ liệu từ Cổng Thuế'}. Đã giữ các hóa đơn tải thành công.`
          }
        ]);
        return { success: false, error: queryRes.message };
      }
    } catch (err: any) {
      console.error('Error querying GDT invoices:', err);
      setHasSearched(true);
      setConsoleLogs(prev => [
        ...prev,
        {
          id: Math.random().toString(36).substring(2, 9),
          timestamp: new Date().toLocaleTimeString('vi-VN'),
          level: 'error',
          message: `[LỖI KẾT NỐI] ${err.message}`
        }
      ]);
      return { success: false, error: err.message };
    } finally {
      setIsRefreshing(false);
    }
  };

  // Chuyển tab báo cáo (Mua vào / Bán ra): Chỉ chuyển chế độ hiển thị xem dữ liệu, không tự động tải lại
  const selectReportTab = (type: 'purchase' | 'sold') => {
    setActiveReportTab(type);
    // Khi đang ở chế độ xem 'both', giữ nguyên để lọc hiển thị theo tab; nếu không thì cập nhật invoiceType
    setFilters(prev => prev.invoiceType === 'both'
      ? prev
      : ({ ...prev, invoiceType: type }));
  };

  // Handle Import XML/ZIP
  const handleImportXmlSuccess = (imported: GDTInvoice[]) => {
    if (imported.length === 0) return;

    // Find min and max date among imported invoices to adjust filter if needed
    const dates = imported.map(i => i.tdlap.substring(0, 10)).sort();
    const minDate = dates[0];
    const maxDate = dates[dates.length - 1];

    if (minDate && maxDate) {
      if (minDate < filters.fromDate || maxDate > filters.toDate) {
        setFilters(prev => ({
          ...prev,
          fromDate: minDate < prev.fromDate ? minDate : prev.fromDate,
          toDate: maxDate > prev.toDate ? maxDate : prev.toDate,
          invoiceType: 'purchase'
        }));
      }
    }

    setDataSourceType('imported_xml');
    setHasSearched(true);
    autoCollapseConsole(1200);
    setInvoices(prev => {
      const existingIds = new Set(prev.map(i => i.id));
      const filteredNew = imported.filter(i => !existingIds.has(i.id));
      return [...filteredNew, ...prev];
    });

    setConsoleLogs(prev => [
      ...prev,
      {
        id: Math.random().toString(36).substring(2, 9),
        timestamp: new Date().toLocaleTimeString('vi-VN'),
        level: 'success',
        message: `Đã nạp thành công ${imported.length} hóa đơn XML thực tế từ Cổng Tổng cục Thuế vào hệ thống!`
      }
    ]);
  };

  // Reset Filters - Mặc định năm hiện tại
  const handleResetFilters = () => {
    const currentYear = new Date().getFullYear();
    setFilters({
      invoiceType: 'purchase',
      fromDate: `${currentYear}-01-01`,
      toDate: `${currentYear}-12-31`,
      status: 'all',
      cqtCodeStatus: 'all',
      sellerTaxCode: '',
      buyerTaxCode: '',
      searchKeyword: '',
      taxRateFilter: 'all',
      riskFilter: 'all'
    });
    setSelectedInvoices([]);
    setConsoleLogs(prev => [
      ...prev,
      {
        id: Math.random().toString(36).substring(2, 9),
        timestamp: new Date().toLocaleTimeString('vi-VN'),
        level: 'info',
        message: `Đã đặt lại các điều kiện lọc về mặc định năm hiện tại (${currentYear}).`
      }
    ]);
  };

  // Handle Save Account Config
  const handleSaveAccountConfig = (newConfig: GDTAccountConfig) => {
    setAccount(newConfig);
    if (newConfig.isRealGDT) {
      setDataSourceType('live_gdt');
    }
    handleRunCrawler();
  };

  // Handle Logout (Đăng xuất tài khoản hệ thống Supabase)
  const handleLogout = async () => {
    if (confirm('Bạn có chắc muốn đăng xuất tài khoản hệ thống không?')) {
      try {
        await fetch('/api/gdt/logout', { method: 'POST' }).catch(() => {});
      } catch {}

      await logoutSupabase();
      setCurrentUser(null);
      sessionStorage.removeItem('gdt_session_tokens');
      setInvoices([]);
      setSelectedInvoices([]);
      setHasSearched(false);
    }
  };

  // Yêu cầu đăng nhập bằng tài khoản lưu thông tin ở Supabase khi bắt đầu mở app
  // Sau khi đăng nhập thành công mới chuyển đến giao diện tra cứu
  if (checkingAccount) return <div className="p-8 text-center">Đang kiểm tra tài khoản...</div>;
  if (!currentUser) {
    return <LoginScreen onLoginSuccess={(user) => setCurrentUser(user)} />;
  }

  const accountDaysLeft = currentUser.expiresAt ? Math.max(0, Math.ceil((Date.parse(currentUser.expiresAt)-Date.now())/86400000)) : null;

  // Compact layout for the embedded PMKT purchase lookup only.
  // The standalone invoice downloader retains its full navigation and tax summary.
  const embeddedPurchaseMode = window.parent !== window
    && new URLSearchParams(window.location.search).get('pmkt') === 'purchase';

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-[#f3f4f6] text-[#1f2937]">
      {/* 1. Left Sidebar (High Density Dark Theme) */}
      {!isSidebarCollapsed && (
        <div className="hidden lg:block h-full shrink-0">
          <Sidebar
            account={account}
            filters={filters}
            onFilterChange={setFilters}
            onUpdateAccount={setAccount}
            onRunCrawler={handleRunCrawler}
            isLoading={isRefreshing}
            onOpenConfigModal={() => setIsConfigModalOpen(true)}
            onCollapseSidebar={collapseLeftMenu}
          />
        </div>
      )}

      {/* Mobile Drawer Sidebar */}
      {isMobileSidebarOpen && (
        <div className="lg:hidden fixed inset-0 z-50 flex">
          <div 
            className="fixed inset-0 bg-black/60 backdrop-blur-2xs"
            onClick={() => setIsMobileSidebarOpen(false)}
          ></div>
          <div className="relative z-50 w-80 h-full">
            <Sidebar
              account={account}
              filters={filters}
              onFilterChange={setFilters}
              onUpdateAccount={setAccount}
              onRunCrawler={async (credentials) => {
                const res = await handleRunCrawler(credentials);
                if (res && res.success) {
                  setIsMobileSidebarOpen(false);
                }
                return res;
              }}
              isLoading={isRefreshing}
              onOpenConfigModal={() => {
                setIsConfigModalOpen(true);
                setIsMobileSidebarOpen(false);
              }}
              onCollapseSidebar={collapseLeftMenu}
              onCloseMobileSidebar={() => setIsMobileSidebarOpen(false)}
            />
          </div>
        </div>
      )}

      {/* 2. Main Content Area */}
      <div className="flex-1 flex flex-col h-full min-w-0 overflow-hidden">
        {/* Top Header (standalone downloader only) */}
        {!embeddedPurchaseMode && <Header
          account={account}
          selectedInvoices={selectedInvoices}
          totalInvoicesCount={filteredInvoices.length}
          dataSourceType={dataSourceType}
          onOpenConfig={() => setIsConfigModalOpen(true)}
          onOpenBatchDownload={() => setIsBatchDownloadModalOpen(true)}
          onExportExcel={() => handleExportExcel(invoices)}
          onRefreshData={handleRunCrawler}
          isRefreshing={isRefreshing}
          onLogout={handleLogout}
          currentUser={currentUser}
          onOpenUserManagement={currentUser.role === 'admin' ? () => setIsUserManagementOpen(true) : undefined}
          isSidebarCollapsed={isSidebarCollapsed}
          onToggleSidebar={handleToggleSidebar}
          activeReportTab={activeReportTab}
        />}

        {!embeddedPurchaseMode && accountDaysLeft !== null && accountDaysLeft <= 7 && <div role="status" className="shrink-0 bg-amber-50 border-b border-amber-200 px-4 py-2 text-xs text-amber-900">Tài khoản còn {accountDaysLeft} ngày sử dụng. Vui lòng liên hệ quản trị viên để gia hạn.</div>}
        {/* Thanh chuyển đổi Báo cáo: Bảng kê mua vào | Bảng kê bán ra | Tờ khai thuế GTGT */}
        {!embeddedPurchaseMode && <div className="bg-white border-b border-slate-200 px-4 sm:px-6 py-2 flex items-center justify-between gap-3 shrink-0 shadow-2xs">
          <div className="flex items-center gap-2 overflow-x-auto no-scrollbar py-0.5">
            {/* Tab 1: Bảng kê mua vào (Mẫu 01-2/GTGT) */}
            <button
              type="button"
              onClick={() => {
                selectReportTab('purchase');
              }}
              className={`inline-flex items-center gap-2 px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer whitespace-nowrap shadow-2xs ${
                activeReportTab === 'purchase'
                  ? 'bg-blue-600 text-white shadow-blue-500/20'
                  : 'bg-slate-100 text-slate-700 hover:bg-slate-200/80 hover:text-slate-900 border border-slate-200/70'
              }`}
            >
              <ArrowDownLeft className={`w-3.5 h-3.5 ${activeReportTab === 'purchase' ? 'text-white' : 'text-blue-600'}`} />
              <span>Bảng kê mua vào (Mẫu 01-2/GTGT)</span>
              <span className={`text-[11px] font-mono font-bold px-1.5 py-0.2 rounded ${
                activeReportTab === 'purchase' ? 'bg-blue-700/60 text-white' : 'bg-slate-200 text-slate-700'
              }`}>
                {invoices.filter(i => i.loaiHdon === 'purchase').length}
              </span>
            </button>

            {/* Tab 2: Bảng kê bán ra (Mẫu 01-1/GTGT) */}
            <button
              type="button"
              onClick={() => {
                selectReportTab('sold');
              }}
              className={`inline-flex items-center gap-2 px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer whitespace-nowrap shadow-2xs ${
                activeReportTab === 'sold'
                  ? 'bg-emerald-600 text-white shadow-emerald-500/20'
                  : 'bg-slate-100 text-slate-700 hover:bg-slate-200/80 hover:text-slate-900 border border-slate-200/70'
              }`}
            >
              <ArrowUpRight className={`w-3.5 h-3.5 ${activeReportTab === 'sold' ? 'text-white' : 'text-emerald-600'}`} />
              <span>Bảng kê bán ra (Mẫu 01-1/GTGT)</span>
              <span className={`text-[11px] font-mono font-bold px-1.5 py-0.2 rounded ${
                activeReportTab === 'sold' ? 'bg-emerald-700/60 text-white' : 'bg-slate-200 text-slate-700'
              }`}>
                {invoices.filter(i => i.loaiHdon === 'sold').length}
              </span>
            </button>

            {/* Tab 3: Tờ khai thuế GTGT (Mẫu 01/GTGT) */}
            <button
              type="button"
              onClick={() => {
                setActiveReportTab('declaration');
              }}
              className={`inline-flex items-center gap-2 px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer whitespace-nowrap shadow-2xs ${
                activeReportTab === 'declaration'
                  ? 'bg-indigo-600 text-white shadow-indigo-500/20'
                  : 'bg-slate-100 text-slate-700 hover:bg-slate-200/80 hover:text-slate-900 border border-slate-200/70'
              }`}
            >
              <FileText className={`w-3.5 h-3.5 ${activeReportTab === 'declaration' ? 'text-white' : 'text-indigo-600'}`} />
              <span>Tờ khai thuế (Mẫu 01/GTGT)</span>
              <span className={`text-[10px] font-mono font-bold px-1.5 py-0.2 rounded uppercase ${
                activeReportTab === 'declaration' ? 'bg-indigo-700/60 text-white' : 'bg-indigo-100 text-indigo-700'
              }`}>
                TT 80/2021
              </span>
            </button>

            {/* Tab 4: Cảnh báo rủi ro hóa đơn & Hệ số K */}
            <button
              type="button"
              onClick={() => {
                setActiveReportTab('risk');
              }}
              className={`inline-flex items-center gap-2 px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer whitespace-nowrap shadow-2xs ${
                activeReportTab === 'risk'
                  ? 'bg-rose-600 text-white shadow-rose-500/20'
                  : 'bg-slate-100 text-slate-700 hover:bg-slate-200/80 hover:text-slate-900 border border-slate-200/70'
              }`}
            >
              <ShieldAlert className={`w-3.5 h-3.5 ${activeReportTab === 'risk' ? 'text-white' : 'text-rose-600'}`} />
              <span>Cảnh báo rủi ro HĐ</span>
              <span className={`text-[11px] font-mono font-bold px-1.5 py-0.2 rounded ${
                activeReportTab === 'risk'
                  ? 'bg-rose-700/70 text-white'
                  : riskSummary.highRiskCount > 0
                    ? 'bg-rose-100 text-rose-800'
                    : riskSummary.mediumRiskCount > 0
                      ? 'bg-amber-100 text-amber-800'
                      : 'bg-slate-200 text-slate-700'
              }`}>
                {riskSummary.highRiskCount + riskSummary.mediumRiskCount}
              </span>
            </button>
          </div>
        </div>}

        {/* Nội dung tương ứng theo Tab */}
        {activeReportTab === 'declaration' ? (
          <VatTaxDeclarationView
            onOpenConfig={() => setIsConfigModalOpen(true)}
            invoices={invoices}
            account={account}
            filters={filters}
            onSwitchToPurchase={() => {
              selectReportTab('purchase');
            }}
            onSwitchToSold={() => {
              selectReportTab('sold');
            }}
            onUpdateAccount={setAccount}
          />
        ) : activeReportTab === 'risk' ? (
          <InvoiceRiskView
            invoices={invoices}
            account={account}
            riskSummary={riskSummary}
            watchlist={watchlist}
            onUpdateWatchlist={setWatchlist}
            taxpayerStatuses={taxpayerStatuses}
            onUpdateTaxpayerStatuses={setTaxpayerStatuses}
            riskConfig={riskConfig}
            onUpdateRiskConfig={setRiskConfig}
            onViewInvoice={(inv) => setSelectedInvoiceForDetail(inv)}
            onQuickSyncPeriod={() => handleRunCrawler(undefined, 'both')}
          />
        ) : (
          <>
            <PmktPurchaseTransfer selected={selectedInvoices} invoices={invoices} resolveXml={async invoice=>{if(!gdtSession?.token)throw Error('Phiên Cổng Thuế chưa có hoặc đã hết hạn. Đăng nhập lại để tải XML.');const enriched=await executeGdtInvoiceDetail(invoice,gdtSession.token,gdtSession.cookieHeader);if(!enriched?.rawXml)throw Error('Cổng Thuế chưa trả XML gốc. Kiểm tra phiên đăng nhập và thử lại.');setInvoices(prev=>prev.map(i=>i.id===invoice.id?{...i,...enriched}:i));return enriched.rawXml;}}/>
            {/* Stats Bar (standalone downloader only) */}
            {!embeddedPurchaseMode && <TaxSummaryDashboard invoices={filteredInvoices} invoiceType={filters.invoiceType} />}

            {/* Search & Filter Bar */}
            <SearchFilterBar
              filters={filters}
              onFilterChange={setFilters}
              onResetFilters={handleResetFilters}
              totalFilteredCount={filteredInvoices.length}
            />

            {/* Background Item & Service Enrichment Indicator */}
            {enrichStatus.isEnriching && (
              <div className="bg-emerald-50 border-y border-emerald-200 px-4 py-2 flex items-center justify-between text-xs text-emerald-900 shadow-2xs">
                <div className="flex items-center gap-2.5">
                  <RefreshCw className="w-4 h-4 animate-spin text-emerald-600 shrink-0" />
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-semibold text-emerald-950">
                      Đang tự động lấy tên hàng hóa, dịch vụ và XML từ Tổng cục Thuế:
                    </span>
                    <span className="bg-emerald-200/90 text-emerald-900 px-2 py-0.5 rounded text-[11px] font-bold font-mono">
                      {enrichStatus.completed} / {enrichStatus.total} hóa đơn
                    </span>
                    {enrichStatus.currentInvoice && (
                      <span className="text-emerald-700 text-[11px] font-mono">
                        ({enrichStatus.currentInvoice})
                      </span>
                    )}
                  </div>
                </div>
                <div className="text-[11px] text-emerald-700 hidden md:block">
                  (Dữ liệu cập nhật trực tiếp vào danh sách và xuất Excel chuẩn)
                </div>
              </div>
            )}

            {/* High Density Scrollable Data Grid Container */}
            <div className="flex-1 overflow-y-auto bg-[#f9fafb]">
              <InvoiceTable
                invoices={filteredInvoices}
                selectedInvoices={selectedInvoices}
                invoiceType={filters.invoiceType === 'both' ? (activeReportTab === 'sold' ? 'sold' : 'purchase') : filters.invoiceType}
                onToggleSelect={handleToggleSelect}
                onToggleSelectAll={handleToggleSelectAll}
                onViewDetail={(inv) => setSelectedInvoiceForDetail(inv)}
                onDownloadXml={handleDownloadXml}
                onDownloadPdf={handleDownloadPdf}
                onBatchDownloadSelected={() => setIsBatchDownloadModalOpen(true)}
                onExportExcelSelected={() => handleExportExcel(selectedInvoices)}
                onQuickSyncPeriod={() => handleRunCrawler(undefined, activeReportTab === 'sold' ? 'sold' : 'purchase')}
                onQuickResetPeriod={handleResetFilters}
                currentDateRange={{ from: filters.fromDate, to: filters.toDate }}
                currentMst={account.taxCode}
                hasSearched={hasSearched}
                riskAssessments={riskSummary.assessmentsById}
              />
            </div>
          </>
        )}

        {/* Live Bottom Console Dock (Chỉ hiển thị tại Bảng kê mua vào / bán ra khi tra cứu) */}
        {activeReportTab !== 'declaration' && activeReportTab !== 'risk' && (
          <div className="app-console-dock print:hidden">
            <ConsoleDock
              logs={consoleLogs}
              isRunning={isRefreshing}
              onClearLogs={() => setConsoleLogs([])}
              onRunCrawler={handleRunCrawler}
              taxCode={account.taxCode}
              isCollapsed={isConsoleCollapsed}
              onToggleCollapse={handleToggleConsole}
            />
          </div>
        )}
      </div>

      {/* 3. Modals */}
      <PosCaptchaModal
        isOpen={Boolean(pendingPosCaptcha)}
        captchaImage={pendingPosCaptcha?.captcha.captchaImage || ''}
        rangeLabel={pendingPosCaptcha?.rangeLabel || ''}
        onCancel={() => {
          pendingPosCaptcha?.resolve(null);
          setPendingPosCaptcha(null);
        }}
        onSubmit={(code) => {
          pendingPosCaptcha?.resolve(code);
          setPendingPosCaptcha(null);
        }}
      />

      {/* Account Configuration Modal */}
      <AccountConfigModal
        isOpen={isConfigModalOpen}
        currentConfig={account}
        onSave={handleSaveAccountConfig}
        onClose={() => setIsConfigModalOpen(false)}
      />

      {/* Batch Download Modal */}
      <BatchDownloadModal
        isOpen={isBatchDownloadModalOpen}
        invoices={selectedInvoices.length > 0 ? selectedInvoices : filteredInvoices}
        allInvoices={invoices}
        account={account}
        filters={filters}
        onClose={() => setIsBatchDownloadModalOpen(false)}
      />

      {/* Invoice Detail & Visual Original PDF Modal */}
      {selectedInvoiceForDetail && (
        <InvoiceDetailModal
          invoice={selectedInvoiceForDetail}
          allInvoices={filteredInvoices}
          onSelectInvoice={(inv) => setSelectedInvoiceForDetail(inv)}
          onClose={() => setSelectedInvoiceForDetail(null)}
          onDownloadXml={handleDownloadXml}
          onUpdateInvoice={(enriched) => {
            setInvoices(prev => prev.map(inv => inv.id === enriched.id ? enriched : inv));
            // Chỉ cập nhật hóa đơn đang xem nếu modal vẫn đang mở đúng hóa đơn
            // đó - tránh việc dữ liệu tải về muộn (sau khi người dùng đã đóng
            // modal) vô tình mở lại modal.
            setSelectedInvoiceForDetail(prev => (prev && prev.id === enriched.id ? enriched : prev));
          }}
          token={gdtSession?.token}
          cookieHeader={gdtSession?.cookieHeader}
          riskAssessment={riskSummary.assessmentsById[selectedInvoiceForDetail.id]}
        />
      )}

      {/* Import Real XML / ZIP Modal */}
      <ImportXmlModal
        isOpen={isImportXmlModalOpen}
        onClose={() => setIsImportXmlModalOpen(false)}
        onImportSuccess={handleImportXmlSuccess}
        onViewInvoice={(inv) => {
          setSelectedInvoiceForDetail(inv);
        }}
      />

      {/* Multi-Month Sync Progress & Report Modal */}
      <MultiMonthSyncModal
        isOpen={isMultiMonthModalOpen}
        onClose={() => setIsMultiMonthModalOpen(false)}
        syncState={syncState}
        account={account}
        allInvoices={invoices}
        onPauseSync={handlePauseSync}
        onResumeSync={handleResumeSync}
        onRetryChunk={handleRetryChunk}
        onStartSync={() => handleRunCrawler()}
      />

      {/* Persistent Floating Progress Badge */}
      {showFloatingBadge && !isMultiMonthModalOpen && (
        <FloatingSyncBadge
          syncState={syncState}
          onOpenModal={() => setIsMultiMonthModalOpen(true)}
          onDismiss={() => setShowFloatingBadge(false)}
        />
      )}

      {/* Supabase User Management Modal (Admin) */}
      <UserManagementModal
        isOpen={isUserManagementOpen}
        onClose={() => setIsUserManagementOpen(false)}
        currentUser={currentUser}
      />
    </div>
  );
}
