import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { extractTaxpayerFromInvoices } from '../src/services/taxpayerLookupService.ts';
import { GDTInvoice } from '../src/types.ts';

describe('Taxpayer Lookup from Invoices', () => {
  const mockInvoices: GDTInvoice[] = [
    {
      id: 'inv_1',
      nbmst: '0100109106',
      nbten: 'TẬP ĐOÀN CÔNG NGHIỆP - VIỄN THÔNG QUÂN ĐỘI',
      nbdchi: 'Số 1 Giang Văn Minh, Phường Kim Mã, Quận Ba Đình, Hà Nội',
      nmmst: '0312345678',
      nmten: 'CÔNG TY TNHH THƯƠNG MẠI & DỊCH VỤ ABC',
      nmdchi: '123 Nguyễn Thị Minh Khai, Quận 1, TP. Hồ Chí Minh',
      khhdon: '1C24TAA',
      shdon: '0000001',
      tdlap: '2026-03-15',
      tgttthue: 1000000,
      tgtthue: 100000,
      loaiHdon: 'sold'
    },
    {
      id: 'inv_2',
      nbmst: '0312345678',
      nbten: 'CÔNG TY TNHH THƯƠNG MẠI & DỊCH VỤ ABC',
      nbdchi: '123 Nguyễn Thị Minh Khai, Quận 1, TP. Hồ Chí Minh',
      nmmst: '079085001234', // 12-digit CCCD hộ kinh doanh
      nmten: 'HỘ KINH DOANH NGUYỄN VĂN AN',
      nmdchi: '45 Võ Văn Tần, Phường 6, Quận 3, TP. Hồ Chí Minh',
      khhdon: '1C24TBB',
      shdon: '0000002',
      tdlap: '2026-03-16',
      tgttthue: 5000000,
      tgtthue: 500000,
      loaiHdon: 'sold'
    }
  ];

  test('Extracts seller info correctly when matching tax code', () => {
    const result = extractTaxpayerFromInvoices('0100109106', mockInvoices);
    assert.ok(result);
    assert.equal(result.name, 'TẬP ĐOÀN CÔNG NGHIỆP - VIỄN THÔNG QUÂN ĐỘI');
    assert.equal(result.address, 'Số 1 Giang Văn Minh, Phường Kim Mã, Quận Ba Đình, Hà Nội');
  });

  test('Extracts buyer info correctly when matching tax code', () => {
    const result = extractTaxpayerFromInvoices('0312345678', mockInvoices);
    assert.ok(result);
    assert.equal(result.name, 'CÔNG TY TNHH THƯƠNG MẠI & DỊCH VỤ ABC');
    assert.equal(result.address, '123 Nguyễn Thị Minh Khai, Quận 1, TP. Hồ Chí Minh');
  });

  test('Extracts 12-digit CCCD hộ kinh doanh info correctly (TT 86/2024/TT-BTC)', () => {
    const result = extractTaxpayerFromInvoices('079085001234', mockInvoices);
    assert.ok(result);
    assert.equal(result.name, 'HỘ KINH DOANH NGUYỄN VĂN AN');
    assert.equal(result.address, '45 Võ Văn Tần, Phường 6, Quận 3, TP. Hồ Chí Minh');
  });

  test('Returns null when no invoice matches tax code', () => {
    const result = extractTaxpayerFromInvoices('9999999999', mockInvoices);
    assert.equal(result, null);
  });
});
