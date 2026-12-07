import * as XLSX from 'xlsx';
import { GDTInvoice } from '../types';

export type RiskSeverity = 'high' | 'medium' | 'info';
export type RiskCategory =
  | 'blacklist'
  | 'taxpayer_status'
  | 'k_coefficient'
  | 'cash_limit'
  | 'splitting'
  | 'compliance'
  | 'anomaly';

export interface RiskFlag {
  code: string;
  title: string;
  detail: string;
  severity: RiskSeverity;
  category: RiskCategory;
  legalBasis?: string;
  weight: number;
}

export interface WatchlistEnterprise {
  taxCode: string;
  name?: string;
  reason?: string;
  source?: string;
  addedAt: string;
}

export interface TaxpayerStatusInfo {
  taxCode: string;
  name?: string;
  address?: string;
  statusText: string;
  category: 'active' | 'risky' | 'not_found' | 'unknown';
  checkedAt: string;
}

export interface RiskConfig {
  kThreshold: number;
  openingInventory: number;
  applyVat5mRule2025: boolean;
  supplierConcentrationLimit: number; // % (mặc định 60%)
}

export interface PartnerConcentration {
  taxCode: string;
  name: string;
  invoiceCount: number;
  amountBeforeTax: number;
  sharePercent: number;
}

export interface KPeriodBreakdown {
  period: string; // YYYY-MM
  purchaseBeforeTax: number;
  soldBeforeTax: number;
  kValue: number;
  status: 'normal' | 'warning' | 'no_input';
}

export interface InvoiceRiskAssessment {
  invoiceId: string;
  level: 'safe' | 'info' | 'medium' | 'high';
  score: number;
  flags: RiskFlag[];
}

export interface RiskAnalysisSummary {
  totalScanned: number;
  highRiskCount: number;
  mediumRiskCount: number;
  infoCount: number;
  safeCount: number;
  watchlistMatchCount: number;
  riskyMstMatchCount: number;
  cashViolationCount: number;
  splittingCount: number;
  totalPurchaseBeforeTax: number;
  totalSoldBeforeTax: number;
  openingInventory: number;
  kValue: number;
  kStatus: 'normal' | 'warning' | 'no_input' | 'no_output';
  kByMonth: KPeriodBreakdown[];
  topSuppliers: PartnerConcentration[];
  assessmentsById: Record<string, InvoiceRiskAssessment>;
  allPartnerTaxCodes: string[];
}

const WATCHLIST_STORAGE_KEY = 'gdt_risk_watchlist_v1';
const RISK_CONFIG_STORAGE_KEY = 'gdt_risk_config_v1';
const TAXPAYER_STATUS_CACHE_KEY = 'gdt_risk_taxpayer_status_v1';

export const DEFAULT_RISK_CONFIG: RiskConfig = {
  kThreshold: 1.2,
  openingInventory: 0,
  applyVat5mRule2025: true,
  supplierConcentrationLimit: 60
};

export function normalizeTaxCode(mst?: string): string {
  return String(mst || '')
    .trim()
    .replace(/\s+/g, '')
    .toUpperCase();
}

export function isPersonalIdTaxCode(mst?: string): boolean {
  const clean = normalizeTaxCode(mst);
  return /^\d{12}$/.test(clean);
}

export function getRootTaxCode(mst?: string): string {
  const clean = normalizeTaxCode(mst);
  if (/^\d{12}$/.test(clean)) return clean;
  const match = clean.match(/^(\d{10})/);
  return match ? match[1] : clean;
}

export function isValidMstFormat(mst?: string): boolean {
  const clean = normalizeTaxCode(mst);
  // 10 chữ số (DN), 10-3 chữ số (chi nhánh), hoặc 12 chữ số (CCCD/ĐDCN theo TT 86/2024/TT-BTC)
  return /^(?:\d{12}|\d{10}(?:-\d{3})?)$/.test(clean);
}

export function loadWatchlist(): WatchlistEnterprise[] {
  try {
    const raw = localStorage.getItem(WATCHLIST_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveWatchlist(list: WatchlistEnterprise[]): void {
  try {
    localStorage.setItem(WATCHLIST_STORAGE_KEY, JSON.stringify(list));
  } catch {
    // ignore storage quota errors
  }
}

export function loadRiskConfig(): RiskConfig {
  try {
    const raw = localStorage.getItem(RISK_CONFIG_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_RISK_CONFIG };
    const parsed = JSON.parse(raw);
    return {
      kThreshold: Number(parsed?.kThreshold) > 0 ? Number(parsed.kThreshold) : DEFAULT_RISK_CONFIG.kThreshold,
      openingInventory: Number(parsed?.openingInventory) >= 0 ? Number(parsed.openingInventory) : 0,
      applyVat5mRule2025: parsed?.applyVat5mRule2025 !== undefined ? Boolean(parsed.applyVat5mRule2025) : true,
      supplierConcentrationLimit:
        Number(parsed?.supplierConcentrationLimit) >= 10 && Number(parsed?.supplierConcentrationLimit) <= 100
          ? Number(parsed.supplierConcentrationLimit)
          : DEFAULT_RISK_CONFIG.supplierConcentrationLimit
    };
  } catch {
    return { ...DEFAULT_RISK_CONFIG };
  }
}

export function saveRiskConfig(cfg: RiskConfig): void {
  try {
    localStorage.setItem(RISK_CONFIG_STORAGE_KEY, JSON.stringify(cfg));
  } catch {
    // ignore
  }
}

export function loadTaxpayerStatusCache(): Record<string, TaxpayerStatusInfo> {
  try {
    const raw = localStorage.getItem(TAXPAYER_STATUS_CACHE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function saveTaxpayerStatusCache(cache: Record<string, TaxpayerStatusInfo>): void {
  try {
    localStorage.setItem(TAXPAYER_STATUS_CACHE_KEY, JSON.stringify(cache));
  } catch {
    // ignore
  }
}

export function parseWatchlistImportText(text: string, defaultSource = 'Nhập thủ công / Danh sách CQT'): WatchlistEnterprise[] {
  const lines = String(text || '')
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(Boolean);

  const map = new Map<string, WatchlistEnterprise>();
  const now = new Date().toISOString();

  for (const line of lines) {
    // Ignore obvious header lines
    if (/^(stt|mã số thuế|ma so thue|mst|tax[_\s]?code)/i.test(line)) {
      continue;
    }

    // Try delimited columns (tab, semicolon, pipe, comma)
    const parts = line.split(/[;\t|,]/).map(p => p.trim()).filter(Boolean);
    let foundMst = '';
    const extraCols: string[] = [];

    for (const part of parts) {
      const m = part.match(/\b(\d{12}|\d{10}(?:-\d{3})?)\b/);
      if (!foundMst && m) {
        foundMst = normalizeTaxCode(m[1]);
        const remainder = part.replace(m[0], '').replace(/^[\s\-:]+/, '').trim();
        if (remainder) extraCols.push(remainder);
      } else {
        extraCols.push(part);
      }
    }

    if (!foundMst) {
      const directMatch = line.match(/\b(\d{12}|\d{10}(?:-\d{3})?)\b/);
      if (directMatch) {
        foundMst = normalizeTaxCode(directMatch[1]);
      }
    }

    if (!foundMst) continue;

    // Filter out likely STT numbers placed before name; first non-numeric col is name
    const textCols = extraCols.filter(c => !/^\d{1,5}$/.test(c));
    const name = textCols[0] || '';
    const reason = textCols[1] || 'Doanh nghiệp thuộc danh sách cảnh báo rủi ro về hóa đơn';

    if (!map.has(foundMst)) {
      map.set(foundMst, {
        taxCode: foundMst,
        name,
        reason,
        source: defaultSource,
        addedAt: now
      });
    }
  }

  return Array.from(map.values());
}

export function parseWatchlistExcelBuffer(buffer: ArrayBuffer, defaultSource = 'File Excel danh sách rủi ro'): WatchlistEnterprise[] {
  const wb = XLSX.read(buffer, { type: 'array' });
  const results = new Map<string, WatchlistEnterprise>();
  const now = new Date().toISOString();

  for (const sheetName of wb.SheetNames) {
    const ws = wb.Sheets[sheetName];
    const rows = XLSX.utils.sheet_to_json<any[]>(ws, { header: 1, defval: '' });
    for (const row of rows) {
      if (!Array.isArray(row)) continue;
      let foundMst = '';
      const textCols: string[] = [];
      for (const cell of row) {
        const val = String(cell ?? '').trim();
        if (!val) continue;
        if (/^(stt|mã số thuế|ma so thue|mst|tên doanh nghiệp|ten doanh nghiep)/i.test(val)) {
          foundMst = '';
          textCols.length = 0;
          break;
        }
        const m = val.match(/^\s*(\d{12}|\d{10}(?:-\d{3})?)\s*$/);
        if (!foundMst && m) {
          foundMst = normalizeTaxCode(m[1]);
        } else if (!/^\d{1,6}$/.test(val)) {
          textCols.push(val);
        }
      }
      if (foundMst && !results.has(foundMst)) {
        results.set(foundMst, {
          taxCode: foundMst,
          name: textCols[0] || '',
          reason: textCols[1] || 'Thuộc danh sách DN rủi ro về thuế/hóa đơn',
          source: defaultSource,
          addedAt: now
        });
      }
    }
  }

  return Array.from(results.values());
}

function getPartnerTaxCode(inv: GDTInvoice): string {
  return normalizeTaxCode(inv.loaiHdon === 'sold' ? inv.nmmst : inv.nbmst);
}

function getPartnerName(inv: GDTInvoice): string {
  return (inv.loaiHdon === 'sold' ? inv.nmten : inv.nbten) || 'Đối tác';
}

function formatMoneyVnd(val: number): string {
  return new Intl.NumberFormat('vi-VN').format(Math.round(val)) + ' đ';
}

function parseInvoicePaymentMethod(htttoan?: string): { isPureCash: boolean; isMixed: boolean; label: string } {
  const raw = String(htttoan || '').trim();
  const upper = raw.toUpperCase();
  if (!upper) {
    return { isPureCash: false, isMixed: false, label: 'Chưa rõ' };
  }
  const hasCash = upper === 'TM' || /\bTM\b/.test(upper) || upper.includes('TIỀN MẶT') || upper.includes('TIEN MAT');
  const hasBank = upper.includes('CK') || upper.includes('CHUYỂN KHOẢN') || upper.includes('CHUYEN KHOAN') || upper.includes('THẺ') || upper.includes('THE');
  return {
    isPureCash: hasCash && !hasBank,
    isMixed: hasCash && hasBank,
    label: raw
  };
}

export function analyzeInvoicesRisk(
  invoices: GDTInvoice[],
  watchlist: WatchlistEnterprise[],
  taxpayerStatuses: Record<string, TaxpayerStatusInfo>,
  config: RiskConfig
): RiskAnalysisSummary {
  // Index watchlist by both exact MST and 10-digit root MST
  const watchlistExactMap = new Map<string, WatchlistEnterprise>();
  const watchlistRootMap = new Map<string, WatchlistEnterprise>();
  for (const w of watchlist) {
    const exact = normalizeTaxCode(w.taxCode);
    const root = getRootTaxCode(w.taxCode);
    if (exact) watchlistExactMap.set(exact, w);
    if (root && !watchlistRootMap.has(root)) watchlistRootMap.set(root, w);
  }

  // Active non-cancelled invoices for financial aggregations (K, supplier concentration, splitting)
  const validInvoices = invoices.filter(inv => Number(inv.tthdon) !== 4);

  let totalPurchaseBeforeTax = 0;
  let totalSoldBeforeTax = 0;
  const monthBuckets = new Map<string, { purchase: number; sold: number }>();
  const supplierTotals = new Map<string, { taxCode: string; name: string; count: number; amount: number }>();
  const partnerTaxCodeSet = new Set<string>();

  // Daily partner aggregation for invoice splitting detection (xé lẻ hóa đơn trong ngày)
  const dailyPartnerGroups = new Map<
    string,
    { count: number; totalPayment: number; maxSinglePayment: number; dateStr: string; partnerMst: string; loaiHdon: 'purchase' | 'sold' }
  >();

  for (const inv of invoices) {
    const partnerMst = normalizeTaxCode(inv.loaiHdon === 'sold' ? inv.nmmst : inv.nbmst);
    if (isValidMstFormat(partnerMst)) {
      partnerTaxCodeSet.add(partnerMst);
    }
    const sellerMst = normalizeTaxCode(inv.nbmst);
    if (isValidMstFormat(sellerMst)) {
      partnerTaxCodeSet.add(sellerMst);
    }
  }

  for (const inv of validInvoices) {
    const beforeTax = Number(inv.tgtcthue) || 0;
    const totalPay = Number(inv.tgtttbso) || 0;
    const dateStr = String(inv.tdlap || '').substring(0, 10);
    const monthStr = String(inv.tdlap || '').substring(0, 7) || 'Khác';

    if (!monthBuckets.has(monthStr)) {
      monthBuckets.set(monthStr, { purchase: 0, sold: 0 });
    }
    const mb = monthBuckets.get(monthStr)!;

    if (inv.loaiHdon === 'purchase') {
      totalPurchaseBeforeTax += beforeTax;
      mb.purchase += beforeTax;

      const rootSeller = getRootTaxCode(inv.nbmst);
      if (rootSeller) {
        const existing = supplierTotals.get(rootSeller);
        if (existing) {
          existing.count += 1;
          existing.amount += beforeTax;
        } else {
          supplierTotals.set(rootSeller, {
            taxCode: normalizeTaxCode(inv.nbmst) || rootSeller,
            name: inv.nbten || 'Nhà cung cấp',
            count: 1,
            amount: beforeTax
          });
        }
      }
    } else {
      totalSoldBeforeTax += beforeTax;
      mb.sold += beforeTax;
    }

    const partnerRoot = getRootTaxCode(inv.loaiHdon === 'sold' ? inv.nmmst : inv.nbmst);
    if (partnerRoot && dateStr) {
      const groupKey = `${inv.loaiHdon}|${partnerRoot}|${dateStr}`;
      const existingGroup = dailyPartnerGroups.get(groupKey);
      if (existingGroup) {
        existingGroup.count += 1;
        existingGroup.totalPayment += totalPay;
        if (totalPay > existingGroup.maxSinglePayment) {
          existingGroup.maxSinglePayment = totalPay;
        }
      } else {
        dailyPartnerGroups.set(groupKey, {
          count: 1,
          totalPayment: totalPay,
          maxSinglePayment: totalPay,
          dateStr,
          partnerMst: partnerRoot,
          loaiHdon: inv.loaiHdon
        });
      }
    }
  }

  // Compute overall K = Doanh thu bán ra / (Mua vào + Tồn kho đầu kỳ)
  const openingInventory = Math.max(0, Number(config.openingInventory) || 0);
  const kDenominator = totalPurchaseBeforeTax + openingInventory;
  const kValue =
    kDenominator > 0
      ? totalSoldBeforeTax / kDenominator
      : totalSoldBeforeTax > 0
        ? Number.POSITIVE_INFINITY
        : 0;

  let kStatus: RiskAnalysisSummary['kStatus'] = 'normal';
  if (totalSoldBeforeTax > 0 && kDenominator <= 0) {
    kStatus = 'no_input';
  } else if (totalSoldBeforeTax === 0) {
    kStatus = 'no_output';
  } else if (kValue > config.kThreshold) {
    kStatus = 'warning';
  }

  // Monthly K breakdown
  const kByMonth: KPeriodBreakdown[] = Array.from(monthBuckets.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([period, vals]) => {
      const ratio = vals.purchase > 0 ? vals.sold / vals.purchase : vals.sold > 0 ? Number.POSITIVE_INFINITY : 0;
      let status: KPeriodBreakdown['status'] = 'normal';
      if (vals.sold > 0 && vals.purchase <= 0) status = 'no_input';
      else if (ratio > config.kThreshold) status = 'warning';
      return {
        period,
        purchaseBeforeTax: vals.purchase,
        soldBeforeTax: vals.sold,
        kValue: ratio,
        status
      };
    });

  const kMonthStatusMap = new Map(kByMonth.map(m => [m.period, m]));

  // Supplier concentration
  const topSuppliers: PartnerConcentration[] = Array.from(supplierTotals.values())
    .map(s => ({
      taxCode: s.taxCode,
      name: s.name,
      invoiceCount: s.count,
      amountBeforeTax: s.amount,
      sharePercent: totalPurchaseBeforeTax > 0 ? (s.amount / totalPurchaseBeforeTax) * 100 : 0
    }))
    .sort((a, b) => b.amountBeforeTax - a.amountBeforeTax);

  const concentratedSupplierSet = new Set(
    topSuppliers
      .filter(s => s.sharePercent >= config.supplierConcentrationLimit && s.invoiceCount >= 3 && totalPurchaseBeforeTax > 0)
      .map(s => getRootTaxCode(s.taxCode))
  );

  // Per-invoice deterministic rule evaluation
  const assessmentsById: Record<string, InvoiceRiskAssessment> = {};
  let highRiskCount = 0;
  let mediumRiskCount = 0;
  let infoCount = 0;
  let safeCount = 0;
  let watchlistMatchCount = 0;
  let riskyMstMatchCount = 0;
  let cashViolationCount = 0;
  let splittingCount = 0;

  for (const inv of invoices) {
    const flags: RiskFlag[] = [];
    const partnerMst = getPartnerTaxCode(inv);
    const partnerRoot = getRootTaxCode(partnerMst);
    const partnerLabel = inv.loaiHdon === 'sold' ? 'Bên mua' : 'Bên bán';
    const invDate = String(inv.tdlap || '').substring(0, 10);
    const invMonth = String(inv.tdlap || '').substring(0, 7);
    const totalPay = Number(inv.tgtttbso) || 0;
    const beforeTax = Number(inv.tgtcthue) || 0;
    const vatAmount = Number(inv.tgtthue) || 0;

    // Rule 1: Watchlist / Danh sách doanh nghiệp rủi ro
    const wlMatch =
      (partnerMst && watchlistExactMap.get(partnerMst)) ||
      (partnerRoot && watchlistRootMap.get(partnerRoot));
    if (wlMatch) {
      watchlistMatchCount += 1;
      flags.push({
        code: 'WATCHLIST_PARTNER',
        title: `${partnerLabel} thuộc Danh sách DN rủi ro`,
        detail: `${partnerLabel} MST ${partnerMst || wlMatch.taxCode}${wlMatch.name ? ` (${wlMatch.name})` : ''} trùng khớp danh sách cảnh báo: ${wlMatch.reason || 'Doanh nghiệp rủi ro cao về hóa đơn'}.`,
        severity: 'high',
        category: 'blacklist',
        legalBasis: wlMatch.source || 'Công văn cảnh báo DN rủi ro CQT',
        weight: 50
      });
    }

    // Rule 2: Live Taxpayer Operational Status (MST đối tác ngừng hoạt động / bỏ địa chỉ)
    const statusInfo =
      (partnerMst && taxpayerStatuses[partnerMst]) ||
      (partnerRoot && taxpayerStatuses[partnerRoot]);
    if (statusInfo) {
      if (statusInfo.category === 'risky') {
        riskyMstMatchCount += 1;
        flags.push({
          code: 'MST_RISKY_STATUS',
          title: `MST ${partnerLabel} có trạng thái bất thường`,
          detail: `Tra cứu MST ${statusInfo.taxCode} ghi nhận trạng thái: "${statusInfo.statusText}". Hóa đơn phát hành từ/cho DN ngừng hoạt động hoặc bỏ địa chỉ kinh doanh có nguy cơ không hợp pháp.`,
          severity: 'high',
          category: 'taxpayer_status',
          legalBasis: 'Điều 16 Luật Quản lý thuế 38/2019/QH14 & NĐ 123/2020/NĐ-CP',
          weight: 50
        });
      } else if (statusInfo.category === 'not_found') {
        flags.push({
          code: 'MST_NOT_FOUND',
          title: `Chưa xác thực được MST ${partnerLabel}`,
          detail: `Tra cứu MST ${statusInfo.taxCode} trả về: "${statusInfo.statusText}". Cần đối chiếu lại trên trang tracuunnt.gdt.gov.vn.`,
          severity: 'medium',
          category: 'taxpayer_status',
          legalBasis: 'Tra cứu NNT Tổng cục Thuế',
          weight: 25
        });
      }
    }

    // Rule 3: Hệ số K & Bất thường cân đối đầu vào - đầu ra
    if (Number(inv.tthdon) !== 4 && inv.loaiHdon === 'sold') {
      const monthK = kMonthStatusMap.get(invMonth);
      if (kStatus === 'no_input' && totalPurchaseBeforeTax === 0 && openingInventory === 0) {
        flags.push({
          code: 'K_NO_INPUT',
          title: 'Bán ra khi chưa có hóa đơn mua vào / tồn đầu kỳ',
          detail: `Phát sinh doanh thu bán ra (${formatMoneyVnd(totalSoldBeforeTax)}) nhưng dữ liệu mua vào = 0 đ và tồn đầu kỳ = 0 đ. Dễ bị hệ thống đối chiếu CQT cảnh báo xuất khống hàng hóa.`,
          severity: 'high',
          category: 'k_coefficient',
          legalBasis: 'Quy chế kiểm soát Hệ số K (QĐ/TCT)',
          weight: 35
        });
      } else if (kStatus === 'warning' || (monthK && monthK.status === 'warning' && monthK.soldBeforeTax > 0)) {
        const displayK = Number.isFinite(kValue) ? kValue.toFixed(2) : '∞';
        const monthKText = monthK && Number.isFinite(monthK.kValue) ? ` (Tháng ${invMonth}: K = ${monthK.kValue.toFixed(2)})` : '';
        flags.push({
          code: 'K_EXCEEDS_THRESHOLD',
          title: `Hệ số K toàn kỳ vượt ngưỡng (${displayK} > ${config.kThreshold})`,
          detail: `Tỷ lệ Doanh thu bán ra / (Mua vào + Tồn đầu kỳ) = ${displayK} vượt ngưỡng cảnh báo ${config.kThreshold}${monthKText}. Cần kiểm tra đủ hóa đơn đầu vào hoặc cập nhật tồn kho đầu kỳ.`,
          severity: 'medium',
          category: 'k_coefficient',
          legalBasis: 'Cảnh báo rủi ro Hệ số K hóa đơn điện tử CQT',
          weight: 22
        });
      }
    }

    if (
      Number(inv.tthdon) !== 4 &&
      inv.loaiHdon === 'purchase' &&
      partnerRoot &&
      concentratedSupplierSet.has(partnerRoot)
    ) {
      const supInfo = topSuppliers.find(s => getRootTaxCode(s.taxCode) === partnerRoot);
      if (supInfo) {
        flags.push({
          code: 'SUPPLIER_CONCENTRATION',
          title: `Tập trung đầu vào cao vào 1 NCC (${supInfo.sharePercent.toFixed(1)}%)`,
          detail: `Nhà cung cấp ${supInfo.name} (${supInfo.taxCode}) chiếm ${supInfo.sharePercent.toFixed(1)}% tổng giá trị mua vào chưa thuế (${supInfo.invoiceCount} hóa đơn).`,
          severity: 'info',
          category: 'k_coefficient',
          weight: 10
        });
      }
    }

    // Rule 4: Ngưỡng thanh toán không dùng tiền mặt (>= 5 triệu đã gồm GTGT từ 01/07/2025 theo Luật GTGT 48/2024 & Luật TNDN 67/2025; trước đó >= 20 triệu)
    const payMethod = parseInvoicePaymentMethod(inv.htttoan);
    const isPost5mRule = config.applyVat5mRule2025 && invDate >= '2025-07-01';
    const cashLimitApplicable = isPost5mRule ? 5_000_000 : 20_000_000;
    const cashLimitLabel = isPost5mRule ? '5 triệu' : '20 triệu';
    const cashLegalBasis = isPost5mRule
      ? 'Luật GTGT 48/2024/QH15 (NĐ 181/2025, NĐ 144/2026) & Luật TNDN 67/2025/QH15 (NĐ 320/2025, TT 20/2026)'
      : 'Khoản 2 Điều 15 TT 219/2013/TT-BTC & Điều 6 TT 78/2014/TT-BTC';

    if (Number(inv.tthdon) !== 4 && totalPay >= cashLimitApplicable) {
      if (payMethod.isPureCash) {
        cashViolationCount += 1;
        const isPurchase = inv.loaiHdon === 'purchase';
        flags.push({
          code: isPost5mRule ? 'CASH_LIMIT_5M_2025' : 'CASH_LIMIT_20M',
          title: isPurchase
            ? `Thanh toán Tiền mặt (TM) từ ${cashLimitLabel} đồng`
            : `HĐ bán ra ghi Tiền mặt (TM) từ ${cashLimitLabel} đồng`,
          detail: isPurchase
            ? `Hóa đơn mua vào ghi hình thức "${payMethod.label}" với tổng tiền (đã gồm GTGT) = ${formatMoneyVnd(totalPay)}. Từ ${cashLimitLabel} đ trở lên phải có chứng từ thanh toán không dùng tiền mặt mới được khấu trừ thuế GTGT và tính vào chi phí được trừ TNDN.`
            : `Hóa đơn bán ra ghi hình thức "${payMethod.label}" với tổng thanh toán = ${formatMoneyVnd(totalPay)}. Lưu ý bên mua sẽ không được khấu trừ GTGT và tính chi phí được trừ TNDN nếu không thanh toán không dùng tiền mặt.`,
          severity: isPurchase ? 'high' : 'medium',
          category: 'cash_limit',
          legalBasis: cashLegalBasis,
          weight: isPurchase ? 35 : 20
        });
      } else if (payMethod.isMixed) {
        flags.push({
          code: 'MIXED_PAYMENT_PROOF',
          title: `HĐ ≥ ${cashLimitLabel} đ ghi ${payMethod.label} — Cần lưu chứng từ không dùng tiền mặt`,
          detail: `Tổng thanh toán đã gồm GTGT = ${formatMoneyVnd(totalPay)}. Bắt buộc lưu ủy nhiệm chi / sao kê thanh toán không dùng tiền mặt khớp đủ giá trị để đủ điều kiện khấu trừ GTGT & tính chi phí được trừ TNDN.`,
          severity: 'info',
          category: 'cash_limit',
          legalBasis: cashLegalBasis,
          weight: 8
        });
      }
    }

    // Rule 5: Phát hiện xé lẻ hóa đơn cùng ngày (>= ngưỡng 5 triệu / 20 triệu) hoặc giá trị sát ngưỡng
    if (Number(inv.tthdon) !== 4 && partnerRoot && invDate) {
      const dailyGroup = dailyPartnerGroups.get(`${inv.loaiHdon}|${partnerRoot}|${invDate}`);
      if (
        dailyGroup &&
        dailyGroup.count >= 2 &&
        dailyGroup.maxSinglePayment < cashLimitApplicable &&
        dailyGroup.totalPayment >= cashLimitApplicable
      ) {
        splittingCount += 1;
        flags.push({
          code: 'DAILY_SPLITTING',
          title: `Nghi vấn xé lẻ ${dailyGroup.count} HĐ trong cùng ngày ${invDate}`,
          detail: `Cùng đối tác MST ${partnerMst} lập ${dailyGroup.count} hóa đơn trong ngày ${invDate}; mỗi HĐ < ${formatMoneyVnd(cashLimitApplicable)} nhưng tổng cộng = ${formatMoneyVnd(dailyGroup.totalPayment)} (≥ ${cashLimitLabel} đ). Bắt buộc thanh toán không dùng tiền mặt để khấu trừ GTGT & tính chi phí TNDN.`,
          severity: 'medium',
          category: 'splitting',
          legalBasis: cashLegalBasis,
          weight: 28
        });
      } else if (
        (isPost5mRule && totalPay >= 4_500_000 && totalPay < 5_000_000) ||
        (!isPost5mRule && totalPay >= 19_000_000 && totalPay < 20_000_000)
      ) {
        flags.push({
          code: 'NEAR_THRESHOLD_AMOUNT',
          title: `Giá trị hóa đơn sát ngưỡng ${cashLimitLabel} đ`,
          detail: `Tổng thanh toán (đã gồm GTGT) = ${formatMoneyVnd(totalPay)}, nằm ngay dưới ngưỡng bắt buộc thanh toán không dùng tiền mặt (${cashLimitLabel} đ). Cần rà soát tính hợp lý của giao dịch.`,
          severity: payMethod.isPureCash ? 'medium' : 'info',
          category: 'splitting',
          legalBasis: cashLegalBasis,
          weight: payMethod.isPureCash ? 18 : 10
        });
      }
    }

    // Rule 6: Thiếu mã CQT đối với ký hiệu hóa đơn có mã ('C')
    const symbolUpper = String(inv.khhdon || '').toUpperCase();
    const isCodeSeries = /^\dC/.test(symbolUpper) || symbolUpper.includes('C2');
    if (isCodeSeries && !inv.hsgcma && !inv.mhdon && !inv.isPos && Number(inv.tthdon) !== 4) {
      flags.push({
        code: 'MISSING_CQT_CODE_ON_C',
        title: 'Hóa đơn ký hiệu có mã (C) nhưng thiếu mã CQT',
        detail: `Ký hiệu "${inv.khhdon}" thuộc loại hóa đơn có mã của Cơ quan Thuế nhưng chưa ghi nhận mã CQT (hsgcma = false). Không đủ điều kiện sử dụng kê khai khấu trừ.`,
        severity: 'high',
        category: 'compliance',
        legalBasis: 'Khoản 2 Điều 17 Nghị định 123/2020/NĐ-CP',
        weight: 40
      });
    }

    // Rule 7: Sai lệch số học (Tiền chưa thuế + Tiền thuế != Tổng thanh toán)
    if (Number(inv.tthdon) !== 4 && totalPay > 0) {
      const diff = Math.abs(beforeTax + vatAmount - totalPay);
      if (diff > 1000 && beforeTax > 0) {
        flags.push({
          code: 'AMOUNT_MISMATCH',
          title: `Chênh lệch cộng tiền trên hóa đơn (${formatMoneyVnd(diff)})`,
          detail: `Tiền chưa thuế (${formatMoneyVnd(beforeTax)}) + Thuế GTGT (${formatMoneyVnd(vatAmount)}) ≠ Tổng thanh toán (${formatMoneyVnd(totalPay)}). Cần mở bản gốc/XML kiểm tra dòng chiết khấu hoặc phí khác.`,
          severity: 'medium',
          category: 'anomaly',
          weight: 22
        });
      }
    }

    // Rule 8: Hóa đơn mua vào thiếu hoặc sai định dạng MST người bán (hỗ trợ cả CCCD 12 số theo TT 86/2024/TT-BTC)
    if (inv.loaiHdon === 'purchase' && !isValidMstFormat(inv.nbmst)) {
      flags.push({
        code: 'INVALID_SELLER_MST',
        title: 'MST người bán trên hóa đơn mua vào không hợp lệ',
        detail: `MST người bán ghi nhận "${inv.nbmst || '(Trống)'}" không đúng chuẩn 10 chữ số, 10-3 chữ số hoặc 12 chữ số định danh cá nhân (CCCD theo TT 86/2024/TT-BTC).`,
        severity: 'high',
        category: 'compliance',
        legalBasis: 'Điều 10 NĐ 123/2020/NĐ-CP & Thông tư 86/2024/TT-BTC',
        weight: 35
      });
    } else if (
      Number(inv.tthdon) !== 4 &&
      invDate &&
      invDate < '2025-07-01' &&
      (isPersonalIdTaxCode(inv.nbmst) || isPersonalIdTaxCode(inv.nmmst))
    ) {
      const personalCode = isPersonalIdTaxCode(inv.nbmst) ? normalizeTaxCode(inv.nbmst) : normalizeTaxCode(inv.nmmst);
      flags.push({
        code: 'PERSONAL_ID_MST_PRE_2025_07',
        title: 'HĐ trước 01/07/2025 sử dụng Số ĐDCN (CCCD 12 số) làm MST',
        detail: `Mã ${personalCode} có định dạng 12 chữ số định danh cá nhân. Theo Thông tư 86/2024/TT-BTC, việc sử dụng số định danh cá nhân thay MST hộ/cá nhân kinh doanh áp dụng chính thức từ 01/07/2025.`,
        severity: 'info',
        category: 'compliance',
        legalBasis: 'Thông tư 86/2024/TT-BTC (hiệu lực từ 01/07/2025)',
        weight: 6
      });
    }

    // Rule 9: Lệch ngày ký số và ngày lập hóa đơn > 1 ngày
    if (inv.signedDate && inv.tdlap && Number(inv.tthdon) !== 4) {
      const tdlapDay = String(inv.tdlap).substring(0, 10);
      const signedDay = String(inv.signedDate).substring(0, 10);
      if (/^\d{4}-\d{2}-\d{2}$/.test(tdlapDay) && /^\d{4}-\d{2}-\d{2}$/.test(signedDay)) {
        const diffDays = Math.abs(Date.parse(signedDay) - Date.parse(tdlapDay)) / 86400000;
        if (diffDays > 1) {
          flags.push({
            code: 'SIGN_DATE_MISMATCH',
            title: `Ngày ký số lệch ngày lập (${Math.round(diffDays)} ngày)`,
            detail: `Ngày lập hóa đơn: ${tdlapDay}, Ngày ký số: ${signedDay}. Thời điểm xác định nghĩa vụ kê khai thuế cần đối chiếu theo Công văn hướng dẫn của CQT.`,
            severity: 'medium',
            category: 'compliance',
            legalBasis: 'Khoản 9 Điều 10 Nghị định 123/2020/NĐ-CP',
            weight: 20
          });
        }
      }
    }

    // Rule 10: Hóa đơn B2B giá trị lớn lập vào khung giờ đêm bất thường (23:00 - 05:00)
    if (!inv.isPos && totalPay >= 20_000_000 && Number(inv.tthdon) !== 4) {
      const timeMatch = String(inv.tdlap || '').match(/T(\d{2}):(\d{2})/);
      if (timeMatch) {
        const hour = Number(timeMatch[1]);
        if (hour >= 23 || hour < 5) {
          flags.push({
            code: 'OFF_HOURS_ISSUANCE',
            title: `Lập hóa đơn giá trị lớn ngoài giờ hành chính (${timeMatch[1]}:${timeMatch[2]})`,
            detail: `Hóa đơn không phải máy tính tiền giá trị ${formatMoneyVnd(totalPay)} được lập lúc ${timeMatch[1]}:${timeMatch[2]}. Cần đối chiếu chứng từ giao nhận thực tế.`,
            severity: 'info',
            category: 'anomaly',
            weight: 8
          });
        }
      }
    }

    // Rule 11: Hóa đơn bị hủy / thay thế / điều chỉnh
    if (Number(inv.tthdon) === 4) {
      flags.push({
        code: 'STATUS_CANCELLED',
        title: 'Hóa đơn đã bị hủy (Không kê khai khấu trừ/doanh thu)',
        detail: 'Trạng thái trên Cổng Thuế là Hóa đơn bị hủy. Không tính vào Hệ số K và bảng kê thuế GTGT hợp lệ.',
        severity: 'info',
        category: 'compliance',
        weight: 5
      });
    } else if ([2, 3, 5, 6].includes(Number(inv.tthdon))) {
      flags.push({
        code: 'STATUS_REPLACED_ADJUSTED',
        title: `Hóa đơn ở trạng thái ${inv.tthdonLabel || 'Thay thế / Điều chỉnh'}`,
        detail: 'Cần đối chiếu cùng hóa đơn gốc bị thay thế/điều chỉnh để tránh kê khai trùng hoặc thiếu.',
        severity: 'info',
        category: 'compliance',
        weight: 5
      });
    }

    // Deterministic level and capped 0-100 score directly matching triggered flag weights
    let level: InvoiceRiskAssessment['level'] = 'safe';
    if (flags.some(f => f.severity === 'high')) level = 'high';
    else if (flags.some(f => f.severity === 'medium')) level = 'medium';
    else if (flags.length > 0) level = 'info';

    const rawScore = flags.reduce((sum, f) => sum + f.weight, 0);
    const score = Math.min(100, rawScore);

    if (level === 'high') highRiskCount += 1;
    else if (level === 'medium') mediumRiskCount += 1;
    else if (level === 'info') infoCount += 1;
    else safeCount += 1;

    assessmentsById[inv.id] = {
      invoiceId: inv.id,
      level,
      score,
      flags
    };
  }

  return {
    totalScanned: invoices.length,
    highRiskCount,
    mediumRiskCount,
    infoCount,
    safeCount,
    watchlistMatchCount,
    riskyMstMatchCount,
    cashViolationCount,
    splittingCount,
    totalPurchaseBeforeTax,
    totalSoldBeforeTax,
    openingInventory,
    kValue,
    kStatus,
    kByMonth,
    topSuppliers: topSuppliers.slice(0, 15),
    assessmentsById,
    allPartnerTaxCodes: Array.from(partnerTaxCodeSet)
  };
}

export function exportRiskReportToExcel(
  invoices: GDTInvoice[],
  summary: RiskAnalysisSummary,
  watchlist: WatchlistEnterprise[],
  config: RiskConfig,
  taxCode: string
): void {
  const wb = XLSX.utils.book_new();

  // Sheet 1: Tổng hợp Rủi ro & Hệ số K
  const kDisplay = Number.isFinite(summary.kValue) ? Number(summary.kValue.toFixed(3)) : 'Không có đầu vào';
  const overviewRows: any[][] = [
    ['BÁO CÁO CẢNH BÁO RỦI RO HÓA ĐƠN ĐIỆN TỬ & PHÂN TÍCH HỆ SỐ K'],
    [`Mã số thuế doanh nghiệp: ${taxCode || '---'}`, '', `Ngày xuất: ${new Date().toLocaleDateString('vi-VN')}`],
    [],
    ['CHỈ TIÊU PHÂN TÍCH', 'GIÁ TRỊ', 'GHI CHÚ / NGƯỠNG CẢNH BÁO'],
    ['Tổng số hóa đơn đã quét', summary.totalScanned, 'Bao gồm hóa đơn mua vào & bán ra'],
    ['Hóa đơn Rủi ro cao', summary.highRiskCount, 'Trùng DN rủi ro, MST ngừng HĐ, mua vào TM ≥ 5tr (GTGT 48/2024 & TNDN 67/2025), thiếu mã CQT'],
    ['Hóa đơn Cảnh báo trung bình', summary.mediumRiskCount, 'Hệ số K vượt ngưỡng, xé lẻ HĐ, lệch số học/ngày ký'],
    ['Hóa đơn Lưu ý kiểm tra', summary.infoCount, 'TM/CK cần chứng từ, ngoài giờ, hủy/điều chỉnh'],
    ['Hóa đơn An toàn', summary.safeCount, 'Chưa phát hiện dấu hiệu bất thường'],
    ['Tổng tiền hàng mua vào chưa thuế (1)', summary.totalPurchaseBeforeTax, 'Không tính hóa đơn đã hủy'],
    ['Giá trị hàng tồn kho đầu kỳ khai báo (2)', summary.openingInventory, 'Người dùng nhập tại tab Cảnh báo rủi ro'],
    ['Tổng doanh thu bán ra chưa thuế (3)', summary.totalSoldBeforeTax, 'Không tính hóa đơn đã hủy'],
    ['Hệ số K = (3) / [(1) + (2)]', kDisplay, `Ngưỡng cảnh báo: ${config.kThreshold}`],
    [],
    ['PHÂN TÍCH HỆ SỐ K THEO THÁNG', 'MUA VÀO CHƯA THUẾ', 'BÁN RA CHƯA THUẾ', 'HỆ SỐ K', 'TRẠNG THÁI'],
    ...summary.kByMonth.map(m => [
      m.period,
      m.purchaseBeforeTax,
      m.soldBeforeTax,
      Number.isFinite(m.kValue) ? Number(m.kValue.toFixed(3)) : '∞',
      m.status === 'no_input' ? 'Thiếu đầu vào' : m.status === 'warning' ? `Vượt ngưỡng ${config.kThreshold}` : 'Bình thường'
    ])
  ];
  const ws1 = XLSX.utils.aoa_to_sheet(overviewRows);
  ws1['!cols'] = [{ wch: 42 }, { wch: 24 }, { wch: 44 }, { wch: 16 }, { wch: 24 }];
  XLSX.utils.book_append_sheet(wb, ws1, '1. Tong_Hop_He_So_K');

  // Sheet 2: Chi tiết Hóa đơn có cảnh báo
  const flaggedRows: any[][] = [
    [
      'STT',
      'Loại HĐ',
      'Ký hiệu',
      'Số HĐ',
      'Ngày lập',
      'MST đối tác',
      'Tên đối tác',
      'Tiền chưa thuế',
      'Tổng thanh toán',
      'Hình thức TT',
      'Mức độ rủi ro',
      'Điểm rủi ro',
      'Chi tiết cờ cảnh báo'
    ]
  ];
  let idx = 1;
  for (const inv of invoices) {
    const assess = summary.assessmentsById[inv.id];
    if (!assess || assess.flags.length === 0) continue;
    const levelLabel =
      assess.level === 'high' ? 'Rủi ro cao' : assess.level === 'medium' ? 'Cảnh báo TB' : 'Lưu ý';
    const flagSummary = assess.flags.map((f, i) => `${i + 1}. [${f.title}] ${f.detail}`).join(' | ');
    flaggedRows.push([
      idx++,
      inv.loaiHdon === 'sold' ? 'Bán ra' : 'Mua vào',
      `${inv.khmshdon}/${inv.khhdon}`,
      inv.shdon,
      String(inv.tdlap || '').substring(0, 10),
      inv.loaiHdon === 'sold' ? inv.nmmst : inv.nbmst,
      inv.loaiHdon === 'sold' ? inv.nmten : inv.nbten,
      inv.tgtcthue,
      inv.tgtttbso,
      inv.htttoan || '',
      levelLabel,
      assess.score,
      flagSummary
    ]);
  }
  const ws2 = XLSX.utils.aoa_to_sheet(flaggedRows);
  ws2['!cols'] = [
    { wch: 6 },
    { wch: 10 },
    { wch: 14 },
    { wch: 12 },
    { wch: 12 },
    { wch: 16 },
    { wch: 32 },
    { wch: 16 },
    { wch: 16 },
    { wch: 12 },
    { wch: 14 },
    { wch: 12 },
    { wch: 70 }
  ];
  XLSX.utils.book_append_sheet(wb, ws2, '2. Hoa_Don_Canh_Bao');

  // Sheet 3: Danh sách DN rủi ro đang đối chiếu
  const wlRows: any[][] = [
    ['STT', 'Mã số thuế', 'Tên doanh nghiệp', 'Lý do / Ghi chú cảnh báo', 'Nguồn danh sách', 'Ngày thêm'],
    ...watchlist.map((w, i) => [i + 1, w.taxCode, w.name || '', w.reason || '', w.source || '', w.addedAt.substring(0, 10)])
  ];
  const ws3 = XLSX.utils.aoa_to_sheet(wlRows);
  ws3['!cols'] = [{ wch: 6 }, { wch: 18 }, { wch: 36 }, { wch: 44 }, { wch: 28 }, { wch: 14 }];
  XLSX.utils.book_append_sheet(wb, ws3, '3. Danh_Sach_DN_Rui_Ro');

  const safeTax = (taxCode || 'GDT').replace(/[^A-Za-z0-9_-]/g, '');
  XLSX.writeFile(wb, `Canh_Bao_Rui_Ro_Hoa_Don_MST_${safeTax}_${new Date().toISOString().substring(0, 10)}.xlsx`);
}
