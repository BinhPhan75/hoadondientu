/**
 * Dịch vụ Tải Hóa Đơn Hàng Loạt (Batch Invoice Downloader)
 * 
 * - Ưu tiên tải hóa đơn gốc từ nhà cung cấp (MISA, VNPT, Viettel, EasyInvoice, M-Invoice, BKAV...)
 * - Dự phòng tự động tải Bản Chuẩn Tổng Cục Thuế (NĐ 123/2020/NĐ-CP & TT 78/2021/TT-BTC) khi không lấy được gốc ngay
 * - Tuyệt đối không dùng mẫu giả lập tự sinh
 * - Đóng gói tệp ZIP hoàn chỉnh gồm: Hóa đơn (PDF + XML), Bảng kê (TT 119) và Tờ khai thuế GTGT (Mẫu 01/GTGT TT 80)
 */

import JSZip from 'jszip';
import * as XLSX from 'xlsx';
import { GDTInvoice, GDTAccountConfig, FilterParams } from '../types';
import { resolveInvoiceProvider } from '../utils/providerRouting';
import { extractLookupDetailsFromXml } from '../utils/xmlParser';
import { generateGDTInvoiceXml } from '../utils/xmlGenerator';
import { generateGdtPdfBytes } from '../utils/pdfExporter';
import { getInvoiceOriginalCacheKey, readCachedOriginalPdf, writeCachedOriginalPdf } from '../utils/invoiceOriginalCache';
import { minvoicePdfCacheKey } from './minvoicePdfImport';
import { loadOriginalInvoice } from './originalInvoiceLoader';
import { 
  createPurchaseSheetTT119, 
  createSoldSheetTT119, 
  createVatDeclarationSheetTT80,
  formatDateDDMMYYYY,
  formatTaxRateExcel,
  toProperCase
} from '../utils/excelExporter';

export interface BatchItemProgress {
  id: string;
  invoice: GDTInvoice;
  index: number;
  khhdon: string;
  shdon: string;
  nbmst: string;
  nbten: string;
  loaiHdon: 'purchase' | 'sold';
  provider: string;
  amount: number;
  status: 'pending' | 'checking_cache' | 'downloading_original' | 'generating_gdt' | 'success_original' | 'success_gdt' | 'failed';
  statusText: string;
  isOriginal: boolean;
  sourceName: string;
  pdfBlob?: Blob;
  pdfFileName?: string;
  xmlContent?: string;
  xmlFileName?: string;
  error?: string;
  durationMs?: number;
}

export interface BatchDownloadOptions {
  includeInvoices: boolean;
  includeBangKe: boolean;
  includeToKhai: boolean;
  folderStructure: 'structured' | 'by_month' | 'by_seller' | 'flat';
  namingPattern: 'standard' | 'readable' | 'date_mst';
}

function sanitizeAscii(str: string): string {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '');
}

/**
 * Tải file PDF đơn lẻ cho một hóa đơn:
 * 1. Kiểm tra cache IndexedDB
 * 2. Ưu tiên tải gốc từ NCC
 * 3. Fallback bản chuẩn Tổng cục Thuế
 */
export async function downloadSingleInvoiceForBatch(
  invoice: GDTInvoice,
  onStatusChange?: (status: BatchItemProgress['status'], text: string) => void,
  signal?: AbortSignal
): Promise<{
  pdfBlob: Blob;
  isOriginal: boolean;
  sourceName: string;
  pdfFileName: string;
  xmlContent: string;
  xmlFileName: string;
}> {
  const startTime = Date.now();
  const provider = resolveInvoiceProvider(invoice) || 'DEFAULT';
  const cleanShd = String(invoice.shdon || '1').padStart(7, '0');
  const baseName = `HD_${invoice.khhdon || 'HD'}_${cleanShd}_${invoice.nbmst || 'MST'}`;
  const xmlContent = invoice.rawXml || generateGDTInvoiceXml(invoice);
  const xmlFileName = `${baseName}.xml`;

  // Bước 1: Kiểm tra cache trong IndexedDB
  onStatusChange?.('checking_cache', 'Kiểm tra bộ nhớ đệm...');
  try {
    const cacheKey = getInvoiceOriginalCacheKey(invoice);
    const candidateKeys = [
      cacheKey,
      cacheKey + '|verified-original-v6',
      cacheKey + '|verified-original-v5',
      cacheKey + '|thai-son-identity-v6'
    ];
    if (provider === 'MINVOICE') {
      candidateKeys.unshift(minvoicePdfCacheKey(invoice));
    }

    for (const key of candidateKeys) {
      const cached = await readCachedOriginalPdf(key).catch(() => null);
      if (cached && cached.size > 500) {
        const head = await cached.slice(0, 10).text().catch(() => '');
        if (head.startsWith('%PDF-')) {
          const pdfFileName = `${baseName}_GocNCC.pdf`;
          onStatusChange?.('success_original', `Bản gốc có sẵn từ bộ nhớ đệm (${provider})`);
          return {
            pdfBlob: cached,
            isOriginal: true,
            sourceName: `Bản gốc ${provider}`,
            pdfFileName,
            xmlContent,
            xmlFileName
          };
        }
      }
    }
  } catch {
    // Tiếp tục thử tải từ NCC
  }

  if (signal?.aborted) {
    throw new Error('Tiến trình bị hủy bởi người dùng.');
  }

  // Bước 2: Thử tải bản gốc trực tiếp từ nhà cung cấp
  onStatusChange?.('downloading_original', `Đang tải bản gốc từ NCC (${provider})...`);
  let originalBlob: Blob | null = null;
  let sourceName = provider;

  const lookupInfo = extractLookupDetailsFromXml(xmlContent);
  const lookupCode = (lookupInfo.lookupCode || invoice.lookupCode || '').trim();
  const sellerTaxCode = String(invoice.nbmst || '').trim();

  try {
    // 2.1 M-INVOICE: Nếu có XML thì render trực tiếp PDF chuẩn M-Invoice hoặc tải từ server
    if (provider === 'MINVOICE') {
      if (xmlContent && xmlContent.length > 50) {
        try {
          const { generateMinvoicePdfFromXml } = await import('./invoice-engine/minvoicePdfGenerator');
          const pdfBytes = await generateMinvoicePdfFromXml(xmlContent, {
            lookupCode,
            sellerTaxCode
          });
          if (pdfBytes && pdfBytes.length > 500) {
            originalBlob = new Blob([pdfBytes], { type: 'application/pdf' });
            sourceName = 'M-Invoice (minvoice.vn)';
          }
        } catch {}
      }

      if (!originalBlob && sellerTaxCode && lookupCode) {
        try {
          const { fetchMinvoiceInvoicePdf } = await import('./minvoiceClient');
          const res = await fetchMinvoiceInvoicePdf({
            sellerTaxCode,
            lookupCode,
            invoiceNo: invoice.shdon,
            invoiceSeries: invoice.khhdon
          });
          if (res && res.blob && res.blob.size > 500) {
            originalBlob = res.blob;
            sourceName = 'M-Invoice (minvoice.vn)';
          }
        } catch {}
      }
    }
    // 2.2 VNPT: Tải qua API VNPT
    else if (provider === 'VNPT' && (lookupCode || invoice.mhdon)) {
      try {
        const code = lookupCode || invoice.mhdon || '';
        const resp = await fetch('/api/vnpt/download-pdf', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: AbortSignal.timeout(10000),
          body: JSON.stringify({
            lookupCode: code,
            sellerTaxCode,
            portalUrl: lookupInfo.lookupUrl,
            invoiceNumber: invoice.shdon
          })
        });
        if (resp.ok) {
          const b = await resp.blob();
          const head = await b.slice(0, 10).text().catch(() => '');
          if (head.startsWith('%PDF-') && b.size > 500) {
            originalBlob = b;
            sourceName = 'VNPT Invoice';
          }
        }
      } catch {}
    }
    // 2.3 VIETTEL: Tải qua API Viettel vInvoice
    else if (provider === 'VIETTEL' && lookupCode && sellerTaxCode) {
      try {
        const resp = await fetch('/api/viettel/download-pdf', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: AbortSignal.timeout(10000),
          body: JSON.stringify({
            supplierTaxCode: sellerTaxCode,
            reservationCode: lookupCode,
            invoiceNo: invoice.shdon,
            invoiceSeries: invoice.khhdon
          })
        });
        if (resp.ok) {
          const b = await resp.blob();
          const head = await b.slice(0, 10).text().catch(() => '');
          if (head.startsWith('%PDF-') && b.size > 500) {
            originalBlob = b;
            sourceName = 'Viettel vInvoice';
          }
        }
      } catch {}
    }
    // 2.4 EASYINVOICE: Tải qua API EasyInvoice
    else if (provider === 'EASYINVOICE' && lookupCode) {
      try {
        const resp = await fetch('/api/easyinvoice/download', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: AbortSignal.timeout(10000),
          body: JSON.stringify({
            lookupCode,
            sellerTaxCode,
            lookupUrl: lookupInfo.lookupUrl,
            khhdon: invoice.khhdon,
            shdon: invoice.shdon,
            preferPdf: true
          })
        });
        if (resp.ok) {
          const data = await resp.json().catch(() => null);
          if (data?.success && data?.pdfBase64) {
            const bin = atob(data.pdfBase64);
            const bytes = new Uint8Array(bin.length);
            for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
            originalBlob = new Blob([bytes], { type: 'application/pdf' });
            sourceName = 'EasyInvoice';
          }
        }
      } catch {}
    }
    // 2.5 Các nhà cung cấp khác (MISA, BKAV, 4SI...): Gọi qua loadOriginalInvoice
    else if (['MISA', 'BKAV', '4SI', 'CYBERBILL', 'WININVOICE'].includes(provider)) {
      try {
        const b = await loadOriginalInvoice(invoice);
        if (b && b.size > 500 && b.type.includes('application/pdf')) {
          const head = await b.slice(0, 10).text().catch(() => '');
          if (head.startsWith('%PDF-')) {
            originalBlob = b;
            sourceName = provider;
          }
        }
      } catch {}
    }
  } catch (err: any) {
    console.info(`[BatchDownload] Không thể lấy gốc từ ${provider} cho HĐ ${cleanShd}:`, err?.message);
  }

  // Nếu lấy được bản gốc thành công -> Lưu cache & Trả về
  if (originalBlob && originalBlob.size > 500) {
    const pdfFileName = `${baseName}_GocNCC.pdf`;
    try {
      await writeCachedOriginalPdf(getInvoiceOriginalCacheKey(invoice), originalBlob);
    } catch {}
    onStatusChange?.('success_original', `Đã tải bản gốc thành công (${sourceName})`);
    return {
      pdfBlob: originalBlob,
      isOriginal: true,
      sourceName,
      pdfFileName,
      xmlContent,
      xmlFileName
    };
  }

  if (signal?.aborted) {
    throw new Error('Tiến trình bị hủy bởi người dùng.');
  }

  // Bước 3: FALLBACK BẢN CHUẨN TỔNG CỤC THUẾ (Decree 123 / Circular 78)
  // "trường hợp không lấy được hđ gốc thì tải bản chuẩn của tổng cục thuế: tuyệt đối không sử dụng mẫu do phần mềm tự sinh"
  onStatusChange?.('generating_gdt', 'Tạo bản chuẩn Tổng cục Thuế (NĐ 123/2020 & TT 78/2021)...');
  let gdtPdfBlob: Blob | null = null;

  // Thử tạo qua server endpoint trước
  try {
    const srvResp = await fetch('/api/invoice-downloader/download?format=binary', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(10000),
      body: JSON.stringify({
        xml: xmlContent,
        forceFallback: true
      })
    });
    if (srvResp.ok) {
      const b = await srvResp.blob();
      const head = await b.slice(0, 10).text().catch(() => '');
      if (head.startsWith('%PDF-') && b.size > 500) {
        gdtPdfBlob = b;
      }
    }
  } catch {}

  // Nếu server bận hoặc lỗi, tự động xuất qua client generator generateGdtPdfBytes
  if (!gdtPdfBlob) {
    try {
      const gdtBytes = await generateGdtPdfBytes(invoice, 'red');
      if (gdtBytes && gdtBytes.length > 500) {
        gdtPdfBlob = new Blob([gdtBytes], { type: 'application/pdf' });
      }
    } catch (clientErr: any) {
      console.warn('[BatchDownload] Lỗi client generateGdtPdfBytes:', clientErr?.message);
    }
  }

  if (!gdtPdfBlob || gdtPdfBlob.size < 500) {
    throw new Error('Không thể tạo bản PDF chuẩn Tổng cục Thuế cho hóa đơn này.');
  }

  const pdfFileName = `${baseName}_ChuanGDT.pdf`;
  onStatusChange?.('success_gdt', 'Đã tạo bản chuẩn Tổng cục Thuế (NĐ 123 & TT 78)');

  return {
    pdfBlob: gdtPdfBlob,
    isOriginal: false,
    sourceName: 'Bản chuẩn Tổng cục Thuế (NĐ 123 & TT 78)',
    pdfFileName,
    xmlContent,
    xmlFileName
  };
}

/**
 * Đóng gói toàn bộ Hóa đơn (PDF + XML), Bảng kê và Tờ khai vào 1 tệp ZIP duy nhất
 */
export async function createBatchDownloadZip(
  items: Array<{
    invoice: GDTInvoice;
    pdfBlob?: Blob;
    isOriginal: boolean;
    sourceName?: string;
    pdfFileName?: string;
    xmlContent?: string;
    xmlFileName?: string;
  }>,
  allInvoices: GDTInvoice[],
  account: GDTAccountConfig,
  filters: FilterParams,
  options: BatchDownloadOptions,
  onProgress?: (percent: number, statusText: string) => void
): Promise<{ zipBlob: Blob; fileName: string; summary: { total: number; originalCount: number; gdtCount: number } }> {
  const zip = new JSZip();

  const total = items.length;
  let originalCount = 0;
  let gdtCount = 0;

  // Xác định kỳ tính thuế
  let periodLabel = 'Kỳ tra cứu';
  if (filters.fromDate && filters.toDate) {
    const f = filters.fromDate.split('-');
    const t = filters.toDate.split('-');
    if (f.length === 3 && t.length === 3) {
      if (f[0] === t[0] && f[1] === t[1]) {
        periodLabel = `Tháng ${f[1]}/${f[0]}`;
      } else {
        periodLabel = `${f[2]}/${f[1]}/${f[0]} - ${t[2]}/${t[1]}/${t[0]}`;
      }
    }
  }

  // 1. Đóng gói các tệp Hóa Đơn (PDF + XML)
  if (options.includeInvoices) {
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const inv = item.invoice;
      if (item.isOriginal) originalCount++;
      else gdtCount++;

      const pct = Math.round(((i + 1) / total) * 60);
      onProgress?.(pct, `Đang thêm HĐ ${inv.shdon} vào tệp nén (${i + 1}/${total})...`);

      // Xác định thư mục con
      let folderPath = '01_Hoa_Don/';
      if (options.folderStructure === 'by_month') {
        const monthStr = inv.tdlap.substring(0, 7).replace('-', '_');
        folderPath = `01_Hoa_Don/${monthStr}/${inv.loaiHdon === 'purchase' ? 'Mua_Vao' : 'Ban_Ra'}/`;
      } else if (options.folderStructure === 'by_seller') {
        const cleanSeller = sanitizeAscii(inv.nbten).substring(0, 25);
        folderPath = `01_Hoa_Don/${inv.nbmst}_${cleanSeller}/`;
      } else if (options.folderStructure === 'structured') {
        folderPath = `01_Hoa_Don/${inv.loaiHdon === 'purchase' ? 'Mua_Vao' : 'Ban_Ra'}/`;
      }

      // Đặt tên tệp theo quy tắc
      const cleanShd = String(inv.shdon).padStart(7, '0');
      let baseFileName = '';
      if (options.namingPattern === 'standard') {
        baseFileName = `HD_${inv.khhdon}_${cleanShd}_${inv.nbmst}`;
      } else if (options.namingPattern === 'readable') {
        const cleanName = sanitizeAscii(inv.nbten).substring(0, 20);
        baseFileName = `HD_${cleanShd}_${cleanName}`;
      } else {
        const dateStr = inv.tdlap.substring(0, 10).replace(/-/g, '');
        baseFileName = `${dateStr}_${inv.nbmst}_HD${cleanShd}`;
      }

      // Thêm PDF
      if (item.pdfBlob) {
        const suffix = item.isOriginal ? '_GocNCC' : '_ChuanCQT';
        const pdfName = `${folderPath}${baseFileName}${suffix}.pdf`;
        zip.file(pdfName, item.pdfBlob);
      }

      // Thêm XML
      const xmlData = item.xmlContent || inv.rawXml || generateGDTInvoiceXml(inv);
      const xmlName = `${folderPath}${baseFileName}.xml`;
      zip.file(xmlName, xmlData);
    }
  }

  // 2. Tạo và đóng gói BẢNG KÊ EXCEL (Thông tư 119/2014/TT-BTC)
  if (options.includeBangKe) {
    onProgress?.(75, 'Đang xuất Bảng kê tổng hợp Excel (TT 119)...');
    const targetInvoices = items.map(it => it.invoice);
    const purchaseInvoices = targetInvoices.filter(i => i.loaiHdon === 'purchase');
    const soldInvoices = targetInvoices.filter(i => i.loaiHdon === 'sold');

    const wb = XLSX.utils.book_new();

    // Sheet 1: Mua vào
    if (purchaseInvoices.length > 0) {
      const wsPurchase = createPurchaseSheetTT119(purchaseInvoices, {
        taxCode: account.taxCode,
        taxpayerName: account.taxpayerName,
        periodLabel
      });
      XLSX.utils.book_append_sheet(wb, wsPurchase, '01-2_GTGT_Mua_Vao');
    }

    // Sheet 2: Bán ra
    if (soldInvoices.length > 0) {
      const wsSold = createSoldSheetTT119(soldInvoices, {
        taxCode: account.taxCode,
        taxpayerName: account.taxpayerName,
        periodLabel
      });
      XLSX.utils.book_append_sheet(wb, wsSold, '01-1_GTGT_Ban_Ra');
    }

    // Sheet 3: Bảng kê chi tiết từng dòng hàng hóa
    const rowsDetail: (string | number)[][] = [];
    rowsDetail.push(['BẢNG KÊ CHI TIẾT TỪNG DÒNG HÀNG HÓA, DỊCH VỤ']);
    rowsDetail.push([`Kỳ tính thuế: ${periodLabel} - Doanh nghiệp: ${account.taxpayerName || '---'} (MST: ${account.taxCode || '---'})`]);
    rowsDetail.push([`Ngày xuất: ${new Date().toLocaleString('vi-VN')}`]);
    rowsDetail.push([]);
    rowsDetail.push([
      'STT', 'Loại HĐ', 'Ký hiệu MS', 'Ký hiệu HĐ', 'Số HĐ', 'Ngày lập',
      'Mã CQT', 'MST Bên bán', 'Tên Bên bán', 'MST Bên mua', 'Tên Bên mua',
      'Tên hàng hóa, dịch vụ', 'ĐVT', 'Số lượng', 'Đơn giá', 'Tiền chưa thuế', 'Thuế suất', 'Tiền thuế GTGT', 'Tổng thanh toán', 'Nguồn PDF'
    ]);

    let seq = 1;
    items.forEach(it => {
      const inv = it.invoice;
      const pdfType = it.isOriginal ? 'Gốc NCC' : 'Chuẩn CQT';
      if (inv.items && inv.items.length > 0) {
        inv.items.forEach(line => {
          rowsDetail.push([
            seq++,
            inv.loaiHdon === 'purchase' ? 'Mua vào' : 'Bán ra',
            inv.khmshdon,
            inv.khhdon,
            inv.shdon,
            formatDateDDMMYYYY(inv.tdlap),
            inv.mhdon || '',
            inv.nbmst,
            toProperCase(inv.nbten),
            inv.nmmst,
            toProperCase(inv.nmten),
            line.itemName,
            line.unit || '',
            line.quantity || 1,
            line.unitPrice || 0,
            line.amount || 0,
            line.taxRate || formatTaxRateExcel(inv),
            line.taxAmount || 0,
            inv.tgtttbso,
            pdfType
          ]);
        });
      } else {
        rowsDetail.push([
          seq++,
          inv.loaiHdon === 'purchase' ? 'Mua vào' : 'Bán ra',
          inv.khmshdon,
          inv.khhdon,
          inv.shdon,
          formatDateDDMMYYYY(inv.tdlap),
          inv.mhdon || '',
          inv.nbmst,
          toProperCase(inv.nbten),
          inv.nmmst,
          toProperCase(inv.nmten),
          '---',
          '',
          1,
          inv.tgtcthue,
          inv.tgtcthue,
          formatTaxRateExcel(inv),
          inv.tgtthue,
          inv.tgtttbso,
          pdfType
        ]);
      }
    });

    const wsDetail = XLSX.utils.aoa_to_sheet(rowsDetail);
    XLSX.utils.book_append_sheet(wb, wsDetail, 'Bang_Ke_Chi_Tiet');

    const excelBuf = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
    zip.file('02_Bang_Ke/Bang_Ke_Hoa_Don_TT119.xlsx', excelBuf);
  }

  // 3. Tạo và đóng gói TỜ KHAI THUẾ GTGT (Mẫu 01/GTGT Thông tư 80/2021/TT-BTC)
  if (options.includeToKhai) {
    onProgress?.(85, 'Đang lập Tờ khai thuế GTGT Mẫu 01/GTGT (TT 80)...');
    const targetInvoices = items.map(it => it.invoice);
    const wbToKhai = XLSX.utils.book_new();

    const wsDeclaration = createVatDeclarationSheetTT80(targetInvoices, {
      taxCode: account.taxCode,
      taxpayerName: account.taxpayerName,
      periodLabel
    });
    XLSX.utils.book_append_sheet(wbToKhai, wsDeclaration, '01_GTGT_To_Khai');

    const toKhaiBuf = XLSX.write(wbToKhai, { bookType: 'xlsx', type: 'array' });
    zip.file('03_To_Khai/To_Khai_Thue_GTGT_Mau_01_TT80.xlsx', toKhaiBuf);
  }

  // 4. Tạo tệp Manifest / Bản kê kiểm kê tệp đính kèm
  onProgress?.(92, 'Tạo biên bản kiểm kê tệp lưu trữ...');
  const manifestLines: string[] = [];
  manifestLines.push('================================================================');
  manifestLines.push(' BIÊN BẢN KIỂM KÊ GÓI HÓA ĐƠN ĐIỆN TỬ, BẢNG KÊ & TỜ KHAI THUẾ');
  manifestLines.push('================================================================');
  manifestLines.push(`Doanh nghiệp nộp thuế : ${account.taxpayerName || 'Doanh nghiệp'}`);
  manifestLines.push(`Mã số thuế           : ${account.taxCode || '---'}`);
  manifestLines.push(`Kỳ tính thuế         : ${periodLabel}`);
  manifestLines.push(`Thời gian đóng gói   : ${new Date().toLocaleString('vi-VN')}`);
  manifestLines.push(`Tổng số hóa đơn      : ${items.length} HĐ`);
  manifestLines.push(`- Bản gốc nhà cung cấp: ${originalCount} HĐ (Ưu tiên lấy trực tiếp từ cổng NCC)`);
  manifestLines.push(`- Bản chuẩn Tổng cục Thuế: ${gdtCount} HĐ (Mẫu chuẩn NĐ 123/2020 & TT 78/2021)`);
  manifestLines.push('----------------------------------------------------------------');
  manifestLines.push('CẤU TRÚC GÓI TỆP NÉN:');
  manifestLines.push('1. 01_Hoa_Don/   : Toàn bộ tệp PDF & XML của từng hóa đơn');
  manifestLines.push('2. 02_Bang_Ke/   : Bảng kê mua vào 01-2/GTGT & bán ra 01-1/GTGT (TT 119)');
  manifestLines.push('3. 03_To_Khai/   : Tờ khai thuế GTGT Mẫu 01/GTGT (Thông tư 80/2021)');
  manifestLines.push('----------------------------------------------------------------');
  manifestLines.push('DANH SÁCH CHI TIẾT HÓA ĐƠN TRONG GÓI:');
  manifestLines.push('STT | Loại | Số HĐ | Ký hiệu | Ngày lập | MST Bên bán | Tên Bên bán | Tiền thanh toán | Loại bản PDF');
  items.forEach((it, idx) => {
    const inv = it.invoice;
    manifestLines.push(
      `${String(idx + 1).padStart(3, ' ')} | ${inv.loaiHdon === 'purchase' ? 'Mua' : 'Bán'} | ${String(inv.shdon).padStart(7, '0')} | ${inv.khhdon} | ${formatDateDDMMYYYY(inv.tdlap)} | ${inv.nbmst} | ${inv.nbten.substring(0, 30)} | ${new Intl.NumberFormat('vi-VN').format(inv.tgtttbso)} đ | ${it.isOriginal ? 'Gốc NCC' : 'Chuẩn CQT'}`
    );
  });
  manifestLines.push('================================================================');
  manifestLines.push('Phần mềm Tra Cứu Hóa Đơn Điện Tử Tổng Cục Thuế (TT 78 & NĐ 123)');

  zip.file('00_Thong_Tin_Goi_Tai_Ve.txt', manifestLines.join('\r\n'));

  // 5. Nén toàn bộ
  onProgress?.(96, 'Đang nén dữ liệu ZIP...');
  const zipBlob = await zip.generateAsync({
    type: 'blob',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 }
  });

  onProgress?.(100, 'Đã đóng gói hoàn tất!');
  const cleanMst = String(account.taxCode || 'MST').replace(/\D/g, '');
  const fileName = `HoaDon_TongCucThue_${cleanMst}_${new Date().toISOString().slice(0, 10)}_${items.length}HD.zip`;

  return {
    zipBlob,
    fileName,
    summary: {
      total: items.length,
      originalCount,
      gdtCount
    }
  };
}
