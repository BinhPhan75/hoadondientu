import JSZip from 'jszip';
import { extractLookupDetailsFromXml, getInvoiceItemListFromPayload, getLookupCodeFromPayload, getLookupUrlFromPayload, getSellerFromPayload, isMisaSource, isPlaceholderItemName, isViettelSource, isVnpaySource, isVnptSource, normalizeInvoiceItem, parseGDTInvoiceXml } from './xmlParser';

type GdtInvoiceKey = {
  nbmst?: string;
  khhdon?: string;
  shdon?: string | number;
  khmshdon?: string;
  isPos?: boolean;
  loaiHdon?: 'purchase' | 'sold';
};

const value = (source: any, keys: string[]): string => {
  if (!source || typeof source !== 'object') return '';
  for (const key of keys) {
    const found = Object.keys(source).find(k => k.toLowerCase() === key.toLowerCase());
    const raw = found ? source[found] : undefined;
    if (raw !== undefined && raw !== null && String(raw).trim()) return String(raw).trim();
  }
  return '';
};

const isXml = (source: string) => /^\s*(?:<\?xml|<[^>]+>)/i.test(source);

const getRequestId = () => {
  if (typeof crypto !== 'undefined' && typeof (crypto as any).randomUUID === 'function') {
    return (crypto as any).randomUUID();
  }
  return 'req-' + Math.random().toString(36).substring(2, 11) + '-' + Date.now();
};

const GDT_REQUEST_HEADERS: Record<string, string> = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36',
  'Accept-Language': 'vi-VN,vi;q=0.9,en-US;q=0.8,en;q=0.7',
  'Referer': 'https://hoadondientu.gdt.gov.vn/',
  'Origin': 'https://hoadondientu.gdt.gov.vn',
  'Cache-Control': 'no-cache',
  'Pragma': 'no-cache',
  'Sec-Fetch-Dest': 'empty',
  'Sec-Fetch-Mode': 'cors',
  'Sec-Fetch-Site': 'same-origin'
};

const getInvoiceParams = (invoice: GdtInvoiceKey) => new URLSearchParams({
  nbmst: invoice.nbmst || '',
  khhdon: invoice.khhdon || '',
  // GDT identifies an invoice by the displayed serial number, including
  // leading zeroes (for example 0000237). Do not convert it to 237.
  shdon: String(invoice.shdon || ''),
  khmshdon: invoice.khmshdon || '1'
});

const getInvoiceEndpoint = (invoice: GdtInvoiceKey, action: string) =>
  `https://hoadondientu.gdt.gov.vn${invoice.isPos ? '/api/sco-query' : '/api/query'}/invoices/${action}`;

const getInvoiceAction = (invoice: GdtInvoiceKey, exportAction = false) => {
  const prefix = exportAction ? 'Xu%E1%BA%A5t' : 'Xem';
  if (invoice.isPos) {
    return invoice.loaiHdon === 'sold'
      ? `${prefix}%20h%C3%B3a%20%C4%91%C6%A1n%20(h%C3%B3a%20%C4%91%C6%A1n%20m%C3%A1y%20t%C3%ADnh%20ti%E1%BB%81n%20b%C3%A1n%20ra)`
      : `${prefix}%20h%C3%B3a%20%C4%91%C6%A1n%20(h%C3%B3a%20%C4%91%C6%A1n%20m%C3%A1y%20t%C3%ADnh%20ti%E1%BB%81n%20mua%20v%C3%A0o)`;
  }
  return invoice.loaiHdon === 'sold'
    ? `${prefix}%20h%C3%B3a%20%C4%91%C6%A1n%20(h%C3%B3a%20%C4%91%C6%A1n%20b%C3%A1n%20ra)`
    : `${prefix}%20h%C3%B3a%20%C4%91%C6%A1n%20(h%C3%B3a%20%C4%91%C6%A1n%20mua%20v%C3%A0o)`;
};

async function readXmlFromExport(bytes: Uint8Array, contentType: string): Promise<string> {
  const text = new TextDecoder('utf-8').decode(bytes).replace(/^\uFEFF/, '').trim();
  if (isXml(text) && /(?:HDon|DLHDon|HHDVu|Invoice|Factura)/i.test(text)) return text;
  if (!contentType.toLowerCase().includes('zip') && !(bytes[0] === 0x50 && bytes[1] === 0x4b)) return '';
  const zip = await JSZip.loadAsync(bytes);
  for (const entry of Object.values(zip.files)) {
    if (entry.dir) continue;
    const entryText = (await entry.async('text')).replace(/^\uFEFF/, '').trim();
    if (isXml(entryText) && /(?:HDon|DLHDon|HHDVu|Invoice|Factura)/i.test(entryText)) return entryText;
  }
  return '';
}

function findInvoiceDocument(source: any, seen = new Set<any>(), depth = 0): string {
  if (!source || depth > 5 || seen.has(source)) return '';
  if (typeof source === 'string') {
    const value = source.trim();
    if (isXml(value) && /(?:HDon|DLHDon|HHDVu|Invoice|Factura)/i.test(value)) return value;
    // Some responses carry the XML as base64 in a document/content field.
    if (value.length > 200 && /^[A-Za-z0-9+/=\r\n]+$/.test(value)) {
      try {
        let decoded = '';
        if (typeof Buffer !== 'undefined') {
          decoded = Buffer.from(value, 'base64').toString('utf8').trim();
        } else if (typeof atob !== 'undefined') {
          decoded = decodeURIComponent(escape(atob(value.replace(/\s+/g, '')))).trim();
        }
        if (isXml(decoded) && /(?:HDon|DLHDon|HHDVu|Invoice|Factura)/i.test(decoded)) return decoded;
      } catch { /* not a base64 document */ }
    }
    return '';
  }
  if (typeof source !== 'object') return '';
  seen.add(source);
  const preferredKeys = ['xml', 'xmlData', 'dataXml', 'invoiceXml', 'document', 'documentXml', 'content', 'fileContent', 'html'];
  for (const key of preferredKeys) {
    const actual = Object.keys(source).find(k => k.toLowerCase() === key.toLowerCase());
    const found = actual ? findInvoiceDocument(source[actual], seen, depth + 1) : '';
    if (found) return found;
  }
  for (const value of Object.values(source)) {
    const found = findInvoiceDocument(value, seen, depth + 1);
    if (found) return found;
  }
  return '';
}

export type GdtXmlExportResult = {
  originalBytes?: Uint8Array;
  exportType?: string;
  xml: string;
  status: number;
  contentType: string;
  bytes: number;
  url: string;
};

export async function fetchGdtInvoiceXml(
  invoice: GdtInvoiceKey,
  headers: Record<string, string>,
  signal?: AbortSignal,
  includeOriginal = false
): Promise<GdtXmlExportResult> {
  if (!invoice.nbmst || !invoice.khhdon || !invoice.shdon) {
    return { xml: '', status: 0, contentType: '', bytes: 0, url: '' };
  }

  const tryFetchXml = async (shdonVal: string): Promise<GdtXmlExportResult | null> => {
    const params = new URLSearchParams({
      nbmst: invoice.nbmst || '',
      khhdon: invoice.khhdon || '',
      shdon: shdonVal,
      khmshdon: invoice.khmshdon || '1'
    });
    const url = `${getInvoiceEndpoint(invoice, 'export-xml')}?${params.toString()}`;
    try {
      const response = await fetch(url, {
        headers: {
          ...GDT_REQUEST_HEADERS,
          'request-id': getRequestId(),
          Accept: 'application/zip, application/xml, text/xml, application/octet-stream, */*',
          'End-Point': '/tra-cuu/tra-cuu-hoa-don',
          Action: getInvoiceAction(invoice, true),
          ...headers
        },
        signal: signal || AbortSignal.timeout(25000)
      });
      const contentType = response.headers.get('content-type') || '';
      if (!response.ok) {
        return null;
      }
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (!bytes.byteLength) return null;
      if (includeOriginal && new TextDecoder().decode(bytes.subarray(0, 5)) === '%PDF-') {
        return { xml: '', originalBytes: bytes, exportType: 'application/pdf', status: response.status, contentType, bytes: bytes.length, url };
      }
      const xml = await readXmlFromExport(bytes, contentType);
      const isZip = bytes[0] === 0x50 && bytes[1] === 0x4b;
      let hasDocument = Boolean(xml);
      if (includeOriginal && isZip && !hasDocument) {
        const archive = await JSZip.loadAsync(bytes);
        hasDocument = Object.values(archive.files).some(entry => !entry.dir && /\.(pdf|html?)$/i.test(entry.name));
      }
      return { xml, status: response.status, contentType, bytes: bytes.byteLength, url,
        originalBytes: includeOriginal && hasDocument ? bytes : undefined,
        exportType: isZip ? 'application/zip' : 'application/xml' };
    } catch {
      return null;
    }
  };

  const primaryShdon = String(invoice.shdon || '');
  let res = await tryFetchXml(primaryShdon);
  if (!res?.xml && !res?.originalBytes) {
    if (primaryShdon.startsWith('0')) {
      const unpadded = String(Number(primaryShdon) || primaryShdon.replace(/^0+/, ''));
      if (unpadded && unpadded !== primaryShdon) {
        const alt = await tryFetchXml(unpadded);
        if (alt?.xml || alt?.originalBytes) res = alt;
      }
    } else if (primaryShdon.length < 7) {
      const padded = primaryShdon.padStart(7, '0');
      const alt = await tryFetchXml(padded);
      if (alt?.xml || alt?.originalBytes) res = alt;
    }
  }

  const finalRes = res || { xml: '', status: 0, contentType: '', bytes: 0, url: `${getInvoiceEndpoint(invoice, 'export-xml')}?${getInvoiceParams(invoice).toString()}` };
  if (finalRes.xml) {
    console.info(`[GDT XML export] ${invoice.khhdon}/${invoice.shdon}: Success, ${finalRes.bytes} bytes, XML found.`);
  } else {
    console.warn(`[GDT XML export] ${invoice.khhdon}/${invoice.shdon}: No valid XML returned (HTTP ${finalRes.status})`);
  }
  return finalRes;
}

/**
 * The list endpoint is intentionally small. The GDT web UI makes a second
 * request for each invoice before it displays line items and the reference
 * code, so keep that operation in one server-side helper.
 */
export async function fetchGdtInvoiceDetail(
  invoice: GdtInvoiceKey,
  headers: Record<string, string>,
  signal?: AbortSignal
): Promise<any | null> {
  if (!invoice.nbmst || !invoice.khhdon || !invoice.shdon) return null;

  const tryFetch = async (shdonVal: string) => {
    const params = new URLSearchParams({
      nbmst: invoice.nbmst || '',
      khhdon: invoice.khhdon || '',
      shdon: shdonVal,
      khmshdon: invoice.khmshdon || '1'
    });
    const path = invoice.isPos ? '/api/sco-query/invoices/detail' : '/api/query/invoices/detail';
    try {
      const response = await fetch(`https://hoadondientu.gdt.gov.vn${path}?${params.toString()}`, {
        headers: {
          ...GDT_REQUEST_HEADERS,
          'request-id': getRequestId(),
          Accept: 'application/json, text/plain, */*',
          'End-Point': '/tra-cuu/tra-cuu-hoa-don',
          Action: getInvoiceAction(invoice),
          ...headers
        },
        signal: signal || AbortSignal.timeout(18000)
      });
      if (!response.ok) return null;
      const data = await response.json();
      return data && typeof data === 'object' ? data : null;
    } catch {
      return null;
    }
  };

  const primaryShdon = String(invoice.shdon || '');
  let result = await tryFetch(primaryShdon);
  // Fallback: If 7-digit padded returned null, try unpadded (e.g. 546 instead of 0000546)
  if (!result && primaryShdon.startsWith('0')) {
    const unpadded = String(Number(primaryShdon) || primaryShdon.replace(/^0+/, ''));
    if (unpadded && unpadded !== primaryShdon) {
      result = await tryFetch(unpadded);
    }
  } else if (!result && !primaryShdon.startsWith('0') && primaryShdon.length < 7) {
    const padded = primaryShdon.padStart(7, '0');
    result = await tryFetch(padded);
  }
  return result;
}

export function mergeGdtInvoiceDetail(invoice: any, detail: any, exportedXml = ''): any {
  if (!detail && !exportedXml) {
    return { ...invoice, sourceCompleteness: 'summary' };
  }
  detail = detail || {};

  // Depending on the portal version, detail is returned directly or wrapped
  // several layers below data/result/invoice. Always inspect the full detail
  // payload: limiting this to three known wrappers silently lost HHDVu rows
  // for providers that add a `content` or `payload` object.
  const candidates: any[] = [];
  const visit = (candidate: any, depth: number) => {
    if (!candidate || typeof candidate !== 'object' || candidates.includes(candidate) || depth > 7) return;
    candidates.push(candidate);
    if (Array.isArray(candidate)) {
      candidate.forEach(value => visit(value, depth + 1));
      return;
    }
    Object.values(candidate).forEach(value => {
      if (value && typeof value === 'object') visit(value, depth + 1);
    });
  };
  visit(detail, 0);
  const hasNamedItems = (candidate: any) => getInvoiceItemListFromPayload(candidate)
    .some((item: any, index: number) => !isPlaceholderItemName(normalizeInvoiceItem(item, index).itemName));
  // Prefer the object that actually owns named hdhhdvu rows. The outer
  // response often has mhdon but only the nested data object has item names.
  const detailSource = candidates.find(hasNamedItems)
    || candidates.find(candidate => {
      const xml = [candidate.xml, candidate.xmlData, candidate.dataXml, candidate.invoiceXml];
      return xml.some(v => typeof v === 'string' && isXml(v));
    })
    || candidates.find(candidate => getLookupCodeFromPayload(candidate) || value(candidate, ['mhdon', 'nbmst']))
    || detail;
  const seller = getSellerFromPayload(detailSource);
  // Extract from the entire payload, not only the selected metadata object.
  // The latter can own the invoice header while lines live in a sibling node.
  const detailItems = getInvoiceItemListFromPayload(detail)
    .map((item: any, index: number) => normalizeInvoiceItem(item, index))
    .filter(item => !isPlaceholderItemName(item.itemName));
  const detailXml = exportedXml || findInvoiceDocument(detail);
  let xmlItems: any[] = [];
  if (detailXml) {
    try {
      xmlItems = parseGDTInvoiceXml(detailXml).items
        .filter(item => !isPlaceholderItemName(item.itemName));
    } catch { /* keep JSON detail if XML is not a supported invoice document */ }
  }
  const authoritativeItems = xmlItems.length ? xmlItems : detailItems;
  const detailLookup = getLookupCodeFromPayload(detailSource);
  const detailUrl = getLookupUrlFromPayload(detailSource);
  const xmlLookup = detailXml ? extractLookupDetailsFromXml(detailXml) : null;

  const resolvedMhdon = value(detailSource, ['mhdon', 'mccqt', 'MCCQT']) || invoice.mhdon;
  const isVnpt = isVnptSource(detailSource) || isVnptSource(invoice);
  const isMisa = isMisaSource(detailSource) || isMisaSource(invoice);
  const isViettel = isViettelSource(detail) || isViettelSource(detailSource) || isViettelSource(invoice);
  const isVnpay = isVnpaySource(detailSource) || isVnpaySource(invoice);

  let rawLookup = isViettel
    ? (detailLookup || xmlLookup?.lookupCode || undefined)
    : (isVnpt && resolvedMhdon)
    ? resolvedMhdon 
    : (detailLookup || xmlLookup?.lookupCode || invoice.lookupCode || undefined);

  if (isVnpay) {
    // Không bao giờ gán 'Vietcombank' làm mã tra cứu
    if (rawLookup && rawLookup.toLowerCase() === 'vietcombank') {
      rawLookup = undefined;
    }
    // Nếu không có mã tra cứu riêng, dùng mã CQT cấp
    if (!rawLookup && resolvedMhdon) {
      rawLookup = resolvedMhdon;
    }
  }

  const finalLookupCode = rawLookup;

  const isVcb = (invoice.nbmst === '0100112437') || (seller.taxCode === '0100112437') || /vietcombank/i.test(seller.name || invoice.nbten || '');
  const finalLookupUrl = isVnpt 
    ? (detailUrl || invoice.lookupUrl || `https://${seller.taxCode || invoice.nbmst || '4000344946'}-tt78.vnpt-invoice.com.vn`)
    : isMisa 
      ? (detailUrl || xmlLookup?.lookupUrl || invoice.lookupUrl || 'https://www.meinvoice.vn/tra-cuu')
      : isVnpay
        ? (detailUrl || xmlLookup?.lookupUrl || invoice.lookupUrl || (isVcb ? 'https://einvoice.vietcombank.com.vn/' : 'https://portal.vnpayinvoice.vn/'))
        : isViettel
          ? (detailUrl || xmlLookup?.lookupUrl || invoice.lookupUrl || 'https://vinvoice.viettel.vn/utilities/invoice-search')
          : (detailUrl || xmlLookup?.lookupUrl || invoice.lookupUrl || undefined);

  return {
    ...invoice,
    nbmst: seller.taxCode || value(detailSource, ['nbmst']) || invoice.nbmst,
    nbten: seller.name || value(detailSource, ['nbten', 'nbtnnt', 'nbtlhdon']) || invoice.nbten,
    nbdchi: seller.address || value(detailSource, ['nbdchi']) || invoice.nbdchi,
    nmmst: value(detailSource, ['nmmst', 'nmtnnt']) || invoice.nmmst,
    nmten: value(detailSource, ['nmten', 'nmtnnt', 'nmtlhdon']) || invoice.nmten,
    nmdchi: value(detailSource, ['nmdchi']) || invoice.nmdchi,
    mhdon: resolvedMhdon,
    msttcgp: value(detailSource, ['msttcgp', 'mst_tcgp', 'tvandnkntt']) || (isMisa ? '0101243150' : (isVnpay ? '0102182292' : (isViettel ? '0100109106' : (isVnpt ? '0100684378' : invoice.msttcgp)))),
    provider: isMisa ? 'MISA' : (isVnpt ? 'VNPT' : (isViettel ? 'VIETTEL' : (isVnpay ? 'VNPAY' : (invoice.provider || undefined)))),
    lookupCode: finalLookupCode,
    lookupUrl: finalLookupUrl,
    items: authoritativeItems,
    ...(detailXml ? { rawXml: detailXml } : {}),
    // A downloaded XML alone is not evidence that line descriptions were
    // extracted. Keep this retryable until at least one genuine name exists.
    sourceCompleteness: authoritativeItems.length ? 'detail' : 'summary-detail'
  };
}
