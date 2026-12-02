import assert from 'node:assert/strict';
import test from 'node:test';
import { downloadSingleInvoiceForBatch } from '../src/services/batchDownloadService';
import type { GDTInvoice } from '../src/types';
import { downloadGdtExport } from '../src/services/gdtOriginalExport';
import { fetchGdtInvoiceXml } from '../src/utils/gdtDetail';
import JSZip from 'jszip';

const invoice = { id: 'test', nbmst: '123', khhdon: 'C26TEST', shdon: '1', items: [] } as GDTInvoice;
test('reuse the stored invoice XML without an active session', async () => {
  const rawXml = '<HDon><DLHDon><TTChung/></DLHDon></HDon>';
  const result = await downloadGdtExport({ ...invoice, rawXml }, {});
  assert.equal(await result.blob.text(), rawXml);
});

test('retain the GDT archive containing a PDF without XML', async t => {
  const zip = new JSZip();
  zip.file('invoice.pdf', '%PDF-1.7');
  const bytes = await zip.generateAsync({ type: 'uint8array' });
  t.mock.method(globalThis, 'fetch', async () => new Response(bytes, { headers: { 'content-type': 'application/zip' } }));
  const result = await fetchGdtInvoiceXml(invoice, {}, undefined, true);
  assert.equal(result.exportType, 'application/zip');
  assert.deepEqual(result.originalBytes, bytes);
});
for (const status of [200, 404]) {
  test('GDT export HTTP ' + status, async t => {
    const xml = '<HDon><DLHDon/></HDon>';
    const previous = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
    Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: { getItem: () => '{"token":"test"}' } });
    t.after(() => previous ? Object.defineProperty(globalThis, 'sessionStorage', previous) : Reflect.deleteProperty(globalThis, 'sessionStorage'));
    t.mock.method(globalThis, 'fetch', async (url, init) => {
      assert.equal(url, '/api/gdt/invoice-detail');
      assert.equal(JSON.parse(init.body).originalExport, true);
      return new Response(xml, { status, headers: { 'Content-Type': 'application/xml' } });
    });
    const result = downloadSingleInvoiceForBatch(invoice);
    if (status === 404) return assert.rejects(result, /404/);
    const file = await result;
    assert.equal(file.isOriginal, false);
    assert.match(file.pdfFileName, /_GDT\.xml$/);
    assert.equal(await file.pdfBlob.text(), xml);
  });
}
