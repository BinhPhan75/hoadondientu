export const prepareOriginalInvoiceHtml = (html: string): string => {
  if (!html) return html;

  // Gỡ bỏ inline height và overflow:hidden trên thẻ .VATTEMP hoặc container
  let processedHtml = html
    .replace(/<div([^>]*class=["'][^"']*(?:VATTEMP|invtable|invoice-content|content)[^"']*["'][^>]*)style=["']([^"']*)["']/gi, (match, p1, style) => {
      const cleanStyle = style
        .replace(/(?:max-)?height\s*:\s*[^;]+;?/gi, 'height: auto !important;')
        .replace(/overflow\s*:\s*[^;]+;?/gi, 'overflow: visible !important;');
      return `<div${p1}style="${cleanStyle}"`;
    });

  if (/id=["']gdt-original-page-style["']/i.test(processedHtml)) return processedHtml;
  const style = `<style id="gdt-original-page-style">
    @page { size: A4 portrait; margin: 8mm 6mm; }
    html, body { 
      margin: 0 !important; 
      padding: 0 !important; 
      background: #fff !important; 
      height: auto !important; 
      overflow: visible !important; 
    }
    .VATTEMP, .VATTEMP .content, .VATTEMP #main-content, .VATTEMP .invtable, .VATTEMP .invtable-content,
    .main-page, .invoice-container, .invoice-content, .invoice-body, #invoice, #invoiceContent,
    .table-invoice, .tbl-custom, .inv-table, .container, #container, .panel-body {
      height: auto !important; 
      min-height: 0 !important; 
      max-height: none !important; 
      overflow: visible !important; 
      position: relative !important;
    }
    table, .invtable, .table-invoice, .res-tb { 
      width: 100% !important; 
      max-width: 100%; 
      page-break-inside: auto !important; 
      break-inside: auto !important; 
    }
    thead, .invtable thead { display: table-header-group !important; }
    tfoot, .invtable tfoot { display: table-footer-group !important; }
    tr, .invtable tr, .prds tr, .data, img, .invoice-row, .invoice-item { 
      break-inside: avoid !important; 
      page-break-inside: avoid !important; 
    }
    .page-break, .pageBreak, .invoice-page { break-after: page; page-break-after: always; }
    .ft-sign, #footer, .footer, .sign-dx, .nextpage { 
      break-inside: avoid !important; 
      page-break-inside: avoid !important; 
    }
    @media print { 
      body { background: #fff !important; } 
      .print-actions, #inbt { display: none !important; }
    }
  </style>`;
  if (/<\/head>/i.test(processedHtml)) return processedHtml.replace(/<\/head>/i, `${style}</head>`);
  return `${style}${processedHtml}`;
};
