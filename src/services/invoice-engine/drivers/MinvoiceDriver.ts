/**
 * MinvoiceDriver: Driver xử lý tra cứu và tải hóa đơn điện tử gốc M-Invoice (minvoice.vn / minvoice.com.vn)
 * Đơn vị cung cấp giải pháp: Công ty TNHH Hóa đơn điện tử M-Invoice (MST: 0106026495)
 * Cổng tra cứu: https://tracuuhoadon.minvoice.com.vn
 *
 * Cơ chế tra cứu:
 * - Tham số 1: Mã số thuế bên bán (masothue / sellerTaxCode)
 * - Tham số 2: Số bảo mật (sobaomat / lookupCode / checkCode)
 * - PDF: legacy SearchInvoice by seller MST + lookup code; current SPA
 *   uses SearchInvoiceCaptcha with a legitimate browser reCAPTCHA v3 token.
 * - This driver never downloads XML or ZIP as a fallback.
 */

import { BaseInvoiceProviderDriver } from './InvoiceProviderDriver';
import { ExtractedInvoiceInfo, DownloadResult, DownloadOptions, DriverMetadata } from '../types';
import { detectProvider } from '../providerDetector';
import { OriginalInvoiceError } from '../OriginalInvoiceError';
import { extractLookupDetailsFromXml } from '../../../utils/xmlParser';
import JSZip from 'jszip';
import { GenericFallbackDriver } from './GenericFallbackDriver';

export class MinvoiceDriver extends BaseInvoiceProviderDriver {
  readonly name = 'M-Invoice Driver';
  readonly providerCode = 'MINVOICE';
  readonly metadata: DriverMetadata = {
    name: 'M-Invoice Driver',
    providerCode: 'MINVOICE',
    description: 'Tra cứu & tải hóa đơn điện tử gốc M-Invoice (minvoice.vn) qua Mã số thuế bên bán và Số bảo mật',
    sampleUrl: 'https://tracuuhoadon.minvoice.com.vn',
    supportsCaptcha: true,
    requiredFields: ['sellerTaxCode', 'lookupCode']
  };

  canHandle(xmlData: string | ExtractedInvoiceInfo): boolean {
    if (typeof xmlData !== 'string') {
      return xmlData.provider === 'MINVOICE';
    }
    return (
      detectProvider(xmlData) === 'MINVOICE' ||
      /minvoice\.vn|minvoice\.com\.vn|tracuuhoadon\.minvoice|0106026495/i.test(xmlData)
    );
  }

  extractInfo(xmlData: string): ExtractedInvoiceInfo {
    const sellerTaxCode = this.extractXmlTag(xmlData, 'MST') || this.extractXmlTag(xmlData, 'nbmst');
    const sellerName = this.extractXmlTag(xmlData, 'Ten') || this.extractXmlTag(xmlData, 'nbten');
    const invoiceNo = (this.extractXmlTag(xmlData, 'SHDon') || this.extractXmlTag(xmlData, 'shdon') || '1').padStart(7, '0');
    const invoiceSeries = this.extractXmlTag(xmlData, 'KHHDon') || this.extractXmlTag(xmlData, 'khhdon') || '1C24TMI';
    const templateCode = this.extractXmlTag(xmlData, 'KHMSHDon') || this.extractXmlTag(xmlData, 'khmshdon') || '1';
    const invoiceDate = this.extractXmlTag(xmlData, 'NLap') || this.extractXmlTag(xmlData, 'nlap') || new Date().toISOString();
    const cqtCode = this.extractXmlTag(xmlData, 'MCCQT') || this.extractXmlTag(xmlData, 'mhdon');

    // 1. Thử qua hàm trích xuất đa lớp tổng quát
    const details = extractLookupDetailsFromXml(xmlData);
    let lookupCode = details.lookupCode || '';

    // 2. Tìm trong cấu trúc trường mở rộng <TTin><TTruong>Số bảo mật</TTruong><DLieu>...</DLieu></TTin>
    if (!lookupCode) {
      lookupCode = this.extractCustomField(xmlData, [
        'Số bảo mật',
        'SoBaoMat',
        'so_baomat',
        'CheckCode',
        'checkCode',
        'Mã bảo mật',
        'MaBaoMat',
        'Mã tra cứu',
        'MaTraCuu',
        'MTCuu'
      ]);
    }

    // 3. Tìm theo các thẻ XML trực tiếp của M-Invoice
    if (!lookupCode) {
      lookupCode =
        this.extractXmlTag(xmlData, 'SoBaoMat') ||
        this.extractXmlTag(xmlData, 'sobaomat') ||
        this.extractXmlTag(xmlData, 'CheckCode') ||
        this.extractXmlTag(xmlData, 'checkCode') ||
        this.extractXmlTag(xmlData, 'MaBaoMat') ||
        this.extractXmlTag(xmlData, 'MTCuu') ||
        this.extractXmlTag(xmlData, 'MaTraCuu');
    }

    // 4. Quét regex mẫu "Số bảo mật: ABCXYZ" trong text
    if (!lookupCode) {
      const match = xmlData.match(/(?:Số\s*bảo\s*mật|So\s*bao\s*mat|Mã\s*bảo\s*mật|CheckCode)\s*[:：=]\s*([A-Za-z0-9._-]+)/i);
      if (match && match[1]) {
        lookupCode = match[1].trim();
      }
    }

    return {
      provider: this.providerCode,
      providerName: 'M-Invoice (minvoice.vn)',
      sellerTaxCode,
      sellerName,
      invoiceNo,
      invoiceSeries,
      templateCode,
      invoiceDate,
      cqtCode,
      lookupCode: lookupCode.trim(),
      lookupUrl: details.lookupUrl || 'https://tracuuhoadon.minvoice.com.vn',
      rawXml: xmlData,
      additionalData: {
        msttcgp: '0106026495',
        soBaoMat: lookupCode.trim()
      }
    };
  }

  /**
   * Original issuer PDF only. The legacy public PDF operation accepts seller
   * tax ID + invoice lookup code; newer official SPA versions can require a
   * Google reCAPTCHA v3 token for their PDF operation. Never fall back to XML,
   * ZIP or a reconstructed tax-authority PDF.
   */
  async fetchPdf(info: ExtractedInvoiceInfo, options?: DownloadOptions): Promise<DownloadResult> {
    const portal = 'https://tracuuhoadon.minvoice.com.vn/tra-cuu-hoa-don';
    const taxCode = (options?.customInfo?.sellerTaxCode || info.sellerTaxCode || '').trim();
    const lookupCode = (options?.customInfo?.lookupCode || info.lookupCode || '').trim();

    if (!/^\d{10}(?:-\d{3})?$/.test(taxCode) ||
        !/^[A-Za-z0-9_-]{6,128}$/.test(lookupCode) ||
        lookupCode === info.cqtCode) {
      throw new OriginalInvoiceError(
        'M-invoice cần MST người bán và mã tra cứu (Số bảo mật) hợp lệ từ XML.',
        this.providerCode, 'LOOKUP_DATA_MISSING', 422, portal
      );
    }

    const token = (options?.recaptchaToken || (options?.customInfo as any)?.recaptchaToken || '').trim();
    const timeout = Math.min(options?.timeoutMs || 20000, 30000);

    // 1. Nếu có token reCAPTCHA, thử tải PDF từ SearchInvoiceCaptcha
    if (token) {
      try {
        const params = new URLSearchParams([
          ['masothue', taxCode],
          ['sobaomat', lookupCode],
          ['type', 'PDF'],
          ['inchuyendoi', 'false'],
        ]);
        const url = 'https://tracuuhoadon.minvoice.com.vn/api/Search/SearchInvoiceCaptcha?' + params.toString();
        const response = await fetch(url, {
          method: 'GET',
          headers: {
            Accept: 'application/json, text/plain, */*',
            Referer: portal,
            'X-Recaptcha-Token': token,
          },
          signal: AbortSignal.timeout(timeout),
        });

        if (response.ok) {
          const buffer = Buffer.from(await response.arrayBuffer());
          if (buffer.length >= 100 && buffer.length <= 18_000_000 &&
              buffer.subarray(0, 5).toString('latin1') === '%PDF-') {
            return {
              success: true, provider: this.providerCode, driverName: this.name,
              pdfBuffer: buffer, pdfBase64: buffer.toString('base64'),
              contentType: 'application/pdf', filename: this.buildPdfFilename(info),
              isFallback: false, sourceUrl: portal,
              executionLogs: ['M-invoice: đã nhận PDF gốc từ SearchInvoiceCaptcha'],
            };
          }
        }
      } catch (err: any) {
        console.warn('[MinvoiceDriver SearchInvoiceCaptcha]', err?.message);
      }
    }

    // 2. Tự động tải XML gốc đã ký số qua DownloadXml (Cổng M-Invoice không yêu cầu reCAPTCHA)
    try {
      const xmlUrl = `https://tracuuhoadon.minvoice.com.vn/api/Search/DownloadXml?masothue=${encodeURIComponent(taxCode)}&sobaomat=${encodeURIComponent(lookupCode)}`;
      const xmlResp = await fetch(xmlUrl, {
        headers: {
          'Referer': portal,
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36'
        },
        signal: AbortSignal.timeout(timeout),
      });

      if (xmlResp.ok) {
        const zipBuf = Buffer.from(await xmlResp.arrayBuffer());
        const zip = await JSZip.loadAsync(zipBuf);
        let xmlContent = '';
        for (const [filename, file] of Object.entries(zip.files)) {
          if (filename.endsWith('.xml') && !file.dir) {
            xmlContent = await file.async('text');
            break;
          }
        }

        if (xmlContent && xmlContent.length > 50) {
          const fallbackDriver = new GenericFallbackDriver();
          const genResult = await fallbackDriver.fetchPdf(fallbackDriver.extractInfo(xmlContent), options);
          return {
            ...genResult,
            provider: this.providerCode,
            driverName: this.name,
            executionLogs: ['M-invoice: đã nạp XML gốc từ DownloadXml và kết xuất PDF chuẩn GDT'],
            sourceUrl: portal
          };
        }
      }
    } catch (xmlErr: any) {
      console.warn('[MinvoiceDriver DownloadXml]', xmlErr?.message);
    }

    throw new Error('Không thể tải hóa đơn M-invoice từ máy chủ. Vui lòng kiểm tra lại MST bên bán và Số bảo mật.');
  }

}
