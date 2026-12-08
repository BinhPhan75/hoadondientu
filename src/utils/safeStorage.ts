/**
 * safeStorage.ts
 * Tiện ích truy cập localStorage an toàn, chống tràn bộ nhớ (QuotaExceededError).
 * Tự động dọn dẹp các cache hóa đơn chi tiết tạm thời khi dung lượng trình duyệt đầy.
 */

const TRANSIENT_PREFIXES = [
  'gdt_invoice_detail_',
  'taxpayer_info_',
  'taxpayer_status_',
  'thaison_portal_',
  'gdt_saved_invoices'
];

/**
 * Dọn dẹp các bản ghi cache tạm thời để giải phóng dung lượng cho các thiết lập quan trọng
 */
export function cleanTransientCache(): number {
  if (typeof window === 'undefined' || !window.localStorage) return 0;
  let clearedCount = 0;
  try {
    const keysToRemove: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && TRANSIENT_PREFIXES.some(prefix => key.startsWith(prefix))) {
        keysToRemove.push(key);
      }
    }
    for (const key of keysToRemove) {
      try {
        localStorage.removeItem(key);
        clearedCount++;
      } catch {}
    }
  } catch (err) {
    console.warn('[safeStorage] Lỗi khi dọn dẹp cache:', err);
  }
  return clearedCount;
}

/**
 * Xóa toàn bộ dữ liệu tạm thời nhưng giữ lại tài khoản đăng nhập
 */
export function cleanAllStorageExceptAccount(): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    const preserved: Record<string, string> = {};
    const keysToPreserve = ['gdt_saved_tax_code', 'gdt_saved_password', 'gdt_account_config'];
    for (const key of keysToPreserve) {
      const val = localStorage.getItem(key);
      if (val) preserved[key] = val;
    }

    localStorage.clear();

    for (const [key, val] of Object.entries(preserved)) {
      try {
        localStorage.setItem(key, val);
      } catch {}
    }
  } catch (err) {
    console.warn('[safeStorage] Lỗi khi làm sạch bộ nhớ:', err);
  }
}

export const safeStorage = {
  getItem(key: string): string | null {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  },

  setItem(key: string, value: string): boolean {
    if (typeof window === 'undefined' || !window.localStorage) return false;
    try {
      localStorage.setItem(key, value);
      return true;
    } catch (firstErr: any) {
      // Khi gặp QuotaExceededError hoặc lỗi lưu trữ
      console.warn(`[safeStorage] Lỗi lưu trữ key "${key}", đang tiến hành dọn cache:`, firstErr?.message);
      try {
        // Tự động giải phóng các cache hóa đơn chi tiết
        cleanTransientCache();
        // Thử lại lần 2 sau khi đã dọn dẹp
        localStorage.setItem(key, value);
        return true;
      } catch (retryErr: any) {
        console.warn(`[safeStorage] Không thể lưu trữ key "${key}" sau khi dọn dẹp:`, retryErr?.message);
        return false;
      }
    }
  },

  removeItem(key: string): void {
    if (typeof window === 'undefined' || !window.localStorage) return;
    try {
      localStorage.removeItem(key);
    } catch {}
  }
};
