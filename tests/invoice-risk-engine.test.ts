import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeInvoicesRisk,
  DEFAULT_RISK_CONFIG,
  parseWatchlistImportText
} from '../src/services/invoiceRiskEngine';
import type { GDTInvoice } from '../src/types';

function makeInvoice(overrides: Partial<GDTInvoice> = {}): GDTInvoice {
  return {
    id: `inv_${Math.random().toString(36).slice(2, 9)}`,
    khmshdon: '1',
    khhdon: '1C25TAA',
    shdon: '0000001',
    tdlap: '2025-08-15T10:30:00',
    nbmst: '0101234567',
    nbten: 'Công ty NCC A',
    nbdchi: 'Hà Nội',
    nmmst: '0309876543',
    nmten: 'Công ty Mua B',
    nmdchi: 'TP.HCM',
    tgtcthue: 10000000,
    tgtthue: 1000000,
    tgtttbso: 11000000,
    tgtttbchu: 'Mười một triệu đồng',
    htttoan: 'CK',
    tthdon: 1,
    ttxly: 1,
    mhdon: '0011223344',
    hsgcma: true,
    loaiHdon: 'purchase',
    items: [],
    ...overrides
  };
}

test('parses watchlist text and deduplicates MST entries', () => {
  const raw = `
    STT,MST,Ten DN,Ghi chu
    1,0109998887,Cong ty Ma A,Bo dia chi kinh doanh
    2;0307776665-001;Chi nhanh B;CV 1798/TCT
    1,0109998887,Cong ty Ma A,Trung lap
  `;
  const list = parseWatchlistImportText(raw);
  assert.equal(list.length, 2);
  assert.equal(list[0].taxCode, '0109998887');
  assert.equal(list[0].name, 'Cong ty Ma A');
  assert.equal(list[1].taxCode, '0307776665-001');
});

test('flags watchlist partner, post-2025-07-01 cash >= 5M, daily splitting, and K anomaly', () => {
  const invoices: GDTInvoice[] = [
    // Purchase invoice from blacklisted MST paying pure cash >= 5M after July 2025
    makeInvoice({
      id: 'p1',
      loaiHdon: 'purchase',
      nbmst: '0109998887',
      tdlap: '2025-08-10T09:00:00',
      tgtcthue: 5000000,
      tgtthue: 500000,
      tgtttbso: 5500000,
      htttoan: 'TM'
    }),
    // Daily splitting with same seller on same day: two invoices 3M each -> 6M >= 5M
    makeInvoice({
      id: 'p2',
      loaiHdon: 'purchase',
      nbmst: '0105554443',
      tdlap: '2025-08-12T09:15:00',
      tgtcthue: 3000000,
      tgtthue: 0,
      tgtttbso: 3000000,
      htttoan: 'TM'
    }),
    makeInvoice({
      id: 'p3',
      loaiHdon: 'purchase',
      nbmst: '0105554443',
      tdlap: '2025-08-12T14:20:00',
      tgtcthue: 3000000,
      tgtthue: 0,
      tgtttbso: 3000000,
      htttoan: 'TM'
    }),
    // Sold invoice driving K > 1.2 (total sold = 25M vs total purchase = 11M -> K = 2.27)
    makeInvoice({
      id: 's1',
      loaiHdon: 'sold',
      nbmst: '0309876543',
      nmmst: '0301112223',
      tdlap: '2025-08-20T15:00:00',
      tgtcthue: 25000000,
      tgtthue: 2500000,
      tgtttbso: 27500000,
      htttoan: 'CK'
    })
  ];

  const summary = analyzeInvoicesRisk(
    invoices,
    [{ taxCode: '0109998887', name: 'DN Rủi Ro', reason: 'CV 1798/TCT', addedAt: '2025-08-01' }],
    {
      '0105554443': {
        taxCode: '0105554443',
        statusText: 'NNT ngừng hoạt động nhưng chưa hoàn thành thủ tục đóng MST',
        category: 'risky',
        checkedAt: '2025-08-21T00:00:00Z'
      }
    },
    DEFAULT_RISK_CONFIG
  );

  assert.equal(summary.kStatus, 'warning');
  assert.ok(summary.kValue > 2.2 && summary.kValue < 2.3);
  assert.equal(summary.watchlistMatchCount, 1);

  const p1Flags = summary.assessmentsById['p1'].flags.map(f => f.code);
  assert.ok(p1Flags.includes('WATCHLIST_PARTNER'));
  assert.ok(p1Flags.includes('CASH_LIMIT_5M_2025'));

  const p2Flags = summary.assessmentsById['p2'].flags.map(f => f.code);
  assert.ok(p2Flags.includes('MST_RISKY_STATUS'));
  assert.ok(p2Flags.includes('DAILY_SPLITTING'));

  const s1Flags = summary.assessmentsById['s1'].flags.map(f => f.code);
  assert.ok(s1Flags.includes('K_EXCEEDS_THRESHOLD'));
});

test('supports 12-digit CCCD as valid MST per Circular 86/2024/TT-BTC (valid from 01/07/2025)', () => {
  const cccdList = parseWatchlistImportText('034082001234,Hộ KD Nguyễn Văn A,Cảnh báo');
  assert.equal(cccdList.length, 1);
  assert.equal(cccdList[0].taxCode, '034082001234');

  const postJuly = makeInvoice({
    id: 'hkd_post',
    loaiHdon: 'purchase',
    nbmst: '034082005678',
    tdlap: '2025-07-02T10:00:00',
    htttoan: 'CK',
    tgtcthue: 2000000,
    tgtthue: 0,
    tgtttbso: 2000000
  });

  const preJuly = makeInvoice({
    id: 'hkd_pre',
    loaiHdon: 'purchase',
    nbmst: '034082005678',
    tdlap: '2025-06-20T10:00:00',
    htttoan: 'CK',
    tgtcthue: 2000000,
    tgtthue: 0,
    tgtttbso: 2000000
  });

  const summary = analyzeInvoicesRisk([postJuly, preJuly], [], {}, DEFAULT_RISK_CONFIG);
  const postCodes = summary.assessmentsById['hkd_post'].flags.map(f => f.code);
  const preCodes = summary.assessmentsById['hkd_pre'].flags.map(f => f.code);

  assert.ok(!postCodes.includes('INVALID_SELLER_MST'));
  assert.ok(!postCodes.includes('PERSONAL_ID_MST_PRE_2025_07'));
  assert.ok(!preCodes.includes('INVALID_SELLER_MST'));
  assert.ok(preCodes.includes('PERSONAL_ID_MST_PRE_2025_07'));
  assert.ok(summary.allPartnerTaxCodes.includes('034082005678'));
});

test('enforces >= 5M mixed-payment proof and avoids false near-20M warning from 01/07/2025 (GTGT 48/2024 & TNDN 67/2025)', () => {
  const mixed5m = makeInvoice({
    id: 'mix5m',
    loaiHdon: 'purchase',
    tdlap: '2026-03-10T10:00:00',
    htttoan: 'TM/CK',
    tgtcthue: 4629630,
    tgtthue: 370370,
    tgtttbso: 5000000
  });

  const cash19_5m = makeInvoice({
    id: 'cash19_5m',
    loaiHdon: 'purchase',
    tdlap: '2026-03-11T10:00:00',
    htttoan: 'TM',
    tgtcthue: 19500000,
    tgtthue: 0,
    tgtttbso: 19500000
  });

  const summary = analyzeInvoicesRisk([mixed5m, cash19_5m], [], {}, DEFAULT_RISK_CONFIG);
  const mixCodes = summary.assessmentsById['mix5m'].flags.map(f => f.code);
  const cashCodes = summary.assessmentsById['cash19_5m'].flags.map(f => f.code);

  assert.ok(mixCodes.includes('MIXED_PAYMENT_PROOF'));
  assert.ok(cashCodes.includes('CASH_LIMIT_5M_2025'));
  assert.ok(!cashCodes.includes('NEAR_THRESHOLD_AMOUNT'));
});

test('does not flag sold invoices when overall K coefficient is safe (e.g. 1.01 <= 1.2)', () => {
  const purchase1 = makeInvoice({
    id: 'p_nov',
    loaiHdon: 'purchase',
    tdlap: '2026-11-15T10:00:00',
    tgtcthue: 100000000,
    tgtttbso: 110000000,
    htttoan: 'CK'
  });
  const sold1 = makeInvoice({
    id: 's_dec',
    loaiHdon: 'sold',
    tdlap: '2026-12-05T10:00:00',
    tgtcthue: 101000000,
    tgtttbso: 111100000,
    htttoan: 'CK'
  });

  const summary = analyzeInvoicesRisk([purchase1, sold1], [], {}, DEFAULT_RISK_CONFIG);
  assert.equal(summary.kStatus, 'normal');
  assert.ok(Math.abs(summary.kValue - 1.01) < 0.01);

  const soldFlags = summary.assessmentsById['s_dec'].flags.map(f => f.code);
  assert.ok(!soldFlags.includes('K_EXCEEDS_THRESHOLD'), 'Sold invoice must not be flagged when overall K is safe');
});

