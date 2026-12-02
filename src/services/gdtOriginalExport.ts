import type { GDTInvoice } from '../types';

export async function downloadGdtExport(invoice: GDTInvoice, session: { token?: string; cookieHeader?: string }, signal?: AbortSignal) {
  if (!session.token) throw new Error('Cần đăng nhập Cổng Thuế để tải bản dự phòng.');
  const response = await fetch('/api/gdt/invoice-detail', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ invoice, token: session.token, cookieHeader: session.cookieHeader, originalExport: true }),
    signal: signal || AbortSignal.timeout(60000)
  });
  if (!response.ok) throw new Error('Cổng Thuế chưa trả về tệp hóa đơn (HTTP ' + response.status + ').');
  const blob = await response.blob();
  const extension = blob.type.includes('zip') ? 'zip' : blob.type.includes('xml') ? 'xml' : '';
  if (!extension || !blob.size) throw new Error('Tệp xuất từ Cổng Thuế không hợp lệ.');
  return { blob, extension };
}
