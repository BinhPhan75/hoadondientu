import React, { useMemo, useRef, useState } from 'react';
import {
  ShieldAlert,
  AlertTriangle,
  CheckCircle2,
  Building2,
  Search,
  Upload,
  Plus,
  Trash2,
  FileSpreadsheet,
  RefreshCw,
  Eye,
  Info,
  SlidersHorizontal,
  X
} from 'lucide-react';
import { GDTAccountConfig, GDTInvoice } from '../types';
import {
  RiskAnalysisSummary,
  RiskConfig,
  TaxpayerStatusInfo,
  WatchlistEnterprise,
  exportRiskReportToExcel,
  getRootTaxCode,
  isPersonalIdTaxCode,
  isValidMstFormat,
  normalizeTaxCode,
  parseWatchlistExcelBuffer,
  parseWatchlistImportText
} from '../services/invoiceRiskEngine';
import { useNotification } from '../context/NotificationContext';

interface InvoiceRiskViewProps {
  invoices: GDTInvoice[];
  account: GDTAccountConfig;
  riskSummary: RiskAnalysisSummary;
  watchlist: WatchlistEnterprise[];
  onUpdateWatchlist: (next: WatchlistEnterprise[]) => void;
  taxpayerStatuses: Record<string, TaxpayerStatusInfo>;
  onUpdateTaxpayerStatuses: (next: Record<string, TaxpayerStatusInfo>) => void;
  riskConfig: RiskConfig;
  onUpdateRiskConfig: (next: RiskConfig) => void;
  onViewInvoice: (invoice: GDTInvoice) => void;
  onQuickSyncPeriod?: () => void;
}

type RiskTabFilter = 'flagged' | 'high' | 'medium' | 'k_coeff' | 'watchlist' | 'all' | 'safe';

export const InvoiceRiskView: React.FC<InvoiceRiskViewProps> = ({
  invoices,
  account,
  riskSummary,
  watchlist,
  onUpdateWatchlist,
  taxpayerStatuses,
  onUpdateTaxpayerStatuses,
  riskConfig,
  onUpdateRiskConfig,
  onViewInvoice,
  onQuickSyncPeriod
}) => {
  const { toast } = useNotification();
  const [activeFilter, setActiveFilter] = useState<RiskTabFilter>('flagged');
  const [searchTerm, setSearchTerm] = useState('');
  const [showWatchlistPanel, setShowWatchlistPanel] = useState(false);
  const [showAnalyticsPanel, setShowAnalyticsPanel] = useState(false);

  // Watchlist form states
  const [newMst, setNewMst] = useState('');
  const [newName, setNewName] = useState('');
  const [newReason, setNewReason] = useState('');
  const [bulkText, setBulkText] = useState('');
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Live MST check states
  const [isCheckingMst, setIsCheckingMst] = useState(false);
  const [checkProgress, setCheckProgress] = useState<{ done: number; total: number }>({ done: 0, total: 0 });
  const [singleCheckingMst, setSingleCheckingMst] = useState<string | null>(null);

  const formatMoney = (val: number) => new Intl.NumberFormat('vi-VN').format(Math.round(val)) + ' đ';
  const formatDate = (iso: string) => {
    const d = String(iso || '').substring(0, 10);
    const parts = d.split('-');
    return parts.length === 3 ? `${parts[2]}/${parts[1]}/${parts[0]}` : d;
  };

  // Filtered invoices based on risk tab and search term
  const filteredRows = useMemo(() => {
    const kw = searchTerm.trim().toLowerCase();
    return invoices
      .map(inv => ({
        invoice: inv,
        assessment: riskSummary.assessmentsById[inv.id] || {
          invoiceId: inv.id,
          level: 'safe' as const,
          score: 0,
          flags: []
        }
      }))
      .filter(({ assessment }) => {
        if (activeFilter === 'flagged') return assessment.flags.length > 0;
        if (activeFilter === 'high') return assessment.level === 'high';
        if (activeFilter === 'medium') return assessment.level === 'medium';
        if (activeFilter === 'k_coeff') {
          return assessment.flags.some(f => f.category === 'k_coefficient');
        }
        if (activeFilter === 'watchlist') {
          return assessment.flags.some(
            f => f.category === 'blacklist' || f.category === 'taxpayer_status'
          );
        }
        if (activeFilter === 'safe') return assessment.flags.length === 0;
        return true;
      })
      .filter(({ invoice, assessment }) => {
        if (!kw) return true;
        const partnerMst = (invoice.loaiHdon === 'sold' ? invoice.nmmst : invoice.nbmst || '').toLowerCase();
        const partnerName = (invoice.loaiHdon === 'sold' ? invoice.nmten : invoice.nbten || '').toLowerCase();
        const flagText = assessment.flags.map(f => `${f.title} ${f.detail}`).join(' ').toLowerCase();
        return (
          invoice.shdon.toLowerCase().includes(kw) ||
          invoice.khhdon.toLowerCase().includes(kw) ||
          partnerMst.includes(kw) ||
          partnerName.includes(kw) ||
          flagText.includes(kw)
        );
      })
      .sort((a, b) => b.assessment.score - a.assessment.score);
  }, [invoices, riskSummary, activeFilter, searchTerm]);

  // Batch check partner MST status via /api/risk/check-taxpayer
  const handleCheckPartnerTaxCodes = async (targetCodes?: string[]) => {
    const codes = (targetCodes && targetCodes.length > 0 ? targetCodes : riskSummary.allPartnerTaxCodes)
      .map(c => normalizeTaxCode(c))
      .filter(isValidMstFormat);

    const uniqueCodes = Array.from(new Set(codes));
    if (uniqueCodes.length === 0) {
      toast.warning('Không tìm thấy Mã số thuế đối tác hợp lệ trong danh sách hóa đơn hiện tại.', 'Chưa có MST');
      return;
    }

    setIsCheckingMst(true);
    setCheckProgress({ done: 0, total: uniqueCodes.length });
    const merged: Record<string, TaxpayerStatusInfo> = { ...taxpayerStatuses };
    let checked = 0;
    let riskyFound = 0;

    try {
      for (let i = 0; i < uniqueCodes.length; i += 20) {
        const chunk = uniqueCodes.slice(i, i + 20);
        const resp = await fetch('/api/risk/check-taxpayer', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ taxCodes: chunk })
        });
        const data = await resp.json().catch(() => ({}));
        if (resp.ok && data?.success && Array.isArray(data.results)) {
          for (const item of data.results as TaxpayerStatusInfo[]) {
            merged[normalizeTaxCode(item.taxCode)] = item;
            const root = getRootTaxCode(item.taxCode);
            if (root && root === normalizeTaxCode(item.taxCode)) {
              merged[root] = item;
            }
            if (item.category === 'risky') riskyFound += 1;
          }
        }
        checked += chunk.length;
        setCheckProgress({ done: checked, total: uniqueCodes.length });
      }
      onUpdateTaxpayerStatuses(merged);
      if (riskyFound > 0) {
        toast.warning(
          `Đã tra cứu ${uniqueCodes.length} MST đối tác. Phát hiện ${riskyFound} MST có trạng thái bất thường (ngừng hoạt động / đóng mã / giải thể).`,
          'Phát hiện MST rủi ro'
        );
      } else {
        toast.success(
          `Đã hoàn tất đối chiếu ${uniqueCodes.length} MST đối tác với CSDL doanh nghiệp.`,
          'Tra cứu MST hoàn tất'
        );
      }
    } catch (err: any) {
      toast.error(err?.message || 'Không thể tra cứu tình trạng MST đối tác lúc này.', 'Lỗi tra cứu MST');
    } finally {
      setIsCheckingMst(false);
    }
  };

  const handleCheckSingleMst = async (mst: string) => {
    const clean = normalizeTaxCode(mst);
    if (!isValidMstFormat(clean)) return;
    setSingleCheckingMst(clean);
    try {
      const resp = await fetch('/api/risk/check-taxpayer', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ taxCodes: [clean] })
      });
      const data = await resp.json().catch(() => ({}));
      if (resp.ok && data?.success && Array.isArray(data.results) && data.results[0]) {
        const item = data.results[0] as TaxpayerStatusInfo;
        onUpdateTaxpayerStatuses({
          ...taxpayerStatuses,
          [clean]: item
        });
        if (item.category === 'risky') {
          toast.warning(`MST ${clean}: ${item.statusText}`, 'Cảnh báo trạng thái MST');
        } else {
          toast.info(`MST ${clean}: ${item.statusText}`, 'Kết quả tra cứu MST');
        }
      }
    } catch {
      toast.error(`Không thể tra cứu MST ${clean}`, 'Lỗi kết nối');
    } finally {
      setSingleCheckingMst(null);
    }
  };

  // Watchlist handlers
  const handleAddSingleWatchlist = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = normalizeTaxCode(newMst);
    if (!isValidMstFormat(clean)) {
      toast.warning(
        'Vui lòng nhập MST đúng định dạng 10 số, 10-3 số hoặc CCCD 12 số (theo TT 86/2024/TT-BTC).',
        'MST không hợp lệ'
      );
      return;
    }
    const filtered = watchlist.filter(w => normalizeTaxCode(w.taxCode) !== clean);
    const next: WatchlistEnterprise[] = [
      {
        taxCode: clean,
        name: newName.trim(),
        reason: newReason.trim() || 'Cảnh báo thủ công doanh nghiệp rủi ro',
        source: 'Danh sách nội bộ',
        addedAt: new Date().toISOString()
      },
      ...filtered
    ];
    onUpdateWatchlist(next);
    setNewMst('');
    setNewName('');
    setNewReason('');
    toast.success(`Đã thêm MST ${clean} vào danh sách cảnh báo.`, 'Đã lưu DN rủi ro');
  };

  const handleBulkPasteImport = () => {
    const parsed = parseWatchlistImportText(bulkText, 'Dán từ bảng kê / Công văn CQT');
    if (parsed.length === 0) {
      toast.warning(
        'Không tìm thấy MST hợp lệ (10 số, 10-3 số hoặc CCCD 12 số) trong nội dung vừa dán.',
        'Không có MST'
      );
      return;
    }
    const existingMap = new Map(watchlist.map(w => [normalizeTaxCode(w.taxCode), w]));
    for (const item of parsed) {
      existingMap.set(normalizeTaxCode(item.taxCode), item);
    }
    onUpdateWatchlist(Array.from(existingMap.values()));
    setBulkText('');
    toast.success(`Đã nhập ${parsed.length} doanh nghiệp rủi ro vào bộ nhớ đối chiếu.`, 'Nhập danh sách thành công');
  };

  const handleFileUploadWatchlist = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const ext = file.name.split('.').pop()?.toLowerCase() || '';
      let parsed: WatchlistEnterprise[] = [];
      if (ext === 'xlsx' || ext === 'xls') {
        const buffer = await file.arrayBuffer();
        parsed = parseWatchlistExcelBuffer(buffer, `Tệp ${file.name}`);
      } else {
        const text = await file.text();
        parsed = parseWatchlistImportText(text, `Tệp ${file.name}`);
      }
      if (parsed.length === 0) {
        toast.warning(`Không trích xuất được MST hợp lệ từ tệp "${file.name}".`, 'Tệp không có MST');
      } else {
        const existingMap = new Map(watchlist.map(w => [normalizeTaxCode(w.taxCode), w]));
        for (const item of parsed) {
          existingMap.set(normalizeTaxCode(item.taxCode), item);
        }
        onUpdateWatchlist(Array.from(existingMap.values()));
        toast.success(`Đã nạp ${parsed.length} MST doanh nghiệp rủi ro từ "${file.name}".`, 'Nạp danh sách hoàn tất');
      }
    } catch {
      toast.error('Không thể đọc tệp danh sách DN rủi ro.', 'Lỗi đọc tệp');
    } finally {
      e.target.value = '';
    }
  };

  const handleRemoveWatchlist = (taxCode: string) => {
    onUpdateWatchlist(watchlist.filter(w => normalizeTaxCode(w.taxCode) !== normalizeTaxCode(taxCode)));
  };

  const kDisplay = Number.isFinite(riskSummary.kValue) ? riskSummary.kValue.toFixed(2) : '∞';
  const kBadgeText =
    riskSummary.kStatus === 'no_input'
      ? 'Thiếu đầu vào'
      : riskSummary.kStatus === 'warning'
        ? `Vượt ngưỡng ${riskConfig.kThreshold}`
        : riskSummary.kStatus === 'no_output'
          ? 'Chưa có bán ra'
          : 'An toàn';

  return (
    <div className="flex-1 flex flex-col bg-slate-50 px-3 sm:px-4 py-2 space-y-1.5 overflow-hidden h-full min-h-0">
      {/* Top Action & Title Strip */}
      <div className="bg-white border border-slate-200 rounded-lg py-2 px-3.5 flex flex-wrap items-center justify-between gap-2 shrink-0 shadow-2xs">
        <div className="flex items-center gap-2.5 min-w-0">
          <ShieldAlert className="w-4 h-4 text-rose-600 shrink-0" />
          <h2 className="text-xs sm:text-sm font-bold text-slate-900 truncate">
            Cảnh báo sớm Hóa đơn rủi ro &amp; Kiểm soát Hệ số K
          </h2>
          <span className="hidden xl:inline text-[11px] text-slate-400 border-l border-slate-200 pl-2.5 truncate">
            Tự động đối chiếu DN rủi ro, MST thực tế, Hệ số K và quy định TM ≥ 5tr
          </span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => handleCheckPartnerTaxCodes()}
            disabled={isCheckingMst || riskSummary.allPartnerTaxCodes.length === 0}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-blue-600 hover:bg-blue-700 disabled:bg-slate-200 disabled:text-slate-400 text-white rounded-md text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap"
            title="Đối chiếu tình trạng đang hoạt động / ngừng hoạt động của toàn bộ MST đối tác"
          >
            <RefreshCw className={`w-3 h-3 ${isCheckingMst ? 'animate-spin' : ''}`} />
            <span>
              {isCheckingMst
                ? `Đang kiểm tra ${checkProgress.done}/${checkProgress.total}...`
                : `Kiểm tra MST đối tác (${riskSummary.allPartnerTaxCodes.length})`}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setShowWatchlistPanel(prev => !prev)}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-semibold border transition-colors cursor-pointer whitespace-nowrap ${
              showWatchlistPanel
                ? 'bg-slate-900 text-white border-slate-900'
                : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
            }`}
          >
            <Building2 className="w-3 h-3" />
            <span>Danh sách DN rủi ro ({watchlist.length})</span>
          </button>

          <button
            type="button"
            onClick={() =>
              exportRiskReportToExcel(invoices, riskSummary, watchlist, riskConfig, account.taxCode || '')
            }
            disabled={invoices.length === 0}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-emerald-600 hover:bg-emerald-700 disabled:bg-slate-200 disabled:text-slate-400 text-white rounded-md text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap shadow-2xs"
          >
            <FileSpreadsheet className="w-3 h-3" />
            <span>Xuất Excel</span>
          </button>
        </div>
      </div>

      {/* 5-Tile Summary Metrics Strip */}
      <div className="grid grid-cols-2 md:grid-cols-5 gap-2 shrink-0">
        <div className="bg-white border border-slate-200 rounded-lg py-1.5 px-3 flex flex-col justify-between">
          <div className="flex items-center justify-between text-[11px] font-medium text-slate-500 uppercase tracking-wide">
            <span>Tổng HĐ quét</span>
            <span className="font-bold font-mono text-slate-900 text-base tabular-nums">{riskSummary.totalScanned}</span>
          </div>
          <div className="text-[11px] text-slate-500 font-mono tabular-nums truncate">
            {riskSummary.safeCount} HĐ chưa có cờ
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg py-1.5 px-3 flex flex-col justify-between">
          <div className="flex items-center justify-between text-[11px] font-medium text-rose-700 uppercase tracking-wide">
            <span className="flex items-center gap-1"><ShieldAlert className="w-3 h-3" /> Rủi ro cao</span>
            <span className="font-bold font-mono text-rose-700 text-base tabular-nums">{riskSummary.highRiskCount}</span>
          </div>
          <div className="text-[11px] text-slate-500 truncate">
            Vượt HM / DN rủi ro / Thiếu mã
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg py-1.5 px-3 flex flex-col justify-between">
          <div className="flex items-center justify-between text-[11px] font-medium text-amber-700 uppercase tracking-wide">
            <span className="flex items-center gap-1"><AlertTriangle className="w-3 h-3" /> Cảnh báo TB</span>
            <span className="font-bold font-mono text-amber-700 text-base tabular-nums">{riskSummary.mediumRiskCount + riskSummary.infoCount}</span>
          </div>
          <div className="text-[11px] text-slate-500 font-mono tabular-nums truncate">
            {riskSummary.mediumRiskCount} cảnh báo · {riskSummary.infoCount} lưu ý
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg py-1.5 px-3 flex flex-col justify-between">
          <div className="flex items-center justify-between text-[11px] font-medium text-slate-600 uppercase tracking-wide">
            <span>MST rủi ro</span>
            <span className="font-bold font-mono text-slate-900 text-base tabular-nums">{riskSummary.watchlistMatchCount + riskSummary.riskyMstMatchCount}</span>
          </div>
          <div className="text-[11px] text-slate-500 font-mono tabular-nums truncate">
            {riskSummary.watchlistMatchCount} sổ đen · {riskSummary.riskyMstMatchCount} ngừng HĐ
          </div>
        </div>

        <div
          className={`border rounded-lg py-1.5 px-3 flex flex-col justify-between ${
            riskSummary.kStatus === 'no_input'
              ? 'bg-rose-50/70 border-rose-200'
              : riskSummary.kStatus === 'warning'
                ? 'bg-amber-50/70 border-amber-200'
                : 'bg-white border-slate-200'
          }`}
        >
          <div className="flex items-center justify-between gap-1 text-[11px] font-medium text-slate-600 uppercase tracking-wide">
            <span>Hệ số K kỳ</span>
            <div className="flex items-center gap-1.5">
              <span className="font-bold font-mono text-slate-900 text-base tabular-nums">{kDisplay}</span>
              <span
                className={`text-[9px] font-semibold px-1 py-0.2 rounded ${
                  riskSummary.kStatus === 'no_input'
                    ? 'bg-rose-100 text-rose-800'
                    : riskSummary.kStatus === 'warning'
                      ? 'bg-amber-100 text-amber-800'
                      : 'bg-emerald-100 text-emerald-800'
                }`}
              >
                {kBadgeText}
              </span>
            </div>
          </div>
          <div className="text-[11px] text-slate-500 truncate" title="K = Bán ra / (Mua vào + Tồn đầu kỳ)">
            Ngưỡng K &gt; {riskConfig.kThreshold}
          </div>
        </div>
      </div>

      {/* Collapsible Watchlist Manager Modal */}
      {showWatchlistPanel && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-2xs p-4"
          onClick={e => {
            if (e.target === e.currentTarget) setShowWatchlistPanel(false);
          }}
        >
          <div className="bg-white border border-slate-200 rounded-xl shadow-2xl max-w-5xl w-full max-h-[88vh] flex flex-col overflow-hidden p-4 space-y-3">
          <div className="flex items-center justify-between border-b border-slate-100 pb-2.5">
            <div>
              <h3 className="text-xs font-bold text-slate-900 uppercase tracking-wide">
                Quản lý Danh sách Doanh nghiệp rủi ro về Hóa đơn (TCT / Công văn CQT)
              </h3>
              <p className="text-[11px] text-slate-500 mt-0.5">
                Hỗ trợ nhập từng MST, dán danh sách từ Excel/Word/Công văn (ví dụ danh sách CV 1798/TCT), hoặc tải lên tệp .xlsx / .csv / .txt.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowWatchlistPanel(false)}
              className="p-1 text-slate-400 hover:text-slate-700 rounded cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            {/* Add single MST + Bulk import */}
            <div className="lg:col-span-5 space-y-3">
              <form onSubmit={handleAddSingleWatchlist} className="space-y-2 p-3 bg-slate-50 border border-slate-200 rounded-lg">
                <div className="text-[11px] font-semibold text-slate-700">Thêm nhanh 1 MST doanh nghiệp rủi ro</div>
                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="text"
                    value={newMst}
                    onChange={e => setNewMst(e.target.value)}
                    placeholder="MST (10/13 số hoặc CCCD 12 số)"
                    className="px-2.5 py-1.5 text-xs font-mono bg-white border border-slate-200 rounded focus:outline-hidden focus:border-blue-500"
                  />
                  <input
                    type="text"
                    value={newName}
                    onChange={e => setNewName(e.target.value)}
                    placeholder="Tên DN (không bắt buộc)"
                    className="px-2.5 py-1.5 text-xs bg-white border border-slate-200 rounded focus:outline-hidden focus:border-blue-500"
                  />
                </div>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={newReason}
                    onChange={e => setNewReason(e.target.value)}
                    placeholder="Lý do / Số công văn CQT (VD: CV 1798/TCT - DN bỏ địa chỉ)"
                    className="flex-1 px-2.5 py-1.5 text-xs bg-white border border-slate-200 rounded focus:outline-hidden focus:border-blue-500"
                  />
                  <button
                    type="submit"
                    className="inline-flex items-center gap-1 px-3 py-1.5 bg-slate-900 hover:bg-slate-800 text-white rounded text-xs font-semibold cursor-pointer shrink-0"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Thêm</span>
                  </button>
                </div>
              </form>

              <div className="space-y-2 p-3 bg-slate-50 border border-slate-200 rounded-lg">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold text-slate-700">Nạp hàng loạt từ Excel / CSV / Văn bản</span>
                  <div>
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept=".xlsx,.xls,.csv,.txt"
                      onChange={handleFileUploadWatchlist}
                      className="hidden"
                    />
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="inline-flex items-center gap-1 px-2.5 py-1 bg-white hover:bg-slate-100 text-slate-700 border border-slate-200 rounded text-[11px] font-medium cursor-pointer"
                    >
                      <Upload className="w-3 h-3" />
                      <span>Tải tệp Excel/CSV</span>
                    </button>
                  </div>
                </div>
                <textarea
                  rows={3}
                  value={bulkText}
                  onChange={e => setBulkText(e.target.value)}
                  placeholder="Dán các dòng chứa MST vào đây (mỗi dòng 1 MST, có thể kèm tên DN và ghi chú ngăn cách bằng dấu phẩy hoặc Tab)..."
                  className="w-full px-2.5 py-1.5 text-xs font-mono bg-white border border-slate-200 rounded focus:outline-hidden focus:border-blue-500"
                />
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={handleBulkPasteImport}
                    disabled={!bulkText.trim()}
                    className="px-3 py-1.5 bg-blue-600 hover:bg-blue-700 disabled:bg-slate-200 disabled:text-slate-400 text-white rounded text-xs font-semibold cursor-pointer"
                  >
                    Trích xuất & Lưu danh sách
                  </button>
                </div>
              </div>
            </div>

            {/* Watchlist Table */}
            <div className="lg:col-span-7 border border-slate-200 rounded-lg overflow-hidden flex flex-col max-h-[290px]">
              <div className="bg-slate-50 px-3 py-2 border-b border-slate-200 flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-700">
                  Đang theo dõi {watchlist.length} doanh nghiệp rủi ro
                </span>
                {watchlist.length > 0 && (
                  <button
                    type="button"
                    onClick={() => onUpdateWatchlist([])}
                    className="text-[11px] text-rose-600 hover:text-rose-800 font-medium cursor-pointer"
                  >
                    Xóa toàn bộ
                  </button>
                )}
              </div>
              <div className="overflow-y-auto flex-1">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50 text-[11px] text-slate-500 border-b border-slate-200 sticky top-0">
                    <tr>
                      <th className="px-3 py-1.5 font-semibold">MST</th>
                      <th className="px-3 py-1.5 font-semibold">Tên doanh nghiệp</th>
                      <th className="px-3 py-1.5 font-semibold">Lý do / Nguồn</th>
                      <th className="px-2 py-1.5 w-8"></th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {watchlist.length === 0 ? (
                      <tr>
                        <td colSpan={4} className="px-3 py-8 text-center text-slate-400 text-xs">
                          Chưa có MST nào trong danh sách theo dõi. Hãy nhập MST hoặc tải tệp danh sách DN rủi ro ở bên trái.
                        </td>
                      </tr>
                    ) : (
                      watchlist.map(w => (
                        <tr key={w.taxCode} className="hover:bg-slate-50">
                          <td className="px-3 py-1.5 font-mono font-semibold text-rose-700 whitespace-nowrap">
                            {w.taxCode}
                          </td>
                          <td className="px-3 py-1.5 text-slate-800 max-w-[180px] truncate" title={w.name}>
                            {w.name || '---'}
                          </td>
                          <td className="px-3 py-1.5 text-slate-600 max-w-[220px] truncate" title={w.reason}>
                            {w.reason || w.source || 'DN rủi ro'}
                          </td>
                          <td className="px-2 py-1.5 text-right">
                            <button
                              type="button"
                              onClick={() => handleRemoveWatchlist(w.taxCode)}
                              className="p-1 text-slate-400 hover:text-rose-600 rounded cursor-pointer"
                              title="Gỡ MST này"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
          </div>
        </div>
      )}

      {/* K-Coefficient Parameter Controls & Monthly/Supplier Breakdown */}
      <div className="bg-white border border-slate-200 rounded-lg py-1.5 px-3 text-xs shrink-0 shadow-2xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-3 text-xs">
            <div className="flex items-center gap-1.5 font-bold text-slate-700 text-[11px] uppercase tracking-wide">
              <SlidersHorizontal className="w-3.5 h-3.5 text-slate-500" />
              <span>Tham số Hệ số K &amp; TM:</span>
            </div>

            <label className="flex items-center gap-1 text-slate-600">
              <span>Tồn đầu kỳ:</span>
              <input
                type="number"
                min={0}
                step={1000000}
                value={riskConfig.openingInventory}
                onChange={e =>
                  onUpdateRiskConfig({
                    ...riskConfig,
                    openingInventory: Math.max(0, Number(e.target.value) || 0)
                  })
                }
                className="w-24 px-1.5 py-0.5 font-mono tabular-nums text-xs border border-slate-200 rounded focus:outline-hidden focus:border-blue-500"
              />
            </label>

            <label className="flex items-center gap-1 text-slate-600">
              <span>Ngưỡng K:</span>
              <input
                type="number"
                min={0.5}
                max={10}
                step={0.1}
                value={riskConfig.kThreshold}
                onChange={e =>
                  onUpdateRiskConfig({
                    ...riskConfig,
                    kThreshold: Math.max(0.5, Number(e.target.value) || 1.2)
                  })
                }
                className="w-16 px-1.5 py-0.5 font-mono tabular-nums text-xs border border-slate-200 rounded focus:outline-hidden focus:border-blue-500"
              />
            </label>

            <label className="flex items-center gap-1.5 text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={riskConfig.applyVat5mRule2025}
                onChange={e =>
                  onUpdateRiskConfig({
                    ...riskConfig,
                    applyVat5mRule2025: e.target.checked
                  })
                }
                className="rounded border-slate-300 text-blue-600 w-3.5 h-3.5"
              />
              <span title="Áp dụng ngưỡng thanh toán không dùng tiền mặt từ 05 triệu đồng (đã gồm GTGT) cho cả khấu trừ GTGT (Luật 48/2024/QH15, NĐ 181/2025, NĐ 144/2026) và chi phí được trừ TNDN (Luật 67/2025/QH15, NĐ 320/2025, TT 20/2026)">
                Kiểm soát TM ≥ 5tr từ 01/07/2025 (GTGT 48/2024 &amp; TNDN 67/2025)
              </span>
            </label>
          </div>

          <button
            type="button"
            onClick={() => setShowAnalyticsPanel(prev => !prev)}
            className="text-xs font-medium text-blue-600 hover:text-blue-800 cursor-pointer whitespace-nowrap"
          >
            {showAnalyticsPanel ? 'Thu gọn bảng K & NCC' : 'Mở rộng bảng K & NCC'}
          </button>
        </div>

      </div>

      {/* Monthly K & Supplier Concentration Analytics Modal */}
      {showAnalyticsPanel && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-2xs p-4"
          onClick={e => {
            if (e.target === e.currentTarget) setShowAnalyticsPanel(false);
          }}
        >
          <div className="bg-white border border-slate-200 rounded-xl shadow-2xl max-w-5xl w-full max-h-[85vh] flex flex-col overflow-hidden p-4 space-y-3">
            <div className="flex items-center justify-between border-b border-slate-100 pb-2 shrink-0">
              <div>
                <h3 className="text-xs font-bold text-slate-900 uppercase tracking-wide">
                  Bảng Phân Tích Hệ Số K Theo Tháng &amp; Tỷ Trọng Nhà Cung Cấp
                </h3>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  Kiểm tra chi tiết tỷ lệ K từng kỳ và mức độ tập trung đầu vào nhà cung cấp.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowAnalyticsPanel(false)}
                className="p-1 text-slate-400 hover:text-slate-700 rounded cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 flex-1 min-h-0 overflow-y-auto pr-1">
              {/* Monthly K breakdown */}
              <div className="border border-slate-200 rounded-lg overflow-hidden flex flex-col">
                <div className="bg-slate-50 px-3 py-1.5 border-b border-slate-200 flex items-center justify-between text-[11px] font-semibold text-slate-700 shrink-0">
                  <span>Hệ số K theo tháng (Bán ra / Mua vào chưa thuế)</span>
                  <span className="font-mono tabular-nums text-slate-500">
                    Mua: {formatMoney(riskSummary.totalPurchaseBeforeTax)} · Bán: {formatMoney(riskSummary.totalSoldBeforeTax)}
                  </span>
                </div>
                <div className="overflow-y-auto flex-1 max-h-72">
                  <table className="w-full text-[11px]">
                    <thead className="bg-slate-50 text-slate-500 border-b border-slate-200 sticky top-0">
                      <tr>
                        <th className="px-2.5 py-1 text-left">Tháng</th>
                        <th className="px-2.5 py-1 text-right">Mua chưa thuế</th>
                        <th className="px-2.5 py-1 text-right">Bán chưa thuế</th>
                        <th className="px-2.5 py-1 text-right">Hệ số K</th>
                        <th className="px-2.5 py-1 text-center">Đánh giá</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
                      {riskSummary.kByMonth.map(m => (
                        <tr key={m.period} className="hover:bg-slate-50">
                          <td className="px-2.5 py-1 text-slate-800 font-semibold">{m.period}</td>
                          <td className="px-2.5 py-1 text-right text-slate-700">{formatMoney(m.purchaseBeforeTax)}</td>
                          <td className="px-2.5 py-1 text-right text-slate-700">{formatMoney(m.soldBeforeTax)}</td>
                          <td className="px-2.5 py-1 text-right font-bold text-slate-900">
                            {Number.isFinite(m.kValue) ? m.kValue.toFixed(2) : '∞'}
                          </td>
                          <td className="px-2.5 py-1 text-center font-sans">
                            {m.status === 'no_input' ? (
                              <span className="inline-block px-1.5 py-0.5 rounded bg-rose-100 text-rose-800 font-semibold text-[10px]">
                                Thiếu đầu vào
                              </span>
                            ) : m.status === 'warning' ? (
                              <span className="inline-block px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 font-semibold text-[10px]">
                                Vượt ngưỡng
                              </span>
                            ) : (
                              <span className="inline-block px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 font-medium text-[10px]">
                                Ổn định
                              </span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Top suppliers concentration */}
              <div className="border border-slate-200 rounded-lg overflow-hidden flex flex-col">
                <div className="bg-slate-50 px-3 py-1.5 border-b border-slate-200 flex items-center justify-between text-[11px] font-semibold text-slate-700 shrink-0">
                  <span>Tỷ trọng Nhà cung cấp đầu vào (Phát hiện tập trung bất thường)</span>
                  <span className="text-slate-500">Ngưỡng ≥ {riskConfig.supplierConcentrationLimit}%</span>
                </div>
                <div className="overflow-y-auto flex-1 max-h-72">
                  <table className="w-full text-[11px]">
                    <thead className="bg-slate-50 text-slate-500 border-b border-slate-200 sticky top-0">
                      <tr>
                        <th className="px-2.5 py-1 text-left">MST</th>
                        <th className="px-2.5 py-1 text-left">Nhà cung cấp</th>
                        <th className="px-2.5 py-1 text-right">Số HĐ</th>
                        <th className="px-2.5 py-1 text-right">Giá trị</th>
                        <th className="px-2.5 py-1 text-right">Tỷ trọng</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {riskSummary.topSuppliers.length === 0 ? (
                        <tr>
                          <td colSpan={5} className="px-3 py-6 text-center text-slate-400">
                            Chưa có hóa đơn mua vào để phân tích tỷ trọng NCC.
                          </td>
                        </tr>
                      ) : (
                        riskSummary.topSuppliers.map(s => {
                          const isOver = s.sharePercent >= riskConfig.supplierConcentrationLimit && s.invoiceCount >= 3;
                          return (
                            <tr key={s.taxCode} className="hover:bg-slate-50">
                              <td className="px-2.5 py-1 font-mono text-slate-700 whitespace-nowrap">{s.taxCode}</td>
                              <td className="px-2.5 py-1 text-slate-800 max-w-[180px] truncate" title={s.name}>
                                {s.name}
                              </td>
                              <td className="px-2.5 py-1 text-right font-mono tabular-nums text-slate-600">{s.invoiceCount}</td>
                              <td className="px-2.5 py-1 text-right font-mono tabular-nums text-slate-800">
                                {formatMoney(s.amountBeforeTax)}
                              </td>
                              <td className="px-2.5 py-1 text-right font-mono tabular-nums font-bold">
                                <span className={isOver ? 'text-amber-700' : 'text-slate-700'}>
                                  {s.sharePercent.toFixed(1)}%
                                </span>
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Flagged Invoices Filter & Table */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden flex flex-col flex-1 min-h-0 shadow-2xs">
        <div className="px-3 py-1.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 bg-slate-50/70 shrink-0">
          <div className="flex items-center gap-1 flex-wrap">
            {(
              [
                { id: 'flagged', label: `Có cảnh báo (${riskSummary.highRiskCount + riskSummary.mediumRiskCount + riskSummary.infoCount})` },
                { id: 'high', label: `Rủi ro cao (${riskSummary.highRiskCount})` },
                { id: 'medium', label: `Cảnh báo TB (${riskSummary.mediumRiskCount})` },
                { id: 'k_coeff', label: 'Hệ số K / NCC' },
                { id: 'watchlist', label: 'DN rủi ro / MST' },
                { id: 'safe', label: `An toàn (${riskSummary.safeCount})` },
                { id: 'all', label: `Tất cả (${riskSummary.totalScanned})` }
              ] as Array<{ id: RiskTabFilter; label: string }>
            ).map(tab => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveFilter(tab.id)}
                className={`px-2 py-0.5 rounded text-xs font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                  activeFilter === tab.id
                    ? 'bg-slate-900 text-white'
                    : 'bg-white text-slate-700 border border-slate-200 hover:bg-slate-100'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="relative w-full sm:w-64">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchTerm}
              onChange={e => setSearchTerm(e.target.value)}
              placeholder="Lọc số HĐ, MST, tên đối tác..."
              className="w-full pl-8 pr-2.5 py-1 text-xs bg-white border border-slate-200 rounded-md focus:outline-hidden focus:border-blue-500"
            />
          </div>
        </div>

        <div className="overflow-x-auto flex-1 overflow-y-auto no-scrollbar min-h-0">
          <table className="w-full text-xs text-left border-collapse">
            <thead className="bg-slate-50 text-[11px] text-slate-600 border-b border-slate-200 sticky top-0 z-10">
              <tr>
                <th className="px-3 py-1.5 font-semibold w-20">Loại</th>
                <th className="px-3 py-1.5 font-semibold w-36">Số HĐ / Ngày</th>
                <th className="px-3 py-1.5 font-semibold min-w-[220px]">Đối tác &amp; MST</th>
                <th className="px-3 py-1.5 font-semibold text-right w-36">Giá trị / Thanh toán</th>
                <th className="px-3 py-1.5 font-semibold text-center w-28">Mức độ</th>
                <th className="px-3 py-1.5 font-semibold min-w-[280px]">Chi tiết cảnh báo sớm</th>
                <th className="px-3 py-1.5 font-semibold text-center w-24">Thao tác</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {invoices.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-8 text-center text-slate-500">
                    <div className="max-w-md mx-auto space-y-2">
                      <p className="font-semibold text-slate-800">Chưa có dữ liệu hóa đơn để phân tích rủi ro</p>
                      <p className="text-xs text-slate-500">
                        Hãy tải hóa đơn mua vào / bán ra từ Cổng Tổng cục Thuế hoặc nhập XML để hệ thống tự động đối chiếu Hệ số K, DN rủi ro và dấu hiệu bất thường.
                      </p>
                      {onQuickSyncPeriod && (
                        <button
                          type="button"
                          onClick={onQuickSyncPeriod}
                          className="inline-flex items-center gap-1.5 px-3 py-1 bg-blue-600 hover:bg-blue-700 text-white rounded text-xs font-semibold cursor-pointer"
                        >
                          <Search className="w-3 h-3" />
                          <span>Tra cứu dữ liệu ngay</span>
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ) : filteredRows.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-8 text-center text-slate-500">
                    Không có hóa đơn nào khớp với bộ lọc cảnh báo hiện tại.
                  </td>
                </tr>
              ) : (
                filteredRows.map(({ invoice, assessment }) => {
                  const partnerMst = normalizeTaxCode(
                    invoice.loaiHdon === 'sold' ? invoice.nmmst : invoice.nbmst
                  );
                  const partnerName =
                    invoice.loaiHdon === 'sold'
                      ? invoice.nmten || 'Khách hàng'
                      : invoice.nbten || 'Nhà cung cấp';
                  const mstStatus =
                    taxpayerStatuses[partnerMst] || taxpayerStatuses[getRootTaxCode(partnerMst)];

                  return (
                    <tr
                      key={invoice.id}
                      onClick={() => onViewInvoice(invoice)}
                      className="hover:bg-slate-50 cursor-pointer align-top"
                    >
                      <td className="px-3 py-1.5">
                        <span
                          className={`inline-block px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                            invoice.loaiHdon === 'sold'
                              ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                              : 'bg-blue-50 text-blue-700 border border-blue-200'
                          }`}
                        >
                          {invoice.loaiHdon === 'sold' ? 'Bán ra' : 'Mua vào'}
                        </span>
                      </td>

                      <td className="px-3 py-1.5 font-mono">
                        <div className="font-semibold text-slate-900 leading-tight">
                          {invoice.khhdon} · {invoice.shdon}
                        </div>
                        <div className="text-[11px] text-slate-500">{formatDate(invoice.tdlap)}</div>
                      </td>

                      <td className="px-3 py-1.5">
                        <div className="font-medium text-slate-900 max-w-[260px] truncate leading-tight" title={partnerName}>
                          {partnerName}
                        </div>
                        <div className="flex items-center gap-1.5 text-[11px] font-mono text-slate-600 flex-wrap">
                          <span>MST: {partnerMst || '---'}</span>
                          {isPersonalIdTaxCode(partnerMst) && (
                            <span
                              className="font-sans text-[10px] px-1 py-0.2 rounded font-medium bg-indigo-50 text-indigo-700"
                              title="Số định danh cá nhân (CCCD 12 số) dùng làm MST hộ/cá nhân kinh doanh theo Thông tư 86/2024/TT-BTC"
                            >
                              CCCD · TT 86/2024
                            </span>
                          )}
                          {mstStatus && (
                            <span
                              className={`font-sans text-[10px] px-1 py-0.2 rounded font-medium ${
                                mstStatus.category === 'risky'
                                  ? 'bg-rose-100 text-rose-800'
                                  : mstStatus.category === 'active'
                                    ? 'bg-emerald-100 text-emerald-800'
                                    : 'bg-amber-100 text-amber-800'
                              }`}
                              title={mstStatus.statusText}
                            >
                              {mstStatus.category === 'active'
                                ? 'Đang hoạt động'
                                : mstStatus.category === 'risky'
                                  ? mstStatus.statusText
                                  : mstStatus.category === 'unknown' && isPersonalIdTaxCode(partnerMst)
                                    ? 'HKD / Cá nhân KD'
                                    : 'Chưa xác thực'}
                            </span>
                          )}
                        </div>
                      </td>

                      <td className="px-3 py-1.5 text-right font-mono tabular-nums">
                        <div className="font-bold text-slate-900 leading-tight">{formatMoney(invoice.tgtttbso)}</div>
                        <div className="text-[11px] text-slate-500">
                          HTTT: <strong className="text-slate-700">{invoice.htttoan || '---'}</strong>
                        </div>
                      </td>

                      <td className="px-3 py-1.5 text-center">
                        {assessment.level === 'high' ? (
                          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-rose-100 text-rose-800 text-[11px] font-bold whitespace-nowrap">
                            <ShieldAlert className="w-3 h-3 shrink-0" />
                            <span>Rủi ro cao</span>
                          </span>
                        ) : assessment.level === 'medium' ? (
                          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 text-[11px] font-bold whitespace-nowrap">
                            <AlertTriangle className="w-3 h-3 shrink-0" />
                            <span>Cảnh báo TB</span>
                          </span>
                        ) : assessment.level === 'info' ? (
                          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-blue-50 text-blue-700 text-[11px] font-semibold whitespace-nowrap">
                            <Info className="w-3 h-3 shrink-0" />
                            <span>Lưu ý</span>
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 text-[11px] font-semibold whitespace-nowrap">
                            <CheckCircle2 className="w-3 h-3 shrink-0" />
                            <span>An toàn</span>
                          </span>
                        )}
                      </td>

                      <td className="px-3 py-1.5">
                        {assessment.flags.length === 0 ? (
                          <span className="text-slate-400 italic">Không phát hiện dấu hiệu rủi ro</span>
                        ) : (
                          <ul className="space-y-0.5">
                            {assessment.flags.map(flag => (
                              <li key={flag.code} className="text-[11px] leading-tight">
                                <div className="font-semibold text-slate-900 flex items-center gap-1 flex-wrap">
                                  <span
                                    className={
                                      flag.severity === 'high'
                                        ? 'text-rose-700'
                                        : flag.severity === 'medium'
                                          ? 'text-amber-700'
                                          : 'text-blue-700'
                                    }
                                  >
                                    • {flag.title}
                                  </span>
                                  {flag.legalBasis && (
                                    <span className="text-[10px] font-normal text-slate-400">
                                      ({flag.legalBasis})
                                    </span>
                                  )}
                                </div>
                                <p className="text-slate-600 line-clamp-2" title={flag.detail}>
                                  {flag.detail}
                                </p>
                              </li>
                            ))}
                          </ul>
                        )}
                      </td>

                      <td className="px-3 py-1.5 text-center" onClick={e => e.stopPropagation()}>
                        <div className="flex items-center justify-center gap-1">
                          <button
                            type="button"
                            onClick={() => onViewInvoice(invoice)}
                            className="p-1 text-slate-600 hover:text-blue-600 hover:bg-blue-50 rounded border border-slate-200 cursor-pointer"
                            title="Mở xem chi tiết hóa đơn"
                          >
                            <Eye className="w-3.5 h-3.5" />
                          </button>
                          {isValidMstFormat(partnerMst) && (
                            <button
                              type="button"
                              onClick={() => handleCheckSingleMst(partnerMst)}
                              disabled={singleCheckingMst === partnerMst}
                              className="p-1 text-slate-600 hover:text-emerald-700 hover:bg-emerald-50 rounded border border-slate-200 cursor-pointer disabled:opacity-50"
                              title={`Kiểm tra tình trạng hoạt động MST ${partnerMst}`}
                            >
                              <RefreshCw
                                className={`w-3.5 h-3.5 ${singleCheckingMst === partnerMst ? 'animate-spin' : ''}`}
                              />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
