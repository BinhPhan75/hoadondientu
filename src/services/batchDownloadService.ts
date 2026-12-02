/**
 * Dịch vụ Tải Hóa Đơn Hàng Loạt (Batch Invoice Downloader)
 * 
 * - Ưu tiên tải hóa đơn gốc từ nhà cung cấp (MISA, VNPT, Viettel, EasyInvoice, M-Invoice, BKAV...)
 * - Dự phòng tự động tải Bản Chuẩn Tổng Cục Thuế (NĐ 123/2020/NĐ-CP & TT 78/2021/TT-BTC) khi không lấy được gốc ngay
 * - Tuyệt đối không dùng mẫu giả lập tự sinh
 * - Đóng gói tệp ZIP hoàn chỉnh gồm: Hóa đơn (PDF + XML), Bảng kê (TT 119) và Tờ khai thuế GTGT (Mẫu 01/GTGT TT 80)
 */

import JSZip from 'jszip';
import { downloadGdtExport } from './gdtOriginalExport';
import { winIssuerPdf } from './winIssuerPdf';
import * as XLSX from 'xlsx';
import { GDTInvoice, GDTAccountConfig, FilterParams } from '../types';
import { resolveInvoiceProvider } from '../utils/providerRouting';
import { extractLookupDetailsFromXml } from '../utils/xmlParser';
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
  includePdf: boolean;
  includeXml: boolean;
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
  signal?: AbortSignal,
  pdfRequested = true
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
  const xmlContent = invoice.rawXml || '';
  const xmlFileName = `${baseName}.xml`;

  // Bước 1: Kiểm tra cache trong IndexedDB
  onStatusChange?.('checking_cache', 'Kiểm tra bộ nhớ đệm...');
  if (pdfRequested) try {
    const cacheKey = getInvoiceOriginalCacheKey(invoice);
    const candidateKeys = provider === 'MINVOICE' ? [minvoicePdfCacheKey(invoice)]
      : provider === 'MISA' ? [cacheKey + '|verified-original-v5']
      : provider === 'THAISON' ? [cacheKey + '|thai-son-identity-v6'] : [cacheKey];

    for (const key of candidateKeys) {
      let cached = await readCachedOriginalPdf(key).catch(() => null);
      if (provider === 'WININVOICE' && cached?.type.includes('zip')) {
        cached = await winIssuerPdf(await JSZip.loadAsync(await cached.arrayBuffer()), invoice);
      }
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

  if (pdfRequested) try {
    if (provider === 'MINVOICE') {
      if (sellerTaxCode && lookupCode) {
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
    else if (provider !== 'DEFAULT' && provider !== 'UNKNOWN' && provider !== 'GENERIC') {
      try {
        if (provider === 'WININVOICE' && !invoice.rawXml) {
          const session = JSON.parse(sessionStorage.getItem('gdt_session_tokens') || '{}');
          if (session.token) {
            const response = await fetch('/api/gdt/invoice-detail', {
              method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ invoice, token: session.token, cookieHeader: session.cookieHeader }), signal
            });
            if (response.ok) invoice = (await response.json()).invoice || invoice;
          }
        }
        const b = await loadOriginalInvoice(invoice);
        if (provider === 'WININVOICE' && b.type.includes('zip')) {
          originalBlob = await winIssuerPdf(await JSZip.loadAsync(await b.arrayBuffer()), invoice);
        }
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
  if (originalBlob && (await originalBlob.slice(0, 5).text()) === '%PDF-') {
    const pdfFileName = `${baseName}_GocNCC.pdf`;
    try {
      if (provider !== 'WININVOICE') await writeCachedOriginalPdf(provider === 'MINVOICE' ? minvoicePdfCacheKey(invoice) : getInvoiceOriginalCacheKey(invoice), originalBlob);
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

  onStatusChange?.('generating_gdt', 'Đang tải tệp xuất từ Cổng Thuế...');
  const session = JSON.parse(sessionStorage.getItem('gdt_session_tokens') || '{}');
  const { blob, extension } = await downloadGdtExport(pdfRequested ? { ...invoice, rawXml: undefined } : invoice, session, signal);
  onStatusChange?.('success_gdt', 'Đã nhận tệp gốc từ Cổng Thuế.');
  return {
    pdfBlob: blob, isOriginal: false, sourceName: 'Tệp xuất từ Cổng Thuế',
    pdfFileName: baseName + '_GDT.' + extension, xmlContent: '', xmlFileName
  };
}

/**
 * Đóng gói toàn bộ Hóa đơn (PDF + XML), Bảng kê và Tờ khai vào 1 tệp ZIP duy nhất
 */
export async function selectedInvoiceFiles(invoice: GDTInvoice, options: { includePdf: boolean; includeXml: boolean }, progress: Parameters<typeof downloadSingleInvoiceForBatch>[1]) {
  let result;
  try {
    result = await downloadSingleInvoiceForBatch(invoice, progress, undefined, options.includePdf);
  } catch (error) {
    if (!options.includePdf) throw error;
    result = { pdfBlob: undefined, isOriginal: false, sourceName: '', pdfFileName: '', xmlContent: invoice.rawXml || '', xmlFileName: '' };
  }
  let pdfBlob = result.pdfBlob?.type.includes('pdf') ? result.pdfBlob : undefined;
  let xmlContent = options.includeXml ? result.xmlContent : '';
  async function unpack(blob: Blob) {
    if (blob.type.includes('xml')) xmlContent = await blob.text();
    if (!blob.type.includes('zip')) return;
    const archive = await JSZip.loadAsync(await blob.arrayBuffer());
    const files = Object.values(archive.files).filter(file => !file.dir);
    const pdfs = files.filter(file => /\.pdf$/i.test(file.name));
    if (options.includePdf && !pdfBlob && pdfs.length === 1) {
      const bytes = await pdfs[0].async('arraybuffer');
      if (new TextDecoder().decode(bytes.slice(0, 5)) === '%PDF-') pdfBlob = new Blob([bytes], { type: 'application/pdf' });
    }
    const xml = files.filter(file => /\.xml$/i.test(file.name));
    if (!xmlContent && xml.length === 1) xmlContent = await xml[0].async('string');
  }
  if (result.pdfBlob) await unpack(result.pdfBlob);
  if (options.includeXml && !xmlContent && result.isOriginal) {
    const session = JSON.parse(sessionStorage.getItem('gdt_session_tokens') || '{}');
    await unpack((await downloadGdtExport(invoice, session)).blob);
  }
  if (options.includePdf && !pdfBlob) {
    progress?.('generating_gdt', 'Đang xuất PDF từ bản hiển thị GDT...');
    let detail = invoice;
    const rawXml = xmlContent || invoice.rawXml;
    if (rawXml) {
      const { parseGDTInvoiceXml } = await import('../utils/xmlParser');
      const parsed = parseGDTInvoiceXml(rawXml);
      detail = { ...invoice, ...parsed, id: invoice.id, items: parsed.items?.length ? parsed.items : invoice.items };
    } else {
      const session = JSON.parse(sessionStorage.getItem('gdt_session_tokens') || '{}');
      if (session.token) {
        try {
          const response = await fetch('/api/gdt/invoice-detail', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ invoice, token: session.token, cookieHeader: session.cookieHeader }),
            signal: AbortSignal.timeout(45000)
          });
          if (response.ok) detail = (await response.json()).invoice || invoice;
        } catch { /* The detail viewer can also display the previously loaded invoice. */ }
      }
    }
    const { generateGdtPdfBytes } = await import('../utils/pdfExporter');
    const bytes = await generateGdtPdfBytes(detail);
    if (!bytes?.length) throw new Error('Không xuất được PDF từ bản hiển thị GDT.');
    pdfBlob = new Blob([new Uint8Array(bytes)], { type: 'application/pdf' });
    result.sourceName = 'Bản hiển thị GDT';
    result.isOriginal = false;
    result.pdfFileName = `HD_${invoice.khhdon}_${invoice.shdon}_GDT.pdf`;
    xmlContent ||= detail.rawXml || '';
  }
  if (options.includeXml && !xmlContent) throw new Error('Nguồn hóa đơn chưa cung cấp XML.');
  return { ...result, pdfBlob, xmlContent };
}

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
  if (options.includePdf || options.includeXml) {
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
      if (options.includePdf && item.pdfBlob?.type.includes('pdf')) {
        const suffix = item.isOriginal ? '_GocNCC' : '_ChuanCQT';
        const extension = item.isOriginal || item.pdfBlob.type.includes('pdf') ? 'pdf' : item.pdfBlob.type.includes('zip') ? 'zip' : 'xml';
        if (zip.file(folderPath + baseFileName + suffix + '.' + extension) || zip.file(folderPath + baseFileName + '.xml')) {
          baseFileName += '_' + (i + 1);
        }
        const pdfName = `${folderPath}${baseFileName}${suffix}.${extension}`;
        zip.file(pdfName, await item.pdfBlob.arrayBuffer());
      }

      // Thêm XML
      if (options.includeXml && item.xmlContent) {
        let xmlName = folderPath + baseFileName + '.xml';
        if (zip.file(xmlName)) xmlName = folderPath + baseFileName + '_' + (i + 1) + '.xml';
        zip.file(xmlName, item.xmlContent);
      }
    }
  }

  // 2. Tạo và đóng gói BẢNG KÊ EXCEL (Thông tư 119/2014/TT-BTC)
  if (options.includeBangKe) {
    onProgress?.(75, 'Đang xuất Bảng kê tổng hợp Excel (TT 119)...');
    const targetInvoices = allInvoices;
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
    const targetInvoices = allInvoices;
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


  // 5. Nén toàn bộ
  if (!Object.values(zip.files).some(file => !file.dir)) throw new Error('Không có tệp nào thuộc định dạng đã chọn.');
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
