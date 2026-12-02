import assert from 'node:assert/strict';
import test from 'node:test';
import { downloadSingleInvoiceForBatch } from '../src/services/batchDownloadService';
import type { GDTInvoice } from '../src/types';

const invoice = { id: 'test', nbmst: '123', khhdon: 'C26TEST', shdon: '1', items: [] } as GDTInvoice;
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
