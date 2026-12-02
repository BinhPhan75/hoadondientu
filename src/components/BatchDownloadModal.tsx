import React, { useState, useEffect, useRef, useMemo } from 'react';
import { 
  X, 
  Download, 
  FolderArchive, 
  CheckCircle2, 
  FileCode2, 
  FileSpreadsheet, 
  FileText, 
  FolderTree, 
  Sparkles,
  Layers,
  HelpCircle,
  ShieldCheck,
  Loader2,
  AlertCircle,
  Clock,
  Check,
  Pause,
  Play,
  StopCircle,
  FileCheck,
  Search,
  Filter,
  ArrowDownLeft,
  ArrowUpRight
} from 'lucide-react';
import { GDTInvoice, GDTAccountConfig, FilterParams } from '../types';
import { useNotification } from '../context/NotificationContext';
import { resolveInvoiceProvider } from '../utils/providerRouting';
import { 
  BatchItemProgress, 
  BatchDownloadOptions, 
  downloadSingleInvoiceForBatch, 
  createBatchDownloadZip 
} from '../services/batchDownloadService';

interface BatchDownloadModalProps {
  isOpen: boolean;
  invoices: GDTInvoice[];
  allInvoices?: GDTInvoice[];
  account?: GDTAccountConfig;
  filters?: FilterParams;
  onClose: () => void;
}

export const BatchDownloadModal: React.FC<BatchDownloadModalProps> = ({
  isOpen,
  invoices,
  allInvoices = [],
  account = {} as GDTAccountConfig,
  filters = {} as FilterParams,
  onClose
}) => {
  const [includeInvoices, setIncludeInvoices] = useState(true);
  const [includeBangKe, setIncludeBangKe] = useState(true);
  const [includeToKhai, setIncludeToKhai] = useState(true);
  const [folderStructure, setFolderStructure] = useState<'structured' | 'by_month' | 'by_seller' | 'flat'>('structured');
  const [namingPattern, setNamingPattern] = useState<'standard' | 'readable' | 'date_mst'>('standard');

  // Execution states
  const [isProcessing, setIsProcessing] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [overallProgress, setOverallProgress] = useState(0);
  const [statusMessage, setStatusMessage] = useState('');
  const [completedZipBlob, setCompletedZipBlob] = useState<Blob | null>(null);
  const [completedZipFileName, setCompletedZipFileName] = useState<string>('');

  // Items progress state
  const [itemsProgress, setItemsProgress] = useState<BatchItemProgress[]>([]);
  const [filterTab, setFilterTab] = useState<'all' | 'original' | 'gdt' | 'pending' | 'failed'>('all');
  const [searchQuery, setSearchQuery] = useState('');

  const cancelRequestedRef = useRef(false);
  const isPausedRef = useRef(false);
  const { toast, showAlert } = useNotification();

  // Khởi tạo danh sách tiến trình khi mở modal hoặc thay đổi danh sách hóa đơn
  useEffect(() => {
    if (!isOpen) {
      setIsProcessing(false);
      setIsPaused(false);
      setCompletedZipBlob(null);
      setCompletedZipFileName('');
      return;
    }

    const initialItems: BatchItemProgress[] = invoices.map((inv, idx) => {
      const provider = resolveInvoiceProvider(inv) || 'DEFAULT';
      return {
        id: inv.id,
        invoice: inv,
        index: idx + 1,
        khhdon: inv.khhdon,
        shdon: inv.shdon,
        nbmst: inv.nbmst,
        nbten: inv.nbten,
        loaiHdon: inv.loaiHdon,
        provider,
        amount: inv.tgtttbso,
        status: 'pending',
        statusText: 'Sẵn sàng tải',
        isOriginal: false,
        sourceName: ''
      };
    });

    setItemsProgress(initialItems);
    setOverallProgress(0);
    setStatusMessage(`Sẵn sàng đóng gói ${invoices.length} hóa đơn, bảng kê và tờ khai.`);
    cancelRequestedRef.current = false;
    isPausedRef.current = false;
  }, [isOpen, invoices]);

  if (!isOpen) return null;

  const totalAmount = invoices.reduce((sum, inv) => sum + (inv.tgtttbso || 0), 0);
  const originalSuccessCount = itemsProgress.filter(i => i.status === 'success_original').length;
  const gdtSuccessCount = itemsProgress.filter(i => i.status === 'success_gdt').length;
  const successCount = originalSuccessCount + gdtSuccessCount;
  const failedCount = itemsProgress.filter(i => i.status === 'failed').length;
  const pendingCount = itemsProgress.filter(i => i.status === 'pending').length;
  const activeProcessingCount = itemsProgress.filter(i => i.status === 'downloading_original' || i.status === 'generating_gdt' || i.status === 'checking_cache').length;

  const formatVND = (num: number) => {
    return new Intl.NumberFormat('vi-VN').format(Math.round(num)) + ' đ';
  };

  // Lọc danh sách tiến trình hiển thị
  const filteredItems = itemsProgress.filter(item => {
    if (filterTab === 'original' && item.status !== 'success_original') return false;
    if (filterTab === 'gdt' && item.status !== 'success_gdt') return false;
    if (filterTab === 'pending' && !['pending', 'downloading_original', 'generating_gdt', 'checking_cache'].includes(item.status)) return false;
    if (filterTab === 'failed' && item.status !== 'failed') return false;

    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase().trim();
      const match = 
        item.shdon.toLowerCase().includes(q) ||
        item.khhdon.toLowerCase().includes(q) ||
        item.nbmst.toLowerCase().includes(q) ||
        item.nbten.toLowerCase().includes(q) ||
        item.provider.toLowerCase().includes(q);
      if (!match) return false;
    }
    return true;
  });

  // Bắt đầu quá trình tải và đóng gói hàng loạt
  const handleStartBatchDownload = async () => {
    if (invoices.length === 0) {
      toast.warning('Không có hóa đơn nào để tải.', 'Danh Sách Rỗng');
      return;
    }
    if (!includeInvoices && !includeBangKe && !includeToKhai) {
      toast.warning('Vui lòng chọn ít nhất một nội dung (Hóa đơn, Bảng kê hoặc Tờ khai) để đóng gói.', 'Chưa Chọn Nội Dung');
      return;
    }

    setIsProcessing(true);
    setIsPaused(false);
    isPausedRef.current = false;
    cancelRequestedRef.current = false;
    setCompletedZipBlob(null);
    setCompletedZipFileName('');
    setOverallProgress(5);
    setStatusMessage('Bắt đầu kiểm tra và tải hóa đơn...');

    const processedResults: Array<{
      invoice: GDTInvoice;
      pdfBlob?: Blob;
      isOriginal: boolean;
      sourceName?: string;
      pdfFileName?: string;
      xmlContent?: string;
      xmlFileName?: string;
    }> = [];

    // Chạy tuần tự từng hóa đơn để kiểm soát tiến trình và không làm nghẽn mạng
    for (let i = 0; i < invoices.length; i++) {
      if (cancelRequestedRef.current) {
        setStatusMessage('Đã dừng tiến trình theo yêu cầu.');
        setIsProcessing(false);
        return;
      }

      while (isPausedRef.current) {
        await new Promise(r => setTimeout(r, 200));
        if (cancelRequestedRef.current) break;
      }
      if (cancelRequestedRef.current) break;

      const inv = invoices[i];
      const invIndex = i;

      // Cập nhật trạng thái item bắt đầu
      setItemsProgress(prev => prev.map((item, idx) => 
        idx === invIndex 
          ? { ...item, status: 'downloading_original', statusText: 'Đang kết nối tải...' }
          : item
      ));

      const itemStartTime = Date.now();

      try {
        const result = await downloadSingleInvoiceForBatch(
          inv,
          (status, text) => {
            setItemsProgress(prev => prev.map((item, idx) => 
              idx === invIndex ? { ...item, status, statusText: text } : item
            ));
          }
        );

        const duration = Date.now() - itemStartTime;

        // Cập nhật thành công
        setItemsProgress(prev => prev.map((item, idx) => 
          idx === invIndex 
            ? {
                ...item,
                status: result.isOriginal ? 'success_original' : 'success_gdt',
                statusText: result.isOriginal 
                  ? `Bản gốc (${result.sourceName})` 
                  : 'Tệp xuất trực tiếp từ Cổng Thuế',
                isOriginal: result.isOriginal,
                sourceName: result.sourceName,
                pdfBlob: result.pdfBlob,
                pdfFileName: result.pdfFileName,
                xmlContent: result.xmlContent,
                xmlFileName: result.xmlFileName,
                durationMs: duration
              }
            : item
        ));

        processedResults.push({
          invoice: inv,
          pdfBlob: result.pdfBlob,
          isOriginal: result.isOriginal,
          sourceName: result.sourceName,
          pdfFileName: result.pdfFileName,
          xmlContent: result.xmlContent,
          xmlFileName: result.xmlFileName
        });

      } catch (err: any) {
        console.error(`[BatchDownload] Lỗi HĐ ${inv.shdon}:`, err);
        setItemsProgress(prev => prev.map((item, idx) => 
          idx === invIndex 
            ? {
                ...item,
                status: 'failed',
                statusText: `Lỗi: ${err.message || 'Không thể tải'}`,
                error: err.message
              }
            : item
        ));
      }

      // Cập nhật tiến độ tổng quan
      const currentPct = Math.round(((i + 1) / invoices.length) * 75);
      setOverallProgress(Math.min(currentPct, 75));
      setStatusMessage(`Đã xử lý ${i + 1}/${invoices.length} hóa đơn...`);

      // Nghỉ nhẹ 100ms giữa các request để mượt giao diện
      await new Promise(r => setTimeout(r, 60));
    }

    if (cancelRequestedRef.current) {
      setIsProcessing(false);
      return;
    }

    // Đóng gói tệp ZIP hoàn chỉnh
    setStatusMessage('Đang lập Bảng kê, Tờ khai thuế GTGT và đóng gói file ZIP...');
    setOverallProgress(80);

    try {
      const options: BatchDownloadOptions = {
        includeInvoices,
        includeBangKe,
        includeToKhai,
        folderStructure,
        namingPattern
      };

      const zipResult = await createBatchDownloadZip(
        processedResults,
        allInvoices.length > 0 ? allInvoices : invoices,
        account,
        filters,
        options,
        (pct, text) => {
          setOverallProgress(pct);
          setStatusMessage(text);
        }
      );

      setCompletedZipBlob(zipResult.zipBlob);
      setCompletedZipFileName(zipResult.fileName);
      setOverallProgress(100);
      setStatusMessage(`Đã hoàn tất! Đóng gói ${zipResult.summary.total} HĐ (${zipResult.summary.originalCount} gốc NCC, ${zipResult.summary.gdtCount} chuẩn CQT) kèm Bảng kê & Tờ khai.`);

      // Tự động kích hoạt tải xuống trình duyệt
      const url = window.URL.createObjectURL(zipResult.zipBlob);
      const link = document.createElement('a');
      link.href = url;
      link.download = zipResult.fileName;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      setTimeout(() => window.URL.revokeObjectURL(url), 2000);

      toast.success(
        `Đã tải thành công tệp ZIP đóng gói ${zipResult.summary.total} hóa đơn!`,
        'Tải Hàng Loạt Hoàn Tất'
      );

    } catch (zipErr: any) {
      showAlert({
        title: 'Lỗi Đóng Gói Tệp ZIP',
        message: `Có lỗi xảy ra khi nén và đóng gói tệp ZIP: ${zipErr.message}`,
        type: 'error',
        confirmText: 'Đã hiểu'
      });
    } finally {
      setIsProcessing(false);
    }
  };

  const handleTogglePause = () => {
    isPausedRef.current = !isPausedRef.current;
    setIsPaused(isPausedRef.current);
    setStatusMessage(isPausedRef.current ? 'Đã tạm dừng tiến trình.' : 'Đang tiếp tục tiến trình...');
  };

  const handleCancel = () => {
    cancelRequestedRef.current = true;
    setIsProcessing(false);
    setIsPaused(false);
    setStatusMessage('Tiến trình đã được dừng bởi người dùng.');
  };

  const handleDownloadCompletedZipAgain = () => {
    if (!completedZipBlob || !completedZipFileName) return;
    const url = window.URL.createObjectURL(completedZipBlob);
    const link = document.createElement('a');
    link.href = url;
    link.download = completedZipFileName;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => window.URL.revokeObjectURL(url), 2000);
  };

  return (
    <div className="fixed inset-0 z-50 overflow-y-auto bg-black/70 backdrop-blur-2xs flex items-center justify-center p-3 sm:p-5">
      <div className="bg-white rounded-xl max-w-4xl w-full shadow-2xl border border-slate-300 overflow-hidden flex flex-col max-h-[92vh] animate-in fade-in zoom-in-95 duration-150">
        
        {/* Modal Header */}
        <div className="bg-slate-900 text-white px-5 py-3.5 flex items-center justify-between border-b border-slate-800 shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-lg bg-blue-600/20 border border-blue-500/40 flex items-center justify-center text-blue-400">
              <FolderArchive className="w-5 h-5 text-blue-400" />
            </div>
            <div>
              <h3 className="font-bold text-sm text-white font-mono uppercase tracking-wider flex items-center gap-2">
                <span>TẢI HÓA ĐƠN HÀNG LOẠT (GỐC NCC & CHUẨN CQT)</span>
                <span className="text-[10px] font-mono px-2 py-0.2 rounded-full bg-blue-900 text-blue-200 border border-blue-700">
                  {invoices.length} HĐ
                </span>
              </h3>
              <p className="text-[11px] text-slate-400">
                Ưu tiên hóa đơn gốc từ nhà cung cấp · Tự động kèm Bảng kê (TT 119) & Tờ khai thuế (TT 80)
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            disabled={isProcessing}
            className="p-1.5 text-slate-400 hover:text-white rounded-lg hover:bg-slate-800 transition-colors disabled:opacity-40 cursor-pointer"
            title="Đóng cửa sổ"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Modal Body: Scrollable Content */}
        <div className="p-4 sm:p-5 space-y-4 text-xs overflow-y-auto flex-1">
          
          {/* Top Summary Banner */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            <div className="bg-slate-50 border border-slate-200 p-2.5 rounded-lg">
              <span className="text-[10px] text-slate-500 font-semibold uppercase block">Số lượng HĐ</span>
              <strong className="text-sm font-bold text-slate-900 font-mono">{invoices.length} HĐ</strong>
            </div>
            <div className="bg-slate-50 border border-slate-200 p-2.5 rounded-lg">
              <span className="text-[10px] text-slate-500 font-semibold uppercase block">Tổng thanh toán</span>
              <strong className="text-sm font-bold text-blue-700 font-mono">{formatVND(totalAmount)}</strong>
            </div>
            <div className="bg-emerald-50/70 border border-emerald-200 p-2.5 rounded-lg">
              <span className="text-[10px] text-emerald-700 font-semibold uppercase block flex items-center gap-1">
                <CheckCircle2 className="w-3 h-3 text-emerald-600" />
                Bản gốc NCC
              </span>
              <strong className="text-sm font-bold text-emerald-800 font-mono">
                {originalSuccessCount} <span className="text-[10px] font-normal text-emerald-600">HĐ</span>
              </strong>
            </div>
            <div className="bg-blue-50/70 border border-blue-200 p-2.5 rounded-lg">
              <span className="text-[10px] text-blue-700 font-semibold uppercase block flex items-center gap-1">
                <FileCheck className="w-3 h-3 text-blue-600" />
                Chuẩn CQT (NĐ 123)
              </span>
              <strong className="text-sm font-bold text-blue-800 font-mono">
                {gdtSuccessCount} <span className="text-[10px] font-normal text-blue-600">HĐ</span>
              </strong>
            </div>
          </div>

          {/* Strategy & Compliance Banner */}
          <div className="p-3 bg-amber-50/70 border border-amber-200 rounded-lg text-amber-950 text-[11px] space-y-1">
            <div className="font-semibold flex items-center gap-1.5 text-amber-900">
              <ShieldCheck className="w-4 h-4 text-amber-700 shrink-0" />
              <span>Chính sách tải bản thể hiện hóa đơn nghiêm ngặt:</span>
            </div>
            <p className="text-slate-700 leading-relaxed pl-5">
              • <strong>Ưu tiên 1:</strong> Hệ thống tự động trích xuất và tải bản thể hiện PDF gốc có con dấu từ máy chủ nhà cung cấp (MISA, VNPT, Viettel, EasyInvoice, M-Invoice, BKAV...).<br/>
              • <strong>Ưu tiên 2:</strong> Trường hợp cổng NCC yêu cầu CAPTCHA hình ảnh hoặc chưa trả về kịp thời, phần mềm tải <strong>bản thể hiện chuẩn của Tổng cục Thuế</strong> (Nghị định 123/2020/NĐ-CP & Thông tư 78/2021/TT-BTC), <strong>tuyệt đối không sử dụng mẫu giả lập tự sinh</strong>.
            </p>
          </div>

          {/* Packaging Configuration Options */}
          {!isProcessing && !completedZipBlob && (
            <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 space-y-3">
              <div className="font-semibold text-slate-800 flex items-center gap-1.5 uppercase tracking-wide text-[11px]">
                <Layers className="w-3.5 h-3.5 text-blue-600" />
                <span>Nội dung đóng gói vào tệp ZIP:</span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <label className={`flex items-center gap-2 p-2 rounded-lg border cursor-pointer transition-all ${
                  includeInvoices ? 'bg-blue-50 border-blue-300 text-blue-950 font-semibold' : 'bg-white border-slate-200 text-slate-700'
                }`}>
                  <input
                    type="checkbox"
                    checked={includeInvoices}
                    onChange={(e) => setIncludeInvoices(e.target.checked)}
                    className="w-4 h-4 text-blue-600 accent-blue-600 rounded"
                  />
                  <span>1. Hóa đơn (PDF + XML)</span>
                </label>

                <label className={`flex items-center gap-2 p-2 rounded-lg border cursor-pointer transition-all ${
                  includeBangKe ? 'bg-emerald-50 border-emerald-300 text-emerald-950 font-semibold' : 'bg-white border-slate-200 text-slate-700'
                }`}>
                  <input
                    type="checkbox"
                    checked={includeBangKe}
                    onChange={(e) => setIncludeBangKe(e.target.checked)}
                    className="w-4 h-4 text-emerald-600 accent-emerald-600 rounded"
                  />
                  <span>2. Bảng kê (TT 119)</span>
                </label>

                <label className={`flex items-center gap-2 p-2 rounded-lg border cursor-pointer transition-all ${
                  includeToKhai ? 'bg-indigo-50 border-indigo-300 text-indigo-950 font-semibold' : 'bg-white border-slate-200 text-slate-700'
                }`}>
                  <input
                    type="checkbox"
                    checked={includeToKhai}
                    onChange={(e) => setIncludeToKhai(e.target.checked)}
                    className="w-4 h-4 text-indigo-600 accent-indigo-600 rounded"
                  />
                  <span>3. Tờ khai thuế (TT 80)</span>
                </label>
              </div>

              {/* Subfolder structure options */}
              <div className="pt-2 border-t border-slate-200 grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px]">
                <div>
                  <label className="block text-slate-600 mb-1 font-medium">Cấu trúc thư mục ZIP:</label>
                  <select
                    value={folderStructure}
                    onChange={(e) => setFolderStructure(e.target.value as any)}
                    className="w-full h-8 px-2.5 text-xs bg-white border border-slate-200 rounded-md focus:border-blue-500 focus:outline-hidden"
                  >
                    <option value="structured">Chuẩn 3 thư mục: 01_Hoa_Don, 02_Bang_Ke, 03_To_Khai (Khuyên dùng)</option>
                    <option value="by_month">Theo Tháng phát sinh (01_Hoa_Don/2026_09/...)</option>
                    <option value="by_seller">Theo MST & Tên Bên Bán (01_Hoa_Don/MST_Ten/...)</option>
                    <option value="flat">Gộp chung trong 01_Hoa_Don/</option>
                  </select>
                </div>
                <div>
                  <label className="block text-slate-600 mb-1 font-medium">Quy tắc đặt tên file hóa đơn:</label>
                  <select
                    value={namingPattern}
                    onChange={(e) => setNamingPattern(e.target.value as any)}
                    className="w-full h-8 px-2.5 text-xs bg-white border border-slate-200 rounded-md focus:border-blue-500 focus:outline-hidden"
                  >
                    <option value="standard">HD_[KýHiệu]_[SốHĐ]_[MST].pdf/.xml (Chuẩn CQT)</option>
                    <option value="readable">HD_[SốHĐ]_[TênBênBán].pdf/.xml (Dễ đọc)</option>
                    <option value="date_mst">[YYYYMMDD]_[MST]_[SốHĐ].pdf/.xml (Theo ngày lập)</option>
                  </select>
                </div>
              </div>
            </div>
          )}

          {/* Progress Bar & Status (active during or after process) */}
          {(isProcessing || completedZipBlob || overallProgress > 0) && (
            <div className="p-3 bg-slate-900 text-white rounded-lg space-y-2 border border-slate-800 shadow-inner">
              <div className="flex items-center justify-between text-xs">
                <span className="text-slate-300 flex items-center gap-2">
                  {isProcessing && <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-400" />}
                  {statusMessage}
                </span>
                <span className="font-semibold text-emerald-400 tabular-nums">{overallProgress}%</span>
              </div>
              <div className="w-full bg-slate-800 rounded-full h-2 overflow-hidden">
                <div
                  className="bg-gradient-to-r from-blue-500 via-indigo-500 to-emerald-500 h-full rounded-full transition-all duration-200"
                  style={{ width: `${overallProgress}%` }}
                />
              </div>
            </div>
          )}

          {/* REAL-TIME PROGRESS LIST (DANH SÁCH TIẾN TRÌNH TẢI) */}
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <div className="font-bold text-slate-800 flex items-center gap-1.5 uppercase tracking-wide text-xs">
                <FileText className="w-4 h-4 text-blue-600" />
                <span>Danh sách tiến trình tải chi tiết ({invoices.length} HĐ):</span>
              </div>

              {/* Filter tabs for the progress list */}
              <div className="flex items-center gap-1 bg-slate-100 p-0.5 rounded-lg text-[11px]">
                <button
                  type="button"
                  onClick={() => setFilterTab('all')}
                  className={`px-2 py-1 rounded-md font-medium transition-colors cursor-pointer ${
                    filterTab === 'all' ? 'bg-white text-slate-900 shadow-2xs font-semibold' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Tất cả ({itemsProgress.length})
                </button>
                <button
                  type="button"
                  onClick={() => setFilterTab('original')}
                  className={`px-2 py-1 rounded-md font-medium transition-colors cursor-pointer ${
                    filterTab === 'original' ? 'bg-emerald-600 text-white shadow-2xs font-semibold' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Gốc NCC ({originalSuccessCount})
                </button>
                <button
                  type="button"
                  onClick={() => setFilterTab('gdt')}
                  className={`px-2 py-1 rounded-md font-medium transition-colors cursor-pointer ${
                    filterTab === 'gdt' ? 'bg-blue-600 text-white shadow-2xs font-semibold' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Chuẩn CQT ({gdtSuccessCount})
                </button>
                {failedCount > 0 && (
                  <button
                    type="button"
                    onClick={() => setFilterTab('failed')}
                    className={`px-2 py-1 rounded-md font-medium transition-colors cursor-pointer ${
                      filterTab === 'failed' ? 'bg-red-600 text-white shadow-2xs font-semibold' : 'text-red-600 hover:text-red-700'
                    }`}
                  >
                    Lỗi ({failedCount})
                  </button>
                )}
              </div>
            </div>

            {/* Search filter input */}
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2.5" />
              <input
                type="text"
                placeholder="Tìm theo số HĐ, ký hiệu, MST hoặc tên bên bán..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full h-8 pl-8 pr-3 text-xs bg-slate-50 border border-slate-200 rounded-md focus:bg-white focus:border-blue-500 focus:outline-hidden"
              />
            </div>

            {/* Scrollable Progress Items Grid */}
            <div className="border border-slate-200 rounded-lg overflow-hidden max-h-64 sm:max-h-72 overflow-y-auto divide-y divide-slate-100 bg-white">
              {filteredItems.length === 0 ? (
                <div className="p-8 text-center text-slate-400 text-xs">
                  Không có hóa đơn nào khớp với bộ lọc tìm kiếm.
                </div>
              ) : (
                filteredItems.map((item) => {
                  const cleanShd = String(item.shdon || '').padStart(7, '0');
                  return (
                    <div 
                      key={item.id}
                      className={`p-2.5 flex items-center justify-between gap-3 text-xs transition-colors hover:bg-slate-50/80 ${
                        item.status === 'downloading_original' || item.status === 'generating_gdt'
                          ? 'bg-blue-50/50'
                          : item.status === 'success_original'
                            ? 'bg-emerald-50/20'
                            : ''
                      }`}
                    >
                      {/* Left: Invoice basic info */}
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span className="text-[11px] font-mono text-slate-400 w-6 text-right shrink-0">
                          #{item.index}
                        </span>

                        <span className={`px-1.5 py-0.5 rounded text-[10px] font-semibold shrink-0 uppercase ${
                          item.loaiHdon === 'purchase'
                            ? 'bg-blue-100 text-blue-800'
                            : 'bg-emerald-100 text-emerald-800'
                        }`}>
                          {item.loaiHdon === 'purchase' ? 'Mua vào' : 'Bán ra'}
                        </span>

                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <strong className="font-mono text-slate-900 font-bold">
                              {cleanShd}
                            </strong>
                            <span className="font-mono text-[11px] text-slate-500">
                              ({item.khhdon})
                            </span>
                            <span className="px-1.5 py-0.2 rounded bg-slate-100 text-slate-600 text-[10px] font-mono">
                              {item.provider}
                            </span>
                          </div>
                          <p className="text-[11px] text-slate-500 truncate max-w-xs sm:max-w-md mt-0.5" title={item.nbten}>
                            <span className="font-mono text-slate-700">{item.nbmst}</span> · {item.nbten}
                          </p>
                        </div>
                      </div>

                      {/* Right: Status badge & outcome */}
                      <div className="flex items-center gap-2 shrink-0">
                        <span className="font-mono text-[11px] font-semibold text-slate-700 hidden sm:inline-block">
                          {formatVND(item.amount)}
                        </span>

                        {/* Status tags */}
                        {item.status === 'pending' && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] bg-slate-100 text-slate-600 border border-slate-200">
                            <Clock className="w-3 h-3 text-slate-400" />
                            <span>Chờ tải</span>
                          </span>
                        )}

                        {(item.status === 'downloading_original' || item.status === 'checking_cache') && (
                          <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded text-[11px] bg-blue-50 text-blue-700 border border-blue-200 font-medium">
                            <Loader2 className="w-3 h-3 animate-spin text-blue-600" />
                            <span>Đang lấy gốc NCC...</span>
                          </span>
                        )}

                        {item.status === 'generating_gdt' && (
                          <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded text-[11px] bg-indigo-50 text-indigo-700 border border-indigo-200 font-medium">
                            <Loader2 className="w-3 h-3 animate-spin text-indigo-600" />
                            <span>Tạo chuẩn CQT...</span>
                          </span>
                        )}

                        {item.status === 'success_original' && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] bg-emerald-100 text-emerald-800 border border-emerald-300 font-bold" title={item.sourceName}>
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                            <span>Gốc NCC</span>
                          </span>
                        )}

                        {item.status === 'success_gdt' && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] bg-blue-100 text-blue-800 border border-blue-300 font-semibold" title="Bản thể hiện chuẩn Tổng cục Thuế (Nghị định 123/2020/NĐ-CP & Thông tư 78/2021/TT-BTC)">
                            <FileCheck className="w-3.5 h-3.5 text-blue-600" />
                            <span>Chuẩn CQT</span>
                          </span>
                        )}

                        {item.status === 'failed' && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] bg-red-100 text-red-800 border border-red-300 font-medium" title={item.error}>
                            <AlertCircle className="w-3 h-3 text-red-600" />
                            <span className="max-w-56 break-words">{item.error || 'Không tải được tệp'}</span>
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>

        {/* Modal Footer Controls */}
        <div className="bg-slate-50 px-5 py-3.5 border-t border-slate-200 flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="text-[11px] text-slate-500 flex items-center gap-2">
            <span>Đã xử lý:</span>
            <strong className="text-slate-800 font-mono">{successCount}/{invoices.length} HĐ</strong>
            {originalSuccessCount > 0 && (
              <span className="text-emerald-700 font-medium">({originalSuccessCount} gốc NCC)</span>
            )}
            {gdtSuccessCount > 0 && (
              <span className="text-blue-700 font-medium">({gdtSuccessCount} chuẩn CQT)</span>
            )}
          </div>

          <div className="flex items-center gap-2">
            {isProcessing ? (
              <>
                <button
                  type="button"
                  onClick={handleTogglePause}
                  className="h-8 px-3 text-xs font-medium text-slate-700 bg-white hover:bg-slate-100 rounded-lg border border-slate-300 transition-colors flex items-center gap-1.5 cursor-pointer"
                >
                  {isPaused ? <Play className="w-3.5 h-3.5 text-emerald-600" /> : <Pause className="w-3.5 h-3.5 text-amber-600" />}
                  <span>{isPaused ? 'Tiếp tục' : 'Tạm dừng'}</span>
                </button>

                <button
                  type="button"
                  onClick={handleCancel}
                  className="h-8 px-3 text-xs font-medium text-red-700 bg-red-50 hover:bg-red-100 rounded-lg border border-red-200 transition-colors flex items-center gap-1.5 cursor-pointer"
                >
                  <StopCircle className="w-3.5 h-3.5 text-red-600" />
                  <span>Dừng lại</span>
                </button>
              </>
            ) : completedZipBlob ? (
              <>
                <button
                  type="button"
                  onClick={onClose}
                  className="h-8 px-3.5 text-xs font-medium text-slate-700 bg-white hover:bg-slate-100 rounded-lg border border-slate-300 transition-colors cursor-pointer"
                >
                  Đóng
                </button>

                <button
                  type="button"
                  onClick={handleDownloadCompletedZipAgain}
                  className="h-8 px-4 text-xs font-bold text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg transition-colors shadow-xs flex items-center gap-2 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Tải lại file ZIP đã đóng gói</span>
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  onClick={onClose}
                  className="h-8 px-3.5 text-xs font-medium text-slate-700 bg-white hover:bg-slate-100 rounded-lg border border-slate-300 transition-colors cursor-pointer"
                >
                  Hủy bỏ
                </button>

                <button
                  type="button"
                  onClick={handleStartBatchDownload}
                  disabled={invoices.length === 0}
                  className="h-8 px-4 text-xs font-bold text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors shadow-xs disabled:opacity-50 flex items-center gap-2 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Bắt đầu tải hàng loạt ({invoices.length} HĐ)</span>
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
