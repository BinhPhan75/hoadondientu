export interface GDTAccountConfig {
  taxCode: string; // Mã số thuế (MST)
  password?: string; // Mật khẩu do CQT cấp
  taxpayerName?: string; // Tên người nộp thuế
  address?: string; // Địa chỉ doanh nghiệp
  province?: string;
  rememberMe: boolean;
  autoSaveSession: boolean;
  useHeadlessBrowser?: boolean;
  isRealGDT?: boolean; // True nếu đã đăng nhập thành công với Tổng cục Thuế thật
  autoSolveCaptcha?: boolean; // Tự động giải Captcha (như taihoadon.online)
  vietnamProxy?: string; // Proxy IP Việt Nam để truy cập Cổng Thuế không bị chặn
  customApiKey?: string; // API Key giải Captcha riêng (nếu có)
  manualToken?: string; // Token nạp trực tiếp từ Cổng Thuế
  includeElectronicInvoices?: boolean;
  includePosInvoices?: boolean;
}

export interface InvoiceItem {
  id?: string;
  lineNo: number; // STT
  itemName: string; // Tên hàng hóa, dịch vụ
  unit: string; // Đơn vị tính (kg, chiếc, gói, tháng, giờ, v.v.)
  quantity: number; // Số lượng
  unitPrice: number; // Đơn giá
  amount: number; // Thành tiền chưa thuế
  taxRate: string; // Thuế suất (0%, 5%, 8%, 10%, KCT - Không chịu thuế, KKKNT - Không kê khai nộp thuế)
  taxRatePercent: number; // 0, 5, 8, 10
  taxAmount: number; // Tiền thuế GTGT
  totalAmount: number; // Tổng cộng thành tiền sau thuế

  // Thông tin mở rộng & Trường tiếng Việt tương thích theo NĐ 123/TT 78
  itemCode?: string; // Mã hàng hóa (MHHDVu)
  discountAmount?: number; // Tiền chiết khấu (STCKhau)
  discountRate?: number; // Tỷ lệ chiết khấu (TLCKhau)
  nature?: number; // Tính chất dòng hàng (TChat: 1 Hàng hóa/DV, 2 Khuyến mại, 3 Chiết khấu, 4 Ghi chú)
  stt?: number;
  ten?: string;
  dvt?: string;
  sluong?: number;
  dgia?: number;
  thtien?: number;
  tthtien?: number;
  tsuat?: string;
  tthue?: number;
  mhhdvu?: string;
  tchat?: number;
  stckhau?: number;
  tlckhau?: number;
}

export interface GDTInvoice {
  id: string; // Unique identifier or CQT ID
  khmshdon: string; // Ký hiệu mẫu số hóa đơn (ví dụ: '1' - Hóa đơn GTGT, '2' - Hóa đơn bán hàng)
  khhdon: string; // Ký hiệu hóa đơn (ví dụ: '1C24TGT', '1C24TAA', '2K24MYY')
  shdon: string; // Số hóa đơn (ví dụ: '0000123', '0004589')
  tdlap: string; // Thời điểm lập hóa đơn (YYYY-MM-DDTHH:mm:ss)
  
  // Thông tin bên bán (Seller)
  nbmst: string; // MST bên bán
  nbten: string; // Tên bên bán
  nbdchi: string; // Địa chỉ bên bán
  nbsdt?: string; // SĐT bên bán
  nbemail?: string; // Email bên bán
  nbstk?: string; // Số tài khoản bên bán
  nbnhang?: string; // Ngân hàng bên bán
  stknh?: string; // Alias số tài khoản
  tnhanh?: string; // Alias tên ngân hàng

  // Thông tin bên mua (Buyer)
  nmmst: string; // MST bên mua
  nmten: string; // Tên bên mua
  nmtendv?: string; // Tên đơn vị bên mua
  nmdchi: string; // Địa chỉ bên mua
  nmsdt?: string;
  nmemail?: string;
  nmstk?: string;
  nmnhang?: string;

  // Giá trị tiền & Thuế
  tgtcthue: number; // Tổng tiền chưa thuế (VND)
  tgtthue: number; // Tiền thuế GTGT (VND)
  tgtttbso: number; // Tổng tiền thanh toán bằng số (VND)
  tgtttbchu: string; // Tổng tiền thanh toán bằng chữ
  htttoan?: string; // Hình thức thanh toán: TM/CK (Tiền mặt / Chuyển khoản)
  dvtte?: string; // Đơn vị tiền tệ (VND, USD)
  tygia?: number; // Tỷ giá (mặc định 1)
  thdon?: string; // Tên loại hóa đơn (HÓA ĐƠN GIÁ TRỊ GIA TĂNG, HÓA ĐƠN BÁN HÀNG,...)
  vatBreakdown?: Array<{ taxRate: string; amount: number; taxAmount: number }>; // Phân tích theo từng nhóm thuế suất

  // Trạng thái hóa đơn & Cơ quan thuế
  tthdon: number; // 1: Mới, 2: Thay thế, 3: Điều chỉnh, 4: Hủy, 5: Bị thay thế, 6: Bị điều chỉnh
  tthdonLabel?: string;
  ttxly: number; // 1: Đã cấp mã CQT, 2: Không mã, 3: Lỗi mã, 4: Đã tiếp nhận
  ttxlyLabel?: string;
  mhdon?: string; // Mã cơ quan thuế cấp (ví dụ: 00E9C762DA374972B...)
  hsgcma: boolean; // Có mã của CQT hay không
  loaiHdon: 'purchase' | 'sold'; // Mua vào hoặc Bán ra
  
  // Chữ ký số (DSCKS)
  hasDigitalSignature?: boolean;
  signerName?: string;
  signedDate?: string;
  caProvider?: string; // VNPT, Viettel, MISA, BKAV, FPT...
  certificate?: string; // Base64 X.509 Certificate
  buyerSignerName?: string;
  buyerSignedDate?: string;
  cqtSignature?: {
    signerName?: string;
    signedDate?: string;
    signatureValue?: string;
  };

  // Hàng hóa chi tiết
  items: InvoiceItem[];

  // Dữ liệu XML gốc & Nhà cung cấp
  rawXml?: string;
  provider?: string;
  msttcgp?: string; // Mã số thuế tổ chức giải pháp HĐĐT (MISA: 0101243150, Viettel: 0100109106, VNPT: 0100684378,...)
  tentcgp?: string; // Tên tổ chức giải pháp
  lookupCode?: string; // Mã tra cứu hóa đơn
  lookupUrl?: string; // Đường dẫn cổng tra cứu
  secretCode?: string; // Mã bí mật tra cứu
  sourceCompleteness?: 'summary' | 'detail' | 'summary-detail'; // Mức độ hoàn thiện dữ liệu

  // true nếu đây là hóa đơn điện tử khởi tạo từ máy tính tiền (POS). GDT trả
  // về nhóm hóa đơn này qua endpoint /api/sco-query riêng (khác /api/query
  // dùng cho hóa đơn thông thường) - xem server.ts và utils/gdtDetail.ts.
  isPos?: boolean;
}

export interface FilterParams {
  invoiceType: 'purchase' | 'sold' | 'both';
  fromDate: string; // YYYY-MM-DD
  toDate: string; // YYYY-MM-DD
  status: string; // 'all' | '1' | '2' | '3' | '4'
  cqtCodeStatus: 'all' | 'with_code' | 'without_code';
  sellerTaxCode: string;
  buyerTaxCode: string;
  searchKeyword: string;
  taxRateFilter: string; // 'all' | '0%' | '5%' | '8%' | '10%' | 'kct'
  riskFilter?: 'all' | 'any_risk' | 'high' | 'medium' | 'k_anomaly' | 'blacklist';
  minAmount?: number;
  maxAmount?: number;
}

export interface BatchDownloadConfig {
  includeXml: boolean;
  includePdf: boolean;
  includeExcel: boolean;
  folderStructure: 'flat' | 'by_month' | 'by_seller' | 'by_tax_rate';
  namingConvention: 'cqt_standard' | 'readable_seller_no' | 'date_mst_no';
  selectedInvoiceIds: string[];
}

export interface SeleniumLogEntry {
  id: string;
  timestamp: string;
  level: 'info' | 'success' | 'warning' | 'error' | 'step';
  message: string;
  stepName?: string;
  progress?: number; // 0 - 100
}

export interface MonthSyncChunk {
  id: string;
  monthIndex: number; // 0-based
  totalMonths: number;
  label: string; // e.g. "Tháng 01/2026"
  shortLabel: string; // e.g. "T01/26"
  fromDate: string; // YYYY-MM-DD
  toDate: string; // YYYY-MM-DD
  status: 'pending' | 'running' | 'completed' | 'failed' | 'skipped';
  purchaseCount: number;
  soldCount: number;
  totalCount: number;
  purchaseAmount: number; // Tiền hàng chưa thuế mua vào
  purchaseTax: number; // Thuế mua vào
  soldAmount: number; // Doanh thu chưa thuế bán ra
  soldTax: number; // Thuế bán ra
  totalAmount: number; // Tổng tiền hàng chưa thuế cả 2
  totalTax: number; // Tổng thuế
  totalPayment: number; // Tổng thanh toán
  errorMessage?: string;
  durationMs?: number;
}

export interface MultiMonthSyncState {
  isActive: boolean;
  isPaused: boolean;
  isCompleted: boolean;
  hasErrors: boolean;
  totalMonths: number;
  completedMonths: number;
  currentMonthIndex: number;
  currentMonthLabel: string;
  progressPercent: number;
  chunks: MonthSyncChunk[];
  totalInvoicesFound: number;
  totalPurchaseFound: number;
  totalSoldFound: number;
  totalBeforeTax: number;
  totalTax: number;
  totalPayment: number;
  isPosPhase?: boolean;
  posTotalChunks?: number;
  posCompletedChunks?: number;
  posInvoiceCount?: number;
  posCurrentRange?: string;
  posLastStatus?: string;
}

export interface GDTConnectionStatus {
  isConnected: boolean;
  isDemoMode: boolean;
  taxCode: string | null;
  taxpayerName: string | null;
  tokenExpire?: string;
  lastSyncTime?: string;
  totalInvoicesCount?: number;
}
