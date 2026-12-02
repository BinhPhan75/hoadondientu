import type JSZip from 'jszip';
import type { GDTInvoice } from '../types';

export async function winIssuerPdf(zip: JSZip, invoice: GDTInvoice) {
  const series = String(invoice.khhdon || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  const number = String(invoice.shdon || '').replace(/\D/g, '').replace(/^0+(?=\d)/, '');
  const entry = Object.values(zip.files).find(file => {
    const match = file.name.split('/').pop()?.match(/^([A-Za-z0-9]+)_(\d+).*\.pdf$/i);
    return !file.dir && match && match[1].toUpperCase() === series && match[2].replace(/^0+(?=\d)/, '') === number;
  });
  if (!entry) return null;
  const bytes = await entry.async('arraybuffer');
  if (bytes.byteLength < 100 || bytes.byteLength > 18000000 || new TextDecoder().decode(bytes.slice(0, 5)) !== '%PDF-') return null;
  return new Blob([bytes], { type: 'application/pdf' });
}
