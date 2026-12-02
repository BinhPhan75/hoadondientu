/**
 * Minvoice Client: Hỗ trợ tự động điền, tra cứu và tải hóa đơn gốc M-Invoice (minvoice.vn / minvoice.com.vn)
 * Cổng tra cứu: https://tracuuhoadon.minvoice.com.vn/tra-cuu-hoa-don
 */


export interface MinvoiceDownloadParams {
  sellerTaxCode: string;
  lookupCode: string;
  invoiceNo?: string;
  invoiceSeries?: string;
  recaptchaToken?: string;
}

export async function fetchMinvoiceInvoicePdf(params: MinvoiceDownloadParams): Promise<{ blob: Blob; filename: string }> {
  const sellerTaxCode = params.sellerTaxCode.trim();
  const lookupCode = params.lookupCode.trim();

  if (!sellerTaxCode || !lookupCode) {
    throw new Error('Thiếu Mã số thuế bên bán hoặc Số bảo mật để tra cứu M-Invoice.');
  }

  const token = params.recaptchaToken?.trim();
  if (!token) throw new Error('Vui lòng xác thực trên cổng M-Invoice để tải PDF gốc.');

  const response = await fetch('/api/minvoice/download-pdf', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Accept': 'application/json, application/pdf'
    },
    body: JSON.stringify({
      sellerTaxCode,
      lookupCode,
      invoiceNo: params.invoiceNo,
      invoiceSeries: params.invoiceSeries,
      recaptchaToken: token || undefined,
      format: 'json'
    })
  });

  const contentType = response.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    const data = await response.json();
    if (!response.ok || !data.success) {
      throw new Error(data.error || `Lỗi tải hóa đơn M-Invoice (HTTP ${response.status})`);
    }

    if (!data.pdfBase64) {
      throw new Error('Dữ liệu PDF từ M-Invoice không hợp lệ.');
    }

    const binaryString = atob(data.pdfBase64);
    const bytes = new Uint8Array(binaryString.length);
    for (let i = 0; i < binaryString.length; i++) {
      bytes[i] = binaryString.charCodeAt(i);
    }

    const blob = new Blob([bytes], { type: 'application/pdf' });
    return {
      blob,
      filename: data.filename || `HoaDon_MInvoice_${sellerTaxCode}_${lookupCode}.pdf`
    };
  }

  if (!response.ok) {
    const errText = await response.text();
    throw new Error(errText || `Lỗi từ máy chủ M-Invoice (HTTP ${response.status})`);
  }

  const blob = await response.blob();
  if (blob.size < 500) {
    throw new Error('Dữ liệu trả về không phải tệp PDF hợp lệ.');
  }

  const disposition = response.headers.get('content-disposition');
  let filename = `HoaDon_MInvoice_${sellerTaxCode}_${lookupCode}.pdf`;
  if (disposition && disposition.includes('filename=')) {
    const match = disposition.match(/filename=["']?([^"']+)["']?/);
    if (match && match[1]) filename = decodeURIComponent(match[1]);
  }

  return { blob, filename };
}
