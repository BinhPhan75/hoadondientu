import { GDTInvoice, GDTAccountConfig } from '../types';
import { safeStorage } from '../utils/safeStorage';

export interface TaxpayerLookupResult {
  taxCode: string;
  name: string;
  address: string;
  statusText?: string;
  source: 'invoice' | 'registry' | 'cache' | 'none';
}

function cleanMst(val?: string): string {
  return String(val || '').trim().replace(/\s+/g, '').toUpperCase();
}

/**
 * 1. Trích xuất Tên và Địa chỉ người nộp thuế từ hóa đơn đã tải về (hóa đơn bán ra hoặc mua vào).
 * Ưu tiên:
 * - Hóa đơn bán ra: nbmst trùng MST tài khoản -> nbten là Tên NNT, nbdchi là Địa chỉ trụ sở.
 * - Hóa đơn mua vào: nmmst trùng MST tài khoản -> nmten/nmtendv là Tên NNT, nmdchi là Địa chỉ trụ sở.
 */
export function extractTaxpayerFromInvoices(
  taxCode: string,
  invoices: GDTInvoice[]
): { name: string; address: string } | null {
  const targetMst = cleanMst(taxCode);
  if (!targetMst || !invoices || invoices.length === 0) return null;
  const rootMst = targetMst.slice(0, 10);
  const isCccd = targetMst.length === 12;

  const isMstMatch = (otherMst: string) => {
    if (!otherMst) return false;
    if (otherMst === targetMst) return true;
    if (isCccd) return false;
    // For 10 or 14-digit enterprise tax codes, match root 10 digits
    if (rootMst.length === 10 && otherMst.slice(0, 10) === rootMst) return true;
    return false;
  };

  // 1. Kiểm tra hóa đơn bán ra (người dùng đóng vai trò người bán)
  for (const inv of invoices) {
    const sellerMst = cleanMst(inv.nbmst);
    if (isMstMatch(sellerMst)) {
      const name = String(inv.nbten || '').trim();
      const address = String(inv.nbdchi || '').trim();
      const isPlaceholderName = name.startsWith('DOANH NGHIỆP NỘP THUẾ') || name === 'Người bán' || name.startsWith('Người nộp thuế');
      const isPlaceholderAddress = !address || address === 'Đăng ký tại Tổng cục Thuế' || address === 'Đăng ký tại Tổng cục Thuế Việt Nam';
      if (name && !isPlaceholderName && address && !isPlaceholderAddress) {
        return { name, address };
      }
    }
  }

  // 2. Kiểm tra hóa đơn mua vào (người dùng đóng vai trò người mua)
  for (const inv of invoices) {
    const buyerMst = cleanMst(inv.nmmst);
    if (isMstMatch(buyerMst)) {
      const name = String(inv.nmten || inv.nmtendv || '').trim();
      const address = String(inv.nmdchi || '').trim();
      const isPlaceholderName = name.startsWith('DOANH NGHIỆP NỘP THUẾ') || name === 'Người mua';
      const isPlaceholderAddress = !address || address === 'Đăng ký tại Tổng cục Thuế' || address === 'Đăng ký tại Tổng cục Thuế Việt Nam';
      if (name && !isPlaceholderName && address && !isPlaceholderAddress) {
        return { name, address };
      }
    }
  }

  // 3. Fallback: Nếu chỉ tìm được 1 trong 2 thông tin từ hóa đơn
  let partialName = '';
  let partialAddress = '';
  for (const inv of invoices) {
    const sellerMst = cleanMst(inv.nbmst);
    const buyerMst = cleanMst(inv.nmmst);
    if (sellerMst === targetMst) {
      const name = String(inv.nbten || '').trim();
      const address = String(inv.nbdchi || '').trim();
      if (name && !name.startsWith('DOANH NGHIỆP NỘP THUẾ') && !partialName) partialName = name;
      if (address && address !== 'Đăng ký tại Tổng cục Thuế' && !partialAddress) partialAddress = address;
    }
    if (buyerMst === targetMst) {
      const name = String(inv.nmten || inv.nmtendv || '').trim();
      const address = String(inv.nmdchi || '').trim();
      if (name && !name.startsWith('DOANH NGHIỆP NỘP THUẾ') && !partialName) partialName = name;
      if (address && address !== 'Đăng ký tại Tổng cục Thuế' && !partialAddress) partialAddress = address;
    }
    if (partialName && partialAddress) break;
  }

  if (partialName || partialAddress) {
    return { name: partialName, address: partialAddress };
  }

  return null;
}

/**
 * 2. Tra cứu Tên và Địa chỉ chính thức từ Cổng đăng ký kinh doanh / CSDL công khai qua endpoint máy chủ
 */
export async function fetchTaxpayerFromRegistry(
  taxCode: string
): Promise<{ name: string; address: string; statusText?: string } | null> {
  const targetMst = cleanMst(taxCode);
  if (!targetMst) return null;

  try {
    const res = await fetch('/api/risk/check-taxpayer', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ taxCodes: [targetMst] })
    });
    if (!res.ok) return null;
    const data = await res.json();
    if (data?.success && Array.isArray(data.results) && data.results.length > 0) {
      const item = data.results[0];
      const name = String(item.name || '').trim();
      const address = String(item.address || '').trim();
      if (name || address) {
        return {
          name,
          address,
          statusText: item.statusText
        };
      }
    }
  } catch (err: any) {
    console.warn('[taxpayerLookup] Lỗi kết nối CSDL NNT:', err.message);
  }
  return null;
}

/**
 * 3. Bộ giải quyết thông tin NNT hợp nhất:
 * Cache -> Hóa đơn GDT -> CSDL đăng ký kinh doanh công khai
 */
export async function resolveTaxpayerInfo(
  taxCode: string,
  invoices?: GDTInvoice[]
): Promise<TaxpayerLookupResult> {
  const targetMst = cleanMst(taxCode);
  if (!targetMst) {
    return { taxCode: '', name: '', address: '', source: 'none' };
  }

  const cacheKey = `taxpayer_info_${targetMst}`;

  // 1. Kiểm tra cache đã lưu trước đó nếu có đầy đủ tên và địa chỉ
  try {
    const cached = safeStorage.getItem(cacheKey);
    if (cached) {
      const parsed = JSON.parse(cached);
      if (parsed.name && parsed.address && !parsed.name.startsWith('DOANH NGHIỆP NỘP THUẾ')) {
        return { ...parsed, source: 'cache' };
      }
    }
  } catch {}

  // 2. Tìm trong danh sách hóa đơn hiện có
  if (invoices && invoices.length > 0) {
    const fromInv = extractTaxpayerFromInvoices(targetMst, invoices);
    if (fromInv && fromInv.name && fromInv.address) {
      const result: TaxpayerLookupResult = {
        taxCode: targetMst,
        name: fromInv.name,
        address: fromInv.address,
        source: 'invoice'
      };
      try {
        safeStorage.setItem(cacheKey, JSON.stringify(result));
      } catch {}
      return result;
    }
  }

  // 3. Tra cứu từ CSDL ĐKKD / VietQR
  const fromReg = await fetchTaxpayerFromRegistry(targetMst);
  if (fromReg && (fromReg.name || fromReg.address)) {
    const fromInv = invoices ? extractTaxpayerFromInvoices(targetMst, invoices) : null;
    const finalName = fromReg.name || fromInv?.name || '';
    const finalAddress = fromReg.address || fromInv?.address || '';
    const result: TaxpayerLookupResult = {
      taxCode: targetMst,
      name: finalName,
      address: finalAddress,
      statusText: fromReg.statusText,
      source: 'registry'
    };
    try {
      safeStorage.setItem(cacheKey, JSON.stringify(result));
    } catch {}
    return result;
  }

  // 4. Nếu tra cứu registry không có (hoặc offline), lấy tạm từ hóa đơn dù chỉ có tên hoặc chỉ có địa chỉ
  if (invoices && invoices.length > 0) {
    const fromInv = extractTaxpayerFromInvoices(targetMst, invoices);
    if (fromInv && (fromInv.name || fromInv.address)) {
      return {
        taxCode: targetMst,
        name: fromInv.name,
        address: fromInv.address,
        source: 'invoice'
      };
    }
  }

  return { taxCode: targetMst, name: '', address: '', source: 'none' };
}
