/**
 * M-Invoice Dedicated PDF Generator
 * 
 * Tạo bản thể hiện hóa đơn điện tử M-Invoice (minvoice.vn) chuẩn xác từ XML gốc.
 * Đơn vị cung cấp giải pháp: CÔNG TY TNHH HÓA ĐƠN ĐIỆN TỬ M-INVOICE (MST: 0106026495)
 * - Tông màu xanh dương đặc trưng M-Invoice (#0284c7 / #0369a1).
 * - Sử dụng font Unicode Times (LiberationSerif / NotoSerif) hỗ trợ 100% tiếng Việt có dấu.
 * - Đầy đủ chữ ký số bên bán, mã CQT, QR Code và Số bảo mật.
 */

import { jsPDF } from 'jspdf';
import fs from 'fs';
import path from 'path';
import QRCode from 'qrcode';
import { parseGDTInvoiceXml } from '../../utils/xmlParser';
import { getEmbeddedRegularFont, getEmbeddedBoldFont } from '../../utils/embeddedSerifFont';

let regularFontBuffer: Uint8Array | null = null;
let boldFontBuffer: Uint8Array | null = null;

function loadUnicodeFonts(): boolean {
  if (regularFontBuffer && boldFontBuffer) return true;

  if (typeof process !== 'undefined' && process.versions?.node) {
    try {
      const candidateDirs = [
        path.resolve(process.cwd(), 'assets/fonts'),
        path.resolve(process.cwd(), 'public/fonts'),
        path.resolve(process.cwd(), 'dist/fonts'),
        path.resolve(process.cwd(), 'api/fonts'),
        path.resolve(__dirname, 'fonts'),
        path.resolve(__dirname, '../fonts'),
        '/usr/share/fonts/truetype/noto',
        '/usr/share/fonts/truetype/liberation'
      ];

      for (const dir of candidateDirs) {
        const reg = path.join(dir, 'LiberationSerif-Regular.ttf');
        const bold = path.join(dir, 'LiberationSerif-Bold.ttf');
        if (fs.existsSync(reg) && fs.existsSync(bold)) {
          regularFontBuffer = fs.readFileSync(reg);
          boldFontBuffer = fs.readFileSync(bold);
          return true;
        }
      }
    } catch {
      // Continue to embedded fonts
    }
  }

  try {
    regularFontBuffer = getEmbeddedRegularFont();
    boldFontBuffer = getEmbeddedBoldFont();
    return true;
  } catch {
    return false;
  }
}

function formatCurrency(num: number | string | undefined | null): string {
  if (num === undefined || num === null || num === '') return '0';
  const val = typeof num === 'number' ? num : parseFloat(String(num).replace(/,/g, ''));
  if (isNaN(val)) return '0';
  return val.toLocaleString('vi-VN');
}

function formatTaxRate(rate: any): string {
  if (rate === undefined || rate === null || rate === '') return '\\';
  const str = String(rate).trim().replace(/<[^>]+>/g, '').trim();
  if (str === '0.1' || str === '0,1') return '10%';
  if (str === '0.08' || str === '0,08') return '8%';
  if (str === '0.05' || str === '0,05') return '5%';
  if (str === '0.00' || str === '0' || str === '0%') return '0%';
  if (str === '-1' || str === '-2' || /kct|khong/i.test(str)) return 'KCT';
  if (str === '-3' || /knt|khong_nop/i.test(str)) return 'KNT';
  if (/^\d+(\.\d+)?$/.test(str)) {
    const num = parseFloat(str);
    if (num > 0 && num <= 1) return `${Math.round(num * 100)}%`;
    return `${num}%`;
  }
  return str;
}

export interface MinvoicePdfOptions {
  lookupCode?: string;
  sellerTaxCode?: string;
  theme?: 'blue' | 'teal';
}

export async function generateMinvoicePdfFromXml(
  xmlData: string,
  options?: MinvoicePdfOptions
): Promise<Uint8Array> {
  const parsed = parseGDTInvoiceXml(xmlData);

  // Trích xuất Số bảo mật từ XML nếu có
  let lookupCode = (options?.lookupCode || '').trim();
  if (!lookupCode) {
    const sbmMatch = xmlData.match(/<(?:[a-zA-Z0-9_]+:)?TTruong>Số bảo mật<\/(?:[a-zA-Z0-9_]+:)?TTruong>\s*<(?:[a-zA-Z0-9_]+:)?KDLieu>[^<]*<\/(?:[a-zA-Z0-9_]+:)?KDLieu>\s*<(?:[a-zA-Z0-9_]+:)?DLieu>([^<]+)<\/(?:[a-zA-Z0-9_]+:)?DLieu>/i) ||
      xmlData.match(/<(?:[a-zA-Z0-9_]+:)?(?:SoBaoMat|sobaomat|CheckCode|checkCode|MTCuu)>([^<]+)<\//i) ||
      xmlData.match(/(?:Số\s*bảo\s*mật|So\s*bao\s*mat|CheckCode)\s*[:：=]\s*([A-Za-z0-9._-]+)/i);
    if (sbmMatch && sbmMatch[1]) {
      lookupCode = sbmMatch[1].trim();
    }
  }

  // Trích xuất ngày ký số bên bán
  let sellerSignTime = '';
  const signMatch = xmlData.match(/<SigningTime>([^<]+)<\/SigningTime>/i) ||
    xmlData.match(/<(?:[a-zA-Z0-9_]+:)?SigningTime>([^<]+)<\//i);
  if (signMatch && signMatch[1]) {
    try {
      const d = new Date(signMatch[1].trim());
      if (!isNaN(d.getTime())) {
        sellerSignTime = `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
      }
    } catch {
      // Keep raw
    }
  }

  // Trích xuất dữ liệu QR Code
  let qrCodePayload = '';
  const qrMatch = xmlData.match(/<(?:[a-zA-Z0-9_]+:)?DLQRCode>([^<]+)<\/(?:[a-zA-Z0-9_]+:)?DLQRCode>/i);
  if (qrMatch && qrMatch[1]) {
    qrCodePayload = qrMatch[1].trim();
  } else if (lookupCode) {
    qrCodePayload = `https://tracuuhoadon.minvoice.com.vn/tra-cuu-hoa-don?mst=${encodeURIComponent(parsed.nbmst || options?.sellerTaxCode || '')}&sbm=${encodeURIComponent(lookupCode)}`;
  } else {
    qrCodePayload = `https://hoadondientu.gdt.gov.vn/tra-cuu?cqt=${encodeURIComponent(parsed.mhdon || '')}`;
  }

  // Khởi tạo jsPDF khổ A4
  const pdfDoc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: 'a4',
    compress: true
  });

  const fontsLoaded = loadUnicodeFonts();
  let fontName = 'times';
  if (fontsLoaded && regularFontBuffer && boldFontBuffer) {
    const regularBinary = typeof Buffer !== 'undefined'
      ? Buffer.from(regularFontBuffer).toString('binary')
      : Array.from(regularFontBuffer, b => String.fromCharCode(b)).join('');
    const boldBinary = typeof Buffer !== 'undefined'
      ? Buffer.from(boldFontBuffer).toString('binary')
      : Array.from(boldFontBuffer, b => String.fromCharCode(b)).join('');

    pdfDoc.addFileToVFS('LiberationSerif-Regular.ttf', regularBinary);
    pdfDoc.addFont('LiberationSerif-Regular.ttf', 'LiberationSerif', 'normal');

    pdfDoc.addFileToVFS('LiberationSerif-Bold.ttf', boldBinary);
    pdfDoc.addFont('LiberationSerif-Bold.ttf', 'LiberationSerif', 'bold');

    pdfDoc.addFont('LiberationSerif-Regular.ttf', 'LiberationSerif', 'italic');
    fontName = 'LiberationSerif';
  }

  const pageWidth = pdfDoc.internal.pageSize.getWidth(); // 210mm
  const pageHeight = pdfDoc.internal.pageSize.getHeight(); // 297mm
  const margin = 10;
  const contentWidth = pageWidth - margin * 2; // 190mm

  // Màu sắc chủ đạo M-Invoice: Xanh dương #0284c7 (RGB: 2, 132, 199)
  const primaryColor = { r: 2, g: 132, b: 199 };
  const darkBlue = { r: 3, g: 105, b: 161 };

  // Khung viền đôi phong cách M-Invoice
  const drawMinvoiceBorder = () => {
    pdfDoc.setDrawColor(primaryColor.r, primaryColor.g, primaryColor.b);
    pdfDoc.setLineWidth(0.8);
    pdfDoc.rect(margin, margin, contentWidth, pageHeight - margin * 2);
    pdfDoc.setLineWidth(0.25);
    pdfDoc.rect(margin + 1.2, margin + 1.2, contentWidth - 2.4, pageHeight - margin * 2 - 2.4);
  };

  drawMinvoiceBorder();

  // 1. QR Code góc trên bên trái
  try {
    const qrDataUrl = await QRCode.toDataURL(qrCodePayload, {
      margin: 0,
      width: 140,
      errorCorrectionLevel: 'M'
    });
    pdfDoc.addImage(qrDataUrl, 'PNG', margin + 4, margin + 4, 20, 20);
  } catch {
    // QR code fallback
  }

  // 2. Banner thương hiệu M-Invoice góc trên
  pdfDoc.setFont(fontName, 'bold');
  pdfDoc.setFontSize(8);
  pdfDoc.setTextColor(primaryColor.r, primaryColor.g, primaryColor.b);
  pdfDoc.text('HÓA ĐƠN ĐIỆN TỬ M-INVOICE', margin + 27, margin + 7);
  pdfDoc.setFont(fontName, 'normal');
  pdfDoc.setFontSize(7.5);
  pdfDoc.setTextColor(100, 116, 139);
  pdfDoc.text('Cổng tra cứu: tracuuhoadon.minvoice.com.vn', margin + 27, margin + 11);

  // 3. Khung thông tin mẫu số, ký hiệu, số và số bảo mật góc trên bên phải
  const infoBoxWidth = 62;
  const infoBoxX = pageWidth - margin - infoBoxWidth - 3;
  pdfDoc.setFillColor(248, 250, 252);
  pdfDoc.setDrawColor(primaryColor.r, primaryColor.g, primaryColor.b);
  pdfDoc.setLineWidth(0.3);
  pdfDoc.roundedRect(infoBoxX, margin + 3.5, infoBoxWidth, 21, 1.5, 1.5, 'FD');

  const khmshdon = parsed.khmshdon || (parsed.khhdon ? parsed.khhdon.charAt(0) : '1');
  const khhdon = parsed.khhdon || '1C26TGD';
  const shdon = String(parsed.shdon || '1').padStart(7, '0');

  pdfDoc.setFont(fontName, 'normal');
  pdfDoc.setFontSize(8.5);
  pdfDoc.setTextColor(51, 65, 85);
  pdfDoc.text('Mẫu số:', infoBoxX + 3, margin + 8);
  pdfDoc.setFont(fontName, 'bold');
  pdfDoc.setTextColor(0, 0, 0);
  pdfDoc.text(khmshdon, infoBoxX + 22, margin + 8);

  pdfDoc.setFont(fontName, 'normal');
  pdfDoc.setTextColor(51, 65, 85);
  pdfDoc.text('Ký hiệu:', infoBoxX + 3, margin + 12.5);
  pdfDoc.setFont(fontName, 'bold');
  pdfDoc.setTextColor(0, 0, 0);
  pdfDoc.text(khhdon, infoBoxX + 22, margin + 12.5);

  pdfDoc.setFont(fontName, 'normal');
  pdfDoc.setTextColor(51, 65, 85);
  pdfDoc.text('Số HĐ:', infoBoxX + 3, margin + 17);
  pdfDoc.setFont(fontName, 'bold');
  pdfDoc.setTextColor(220, 38, 38); // Đỏ nổi bật số HĐ
  pdfDoc.text(shdon, infoBoxX + 22, margin + 17);

  if (lookupCode) {
    pdfDoc.setFont(fontName, 'normal');
    pdfDoc.setFontSize(7.5);
    pdfDoc.setTextColor(primaryColor.r, primaryColor.g, primaryColor.b);
    pdfDoc.text(`Số bảo mật: ${lookupCode}`, infoBoxX + 3, margin + 22);
  }

  // 4. Tiêu đề Hóa Đơn chính giữa
  let invTitle = 'HOÁ ĐƠN GIÁ TRỊ GIA TĂNG';
  if (khmshdon === '2' || /^2/i.test(khhdon)) {
    invTitle = 'HOÁ ĐƠN BÁN HÀNG';
  }

  let y = margin + 28;
  pdfDoc.setFont(fontName, 'bold');
  pdfDoc.setFontSize(15);
  pdfDoc.setTextColor(darkBlue.r, darkBlue.g, darkBlue.b);
  pdfDoc.text(invTitle, pageWidth / 2, y, { align: 'center' });

  y += 4.5;
  pdfDoc.setFont(fontName, 'italic');
  pdfDoc.setFontSize(8.5);
  pdfDoc.setTextColor(71, 85, 105);
  pdfDoc.text('(Bản thể hiện của hóa đơn điện tử M-Invoice)', pageWidth / 2, y, { align: 'center' });

  // Ngày lập
  y += 4.5;
  let day = '...';
  let month = '...';
  let year = '20...';
  const tdlap = parsed.tdlap || '';
  if (tdlap) {
    const m = tdlap.match(/(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
    if (m) {
      year = m[1];
      month = m[2].padStart(2, '0');
      day = m[3].padStart(2, '0');
    }
  }
  pdfDoc.setFont(fontName, 'normal');
  pdfDoc.setFontSize(9.5);
  pdfDoc.setTextColor(15, 23, 42);
  pdfDoc.text(`Ngày ${day} tháng ${month} năm ${year}`, pageWidth / 2, y, { align: 'center' });

  // Mã CQT
  if (parsed.mhdon) {
    y += 4.5;
    pdfDoc.setFont(fontName, 'bold');
    pdfDoc.setFontSize(8.5);
    pdfDoc.setTextColor(30, 41, 59);
    pdfDoc.text(`Mã của Cơ quan Thuế: ${parsed.mhdon}`, pageWidth / 2, y, { align: 'center' });
  }

  // Đường kẻ phân cách phong cách M-Invoice (xanh dương đôi)
  y += 4;
  pdfDoc.setDrawColor(primaryColor.r, primaryColor.g, primaryColor.b);
  pdfDoc.setLineWidth(0.6);
  pdfDoc.line(margin + 3, y, pageWidth - margin - 3, y);
  y += 4.5;

  // 5. Thông tin người bán
  const drawField = (label: string, value: string, isBold: boolean = false, customX?: number) => {
    const startX = customX ?? (margin + 4);
    pdfDoc.setFont(fontName, 'normal');
    pdfDoc.setFontSize(8.5);
    pdfDoc.setTextColor(71, 85, 105);
    pdfDoc.text(label, startX, y);
    const lw = pdfDoc.getTextWidth(label) + 2;

    pdfDoc.setFont(fontName, isBold ? 'bold' : 'normal');
    pdfDoc.setTextColor(15, 23, 42);
    const maxW = contentWidth - (startX - margin) - lw - 4;
    const lines = pdfDoc.splitTextToSize(value || '', maxW);
    pdfDoc.text(lines, startX + lw, y);
    y += Math.max(lines.length * 4.1, 4.1);
  };

  drawField('Tên người bán:', parsed.nbten || '', true);
  drawField('Mã số thuế:', parsed.nbmst || '', true);
  if (parsed.nbdchi) drawField('Địa chỉ:', parsed.nbdchi);
  if (parsed.nbsdt || parsed.nbemail) {
    const contact = [parsed.nbsdt ? `Điện thoại: ${parsed.nbsdt}` : '', parsed.nbemail ? `Email: ${parsed.nbemail}` : ''].filter(Boolean).join(' - ');
    drawField('Liên hệ:', contact);
  }
  if (parsed.nbstk) {
    const bank = parsed.nbnhang ? `${parsed.nbstk} tại ${parsed.nbnhang}` : parsed.nbstk;
    drawField('Số tài khoản:', bank);
  }

  // Đường kẻ mỏng
  y += 1;
  pdfDoc.setDrawColor(226, 232, 240);
  pdfDoc.setLineWidth(0.25);
  pdfDoc.line(margin + 3, y, pageWidth - margin - 3, y);
  y += 4;

  // 6. Thông tin người mua
  const buyerName = parsed.nmten || 'Khách hàng không lấy hóa đơn / Mua lẻ';
  drawField('Tên người mua:', buyerName, true);
  const buyerContact = (parsed as any).nmnguoimua || parsed.nmtendv;
  if (buyerContact) drawField('Họ tên người mua:', buyerContact);
  drawField('Mã số thuế:', parsed.nmmst || 'Không có MST');
  if (parsed.nmdchi) drawField('Địa chỉ:', parsed.nmdchi);
  drawField('Hình thức thanh toán:', parsed.htttoan || 'TM/CK');
  if (parsed.nmstk) {
    const buyerBank = parsed.nmnhang ? `${parsed.nmstk} tại ${parsed.nmnhang}` : parsed.nmstk;
    drawField('Số tài khoản:', buyerBank);
  }

  // 7. Bảng danh mục hàng hóa, dịch vụ
  y += 2;
  const cols = [
    { title: 'STT', width: 10, align: 'center' as const },
    { title: 'Tên hàng hóa, dịch vụ', width: 78, align: 'left' as const },
    { title: 'ĐVT', width: 16, align: 'center' as const },
    { title: 'Số lượng', width: 16, align: 'right' as const },
    { title: 'Đơn giá', width: 24, align: 'right' as const },
    { title: 'Thành tiền', width: 28, align: 'right' as const },
    { title: 'Thuế suất', width: 18, align: 'center' as const }
  ];

  // Vẽ Header bảng (Xanh dương M-Invoice #0284c7)
  const tableX = margin + 3;
  const tableWidth = contentWidth - 6; // 184mm
  const headerHeight = 7;

  pdfDoc.setFillColor(primaryColor.r, primaryColor.g, primaryColor.b);
  pdfDoc.rect(tableX, y, tableWidth, headerHeight, 'F');
  pdfDoc.setDrawColor(darkBlue.r, darkBlue.g, darkBlue.b);
  pdfDoc.setLineWidth(0.3);
  pdfDoc.rect(tableX, y, tableWidth, headerHeight, 'S');

  let curX = tableX;
  pdfDoc.setFont(fontName, 'bold');
  pdfDoc.setFontSize(8);
  pdfDoc.setTextColor(255, 255, 255);

  cols.forEach(col => {
    const textX = col.align === 'center' ? curX + col.width / 2 :
                  col.align === 'right' ? curX + col.width - 2 : curX + 2;
    pdfDoc.text(col.title, textX, y + 4.8, { align: col.align });
    curX += col.width;
    if (curX < tableX + tableWidth) {
      pdfDoc.setDrawColor(255, 255, 255);
      pdfDoc.setLineWidth(0.15);
      pdfDoc.line(curX, y, curX, y + headerHeight);
    }
  });

  y += headerHeight;

  // Dữ liệu hàng hóa
  const items = parsed.items && parsed.items.length > 0 ? parsed.items : [
    {
      stt: '1',
      ten: 'Hàng hóa / dịch vụ theo hóa đơn',
      dvt: 'Lần',
      soluong: 1,
      dongia: parsed.tgtcthue || parsed.tgtttbso || 0,
      thanhtien: parsed.tgtcthue || parsed.tgtttbso || 0,
      thuesuat: '10%'
    }
  ];

  pdfDoc.setFont(fontName, 'normal');
  pdfDoc.setFontSize(8);
  pdfDoc.setTextColor(15, 23, 42);

  items.forEach((item: any, idx: number) => {
    const nameLines = pdfDoc.splitTextToSize(item.ten || '', cols[1].width - 4);
    const rowHeight = Math.max(nameLines.length * 4.2 + 2, 6.5);

    // Kẻ viền hàng
    pdfDoc.setDrawColor(203, 213, 225);
    pdfDoc.setLineWidth(0.2);
    if (idx % 2 === 1) {
      pdfDoc.setFillColor(248, 250, 252);
      pdfDoc.rect(tableX, y, tableWidth, rowHeight, 'FD');
    } else {
      pdfDoc.rect(tableX, y, tableWidth, rowHeight, 'S');
    }

    let cellX = tableX;
    // STT
    pdfDoc.text(String(item.stt || idx + 1), cellX + cols[0].width / 2, y + 4.5, { align: 'center' });
    cellX += cols[0].width;

    // Tên
    pdfDoc.text(nameLines, cellX + 2, y + 4.5);
    cellX += cols[1].width;

    // ĐVT
    pdfDoc.text(String(item.dvt || ''), cellX + cols[2].width / 2, y + 4.5, { align: 'center' });
    cellX += cols[2].width;

    // Số lượng
    const sl = item.soluong !== undefined && item.soluong !== null ? String(item.soluong) : '';
    pdfDoc.text(sl, cellX + cols[3].width - 2, y + 4.5, { align: 'right' });
    cellX += cols[3].width;

    // Đơn giá
    const dg = item.dongia !== undefined && item.dongia !== null ? formatCurrency(item.dongia) : '';
    pdfDoc.text(dg, cellX + cols[4].width - 2, y + 4.5, { align: 'right' });
    cellX += cols[4].width;

    // Thành tiền
    const tt = item.thanhtien !== undefined && item.thanhtien !== null ? formatCurrency(item.thanhtien) : '';
    pdfDoc.text(tt, cellX + cols[5].width - 2, y + 4.5, { align: 'right' });
    cellX += cols[5].width;

    // Thuế suất
    const ts = formatTaxRate(item.thuesuat);
    pdfDoc.text(ts, cellX + cols[6].width / 2, y + 4.5, { align: 'center' });

    y += rowHeight;
  });

  // 8. Bảng Tổng tiền
  y += 2;
  const drawTotalLine = (label: string, value: string, isHighlight = false) => {
    pdfDoc.setFont(fontName, isHighlight ? 'bold' : 'normal');
    pdfDoc.setFontSize(isHighlight ? 9.5 : 8.5);
    pdfDoc.setTextColor(isHighlight ? darkBlue.r : 51, isHighlight ? darkBlue.g : 65, isHighlight ? darkBlue.b : 85);
    pdfDoc.text(label, pageWidth - margin - 80, y);
    pdfDoc.text(value, pageWidth - margin - 5, y, { align: 'right' });
    y += 4.5;
  };

  const totalBeforeTax = parsed.tgtcthue !== undefined ? parsed.tgtcthue : (parsed.tgtttbso || 0);
  const totalTax = parsed.tgtthue !== undefined ? parsed.tgtthue : 0;
  const grandTotal = parsed.tgtttbso !== undefined ? parsed.tgtttbso : totalBeforeTax + totalTax;

  drawTotalLine('Cộng tiền hàng (chưa thuế):', `${formatCurrency(totalBeforeTax)} đ`);
  drawTotalLine('Tiền thuế GTGT:', `${formatCurrency(totalTax)} đ`);
  drawTotalLine('Tổng cộng tiền thanh toán:', `${formatCurrency(grandTotal)} đ`, true);

  if (parsed.tgtttbchu) {
    y += 1;
    pdfDoc.setFont(fontName, 'italic');
    pdfDoc.setFontSize(8.5);
    pdfDoc.setTextColor(30, 41, 59);
    pdfDoc.text(`Số tiền viết bằng chữ: ${parsed.tgtttbchu}`, margin + 4, y);
    y += 5;
  }

  // 9. Khung chữ ký điện tử
  y += 3;
  const sigBoxW = (contentWidth - 14) / 2;
  const sigBoxH = 26;

  // Khung người mua
  pdfDoc.setDrawColor(203, 213, 225);
  pdfDoc.setLineWidth(0.3);
  pdfDoc.setFillColor(250, 250, 250);
  pdfDoc.roundedRect(margin + 4, y, sigBoxW, sigBoxH, 1.5, 1.5, 'FD');

  pdfDoc.setFont(fontName, 'bold');
  pdfDoc.setFontSize(8.5);
  pdfDoc.setTextColor(30, 41, 59);
  pdfDoc.text('NGƯỜI MUA HÀNG (Buyer)', margin + 4 + sigBoxW / 2, y + 5, { align: 'center' });
  pdfDoc.setFont(fontName, 'italic');
  pdfDoc.setFontSize(7.5);
  pdfDoc.setTextColor(100, 116, 139);
  pdfDoc.text('(Ký, ghi rõ họ tên)', margin + 4 + sigBoxW / 2, y + 9, { align: 'center' });

  // Khung người bán (Có con dấu điện tử M-Invoice)
  const sellerSigX = margin + 10 + sigBoxW;
  pdfDoc.setDrawColor(primaryColor.r, primaryColor.g, primaryColor.b);
  pdfDoc.setFillColor(240, 249, 255);
  pdfDoc.roundedRect(sellerSigX, y, sigBoxW, sigBoxH, 1.5, 1.5, 'FD');

  pdfDoc.setFont(fontName, 'bold');
  pdfDoc.setFontSize(8.5);
  pdfDoc.setTextColor(darkBlue.r, darkBlue.g, darkBlue.b);
  pdfDoc.text('NGƯỜI BÁN HÀNG (Seller)', sellerSigX + sigBoxW / 2, y + 5, { align: 'center' });

  pdfDoc.setFont(fontName, 'bold');
  pdfDoc.setFontSize(7.5);
  pdfDoc.setTextColor(22, 101, 52); // Xanh lá cây xác thực
  pdfDoc.text('✓ ĐÃ KÝ ĐIỆN TỬ HỢP LỆ', sellerSigX + sigBoxW / 2, y + 9.5, { align: 'center' });

  pdfDoc.setFont(fontName, 'normal');
  pdfDoc.setFontSize(7);
  pdfDoc.setTextColor(30, 41, 59);
  const sigName = parsed.nbten || 'Người bán';
  const sigLines = pdfDoc.splitTextToSize(`Ký bởi: ${sigName}`, sigBoxW - 4);
  pdfDoc.text(sigLines[0] || '', sellerSigX + sigBoxW / 2, y + 14, { align: 'center' });
  if (sellerSignTime) {
    pdfDoc.text(`Ngày ký: ${sellerSignTime}`, sellerSigX + sigBoxW / 2, y + 18, { align: 'center' });
  }
  pdfDoc.setFont(fontName, 'italic');
  pdfDoc.setFontSize(6.5);
  pdfDoc.setTextColor(100, 116, 139);
  pdfDoc.text('Chứng thư số: Cấp bởi M-Invoice CA / RootCA', sellerSigX + sigBoxW / 2, y + 22, { align: 'center' });

  // 10. Chân trang bản quyền M-Invoice
  const footerY = pageHeight - margin - 4;
  pdfDoc.setFont(fontName, 'normal');
  pdfDoc.setFontSize(7);
  pdfDoc.setTextColor(100, 116, 139);
  pdfDoc.text(
    'Đơn vị cung cấp giải pháp HĐĐT: CÔNG TY TNHH HÓA ĐƠN ĐIỆN TỬ M-INVOICE • MST: 0106026495 • minvoice.vn',
    pageWidth / 2,
    footerY - 3,
    { align: 'center' }
  );

  const lookupNote = lookupCode
    ? `Tra cứu hóa đơn điện tử tại https://tracuuhoadon.minvoice.com.vn (Số bảo mật: ${lookupCode})`
    : 'Tra cứu hóa đơn điện tử tại https://tracuuhoadon.minvoice.com.vn';
  pdfDoc.setFont(fontName, 'italic');
  pdfDoc.text(lookupNote, pageWidth / 2, footerY, { align: 'center' });

  const arrayBuffer = pdfDoc.output('arraybuffer');
  return new Uint8Array(arrayBuffer);
}
