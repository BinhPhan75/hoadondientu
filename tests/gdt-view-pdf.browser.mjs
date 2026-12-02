import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createServer } from 'vite';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright');
const server = await createServer({ server: { host: '127.0.0.1', port: 0 }, logLevel: 'error' });
await server.listen();
let browser;
try {
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage();
  await page.route('**/test-invoice', route => route.fulfill({ contentType: 'text/html', body: '<html><body></body></html>' }));
  await page.goto(server.resolvedUrls.local[0] + 'test-invoice');
  const result = await page.evaluate(async () => {
    const { selectedInvoiceFiles } = await import('/src/services/batchDownloadService.ts');
    const invoice = { id: 'test', khhdon: 'C26TAA', shdon: '0007042', nbten: 'Test Seller', nbmst: '1234567890', tdlap: '2026-11-13', items: [], tgtttbso: 12345 };
    const file = await selectedInvoiceFiles(invoice, { includePdf: true, includeXml: false });
    return [file.sourceName, file.isOriginal, await file.pdfBlob.slice(0, 5).text(), file.pdfBlob.size];
  });
  assert.deepEqual(result.slice(0, 3), ['Bản hiển thị GDT', false, '%PDF-']);
  assert.ok(result[3] > 5000);
  console.log('GDT display PDF verified:', result[3], 'bytes');
} finally {
  await browser?.close();
  await server.close();
}
