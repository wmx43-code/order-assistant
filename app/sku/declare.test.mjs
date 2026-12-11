// 报关计算测试：默认美国 1 USD，欧盟与其他国家各 1.5 USD，整单重量均为 20g。
// 运行：node --test app/sku
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_DECLARE_SETTINGS,
  allocateQuantities,
  countryRegion,
  declareFor,
  getDeclareSettings,
  normalizeDeclareSettings,
  setDeclareSettings,
} from './declare.mjs';

function line(quantity, picks, lineId = null) {
  return { lineId, quantity, picks };
}

test('国家判断：美国、欧盟 27 国和其他国家', () => {
  for (const country of ['US', 'us', 'USA', 'U.S.A.', 'United States', '美国']) {
    assert.equal(countryRegion(country), 'us', country);
  }
  for (const country of 'AT BE BG HR CY CZ DK EE FI FR DE GR HU IE IT LV LT LU MT NL PL PT RO SK SI ES SE'.split(' ')) {
    assert.equal(countryRegion(country), 'eu', country);
  }
  for (const country of [' fr ', 'ＦＲ', 'FRA', 'France', '法国', '法國', '法国（FR）', 'FR - France', 'Germany', '荷蘭', 'Czech Republic', 'EL']) {
    assert.equal(countryRegion(country), 'eu', country);
  }
  assert.equal(countryRegion({ countryCode: 'FR' }), 'eu');
  assert.equal(countryRegion({ code: '', name: 'France' }), 'eu');
  assert.equal(declareFor({ country: { iso2: 'FR' }, lines: [line(1)] }).country, 'FR');
  for (const country of ['英国', 'UK', 'GB', 'CH', 'Switzerland', 'NO', 'Norway', 'CA', 'Canada', 'AU', 'GF', '欧盟']) {
    assert.equal(countryRegion(country), 'international', country);
  }
  assert.throws(() => countryRegion(''), /缺少收件国家/);
});

test('美国 6 件：0.2 USD / 4g', () => {
  const result = declareFor({
    country: 'US',
    lines: [1, 1, 1, 1, 1, 1].map((quantity, index) => line(quantity, [{ sku: `SKU-${index}`, quantity: 1 }], `L${index}`)),
  });
  assert.equal(result.region, 'us');
  assert.equal(result.totalQuantity, 6);
  assert.equal(result.unitValueUsd, 0.2);
  assert.equal(result.unitWeightG, 4);
  assert.equal(result.rows.length, 6);
  for (const row of result.rows) {
    assert.equal(row.unitValueUsd, 0.2);
    assert.equal(row.unitWeightG, 4);
    assert.equal(row.valueUsd, 0.2);
    assert.equal(row.weightG, 4);
  }
});

test('法国和英国各 6 件：默认都是 0.3 USD / 4g', () => {
  for (const [country, region] of [['FR', 'eu'], ['英国', 'international']]) {
    const result = declareFor({ country, lines: [line(6, [{ sku: 'SKU-A', quantity: 6 }])] });
    assert.equal(result.region, region);
    assert.equal(result.unitValueUsd, 0.3);
    assert.equal(result.unitWeightG, 4);
    assert.equal(result.rows[0].quantity, 6);
    assert.equal(result.rows[0].valueUsd, 1.8);
  }
});

test('英国 1 件：1.5 USD / 20g；美国 1 件：1 USD / 20g', () => {
  const uk = declareFor({ country: 'GB', lines: [line(1, [{ sku: 'SKU-A', quantity: 1 }])] });
  assert.equal(uk.unitValueUsd, 1.5);
  assert.equal(uk.unitWeightG, 20);

  const us = declareFor({ country: 'US', lines: [line(1, [{ sku: 'SKU-A', quantity: 1 }])] });
  assert.equal(us.unitValueUsd, 1);
  assert.equal(us.unitWeightG, 20);
});

test('12pcs×1 算 1 件，不按实物 12 件', () => {
  const result = declareFor({
    country: '英国',
    lines: [line(1, [{ sku: 'TKX-12pcs', quantity: 1 }])],
  });
  assert.equal(result.totalQuantity, 1);
  assert.equal(result.unitValueUsd, 1.5);
  assert.equal(result.unitWeightG, 20);
  assert.equal(result.rows[0].quantity, 1);
  assert.equal(result.rows[0].piecesPerPack, 12);
});

test('多行按订单行数量累加', () => {
  const result = declareFor({
    country: 'CA',
    lines: [line(1, [{ sku: 'A', quantity: 1 }]), line(5, [{ sku: 'B', quantity: 5 }])],
  });
  assert.equal(result.totalQuantity, 6);
  assert.equal(result.unitValueUsd, 0.3);
  assert.equal(result.unitWeightG, 4);
});

test('一行多个 SKU 凑数：按实物件数分摊申报件数', () => {
  const result = declareFor({
    country: 'US',
    lines: [line(12, [{ sku: 'TKX-10pcs', quantity: 1 }, { sku: 'TKX-1pcs', quantity: 2 }])],
  });
  assert.equal(result.totalQuantity, 12);
  assert.equal(result.unitValueUsd, 0.1);
  assert.equal(result.unitWeightG, 2);
  const rows = Object.fromEntries(result.rows.map(row => [row.sku, row]));
  assert.equal(rows['TKX-10pcs'].quantity, 10);
  assert.equal(rows['TKX-1pcs'].quantity, 2);
  assert.equal(result.unallocated.length, 0);
});

test('1 件但用了两个 SKU 时，分到 0 件的放进 unallocated', () => {
  const result = declareFor({
    country: 'US',
    lines: [line(1, [{ sku: 'TKX-10pcs', quantity: 1 }, { sku: 'TKX-1pcs', quantity: 2 }])],
  });
  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0].sku, 'TKX-10pcs');
  assert.equal(result.rows[0].quantity, 1);
  assert.equal(result.unallocated.length, 1);
  assert.equal(result.unallocated[0].sku, 'TKX-1pcs');
});

test('picks 可以带 pieces 覆盖 SKU 文本里解析不到的分组件数', () => {
  const result = declareFor({
    country: 'US',
    lines: [line(12, [
      { sku: 'TKX-A', quantity: 1, pieces: 10 },
      { sku: 'TKX-B', quantity: 2, pieces: 1 },
    ])],
  });
  const rows = Object.fromEntries(result.rows.map(row => [row.sku, row]));
  assert.equal(rows['TKX-A'].quantity, 10);
  assert.equal(rows['TKX-B'].quantity, 2);
});

test('没配对 SKU 时按订单行数量直接申报并给 warning', () => {
  const result = declareFor({ country: 'US', lines: [{ quantity: 2 }] });
  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0].sku, null);
  assert.equal(result.rows[0].quantity, 2);
  assert.equal(result.warnings.length, 1);
});

test('最大余数法：和等于总件数，且优先给贡献大的 SKU', () => {
  assert.deepEqual(allocateQuantities(1, [10, 2]), [1, 0]);
  assert.deepEqual(allocateQuantities(2, [10, 2]), [2, 0]);
  assert.deepEqual(allocateQuantities(12, [10, 2]), [10, 2]);
  assert.deepEqual(allocateQuantities(6, [1, 1, 1]), [2, 2, 2]);
  assert.deepEqual(allocateQuantities(7, [1, 1, 1]), [3, 2, 2]);
});

test('向上取整边界', () => {
  const seven = declareFor({
    country: 'US',
    lines: [line(7, [{ sku: 'A', quantity: 7 }])],
  });
  // 1 / 7 = 0.142... -> 0.2；20 / 7 = 2.857... -> 3g
  assert.equal(seven.unitValueUsd, 0.2);
  assert.equal(seven.unitWeightG, 3);

  const twenty = declareFor({
    country: 'UK',
    lines: [line(20, [{ sku: 'A', quantity: 20 }])],
  });
  assert.equal(twenty.unitValueUsd, 0.1); // 1.5 / 20 = 0.075 -> 0.1
  assert.equal(twenty.unitWeightG, 1); // 20 / 20 = 1
});

test('参数不合法时给出明确错误', () => {
  assert.throws(() => declareFor({ country: 'US', lines: [] }), /至少一个订单行/);
  assert.throws(() => declareFor({ country: 'US', lines: [{ quantity: 0 }] }), /正整数/);
  assert.throws(
    () => declareFor({ country: 'US', lines: [{ quantity: 1, picks: [{ sku: 'A', quantity: 0 }] }] }),
    /正整数/,
  );
});

test('默认报关设置不变', () => {
  const expected = {
    us: { valueUsd: 1, weightG: 20 },
    eu: { valueUsd: 1.5, weightG: 20 },
    other: { valueUsd: 1.5, weightG: 20 },
    valueStepUsd: 0.1,
    weightStepG: 1,
  };
  assert.deepEqual(DEFAULT_DECLARE_SETTINGS, expected);
  assert.deepEqual(getDeclareSettings(), expected);
  const result = declareFor({ country: 'GB', lines: [line(2, [{ sku: 'A', quantity: 2 }])] });
  assert.deepEqual(result.settings, expected);
  assert.equal(result.totalValueUsd, 1.5);
  assert.equal(result.totalWeightG, 20);
  assert.equal(result.unitValueUsd, 0.8); // 1.5 / 2 = 0.75 -> 向上取到 0.8
  assert.equal(result.unitWeightG, 10);
});

test('自定义报关设置按国家区域计算', () => {
  const settings = {
    us: { valueUsd: 2, weightG: 50 },
    eu: { valueUsd: 5.5, weightG: 71 },
    other: { valueUsd: 3.5, weightG: 40 },
    valueStepUsd: 0.1,
    weightStepG: 1,
  };
  const lines = [line(2, [{ sku: 'A', quantity: 2 }])];
  const cases = [
    ['US', 'us', settings.us, 1, 25],
    ['FR', 'eu', settings.eu, 2.8, 36],
    ['GB', 'international', settings.other, 1.8, 20],
    ['CA', 'international', settings.other, 1.8, 20],
  ];
  for (const [country, region, totals, unitValueUsd, unitWeightG] of cases) {
    const result = declareFor({ country, lines, settings });
    assert.equal(result.region, region);
    assert.equal(result.totalValueUsd, totals.valueUsd);
    assert.equal(result.totalWeightG, totals.weightG);
    assert.equal(result.unitValueUsd, unitValueUsd);
    assert.equal(result.unitWeightG, unitWeightG);
    assert.deepEqual(result.settings, settings);
  }
});

test('旧设置缺少欧盟组时继承其他国家的值，缺字段按各自的默认值补足', () => {
  const other = { valueUsd: 4.5 };
  const migrated = normalizeDeclareSettings({ other });
  assert.deepEqual(migrated.eu, { valueUsd: 4.5, weightG: 20 });
  assert.deepEqual(migrated.other, migrated.eu);
  assert.notEqual(migrated.other, migrated.eu);
  const separate = normalizeDeclareSettings({ other, eu: { weightG: 31 } });
  assert.deepEqual(separate.eu, { valueUsd: 1.5, weightG: 31 });
});

test('只改部分设置时其余沿用默认值', () => {
  const result = declareFor({ country: 'US', lines: [line(1, [{ sku: 'A', quantity: 1 }])], settings: { us: { weightG: 40 } } });
  assert.equal(result.unitValueUsd, 1); // 默认美国 1 USD
  assert.equal(result.unitWeightG, 40);
  assert.equal(result.settings.other.valueUsd, 1.5);
  assert.equal(result.settings.valueStepUsd, 0.1);
});

test('可配置取整步长', () => {
  const settings = { us: { valueUsd: 1, weightG: 20 }, valueStepUsd: 0.25, weightStepG: 5 };
  const result = declareFor({ country: 'US', lines: [line(3, [{ sku: 'A', quantity: 3 }])], settings });
  assert.equal(result.unitValueUsd, 0.5); // 1 / 3 = 0.333 -> 步长 0.25 向上取到 0.5
  assert.equal(result.unitWeightG, 10); // 20 / 3 = 6.67 -> 步长 5 向上取到 10
  assert.equal(result.rows[0].valueUsd, 1.5);
  assert.equal(result.rows[0].weightG, 30);
});

test('报关设置校验', () => {
  assert.deepEqual(normalizeDeclareSettings({ us: { valueUsd: 1.25, weightG: 30 } }), {
    us: { valueUsd: 1.25, weightG: 30 },
    eu: { valueUsd: 1.5, weightG: 20 },
    other: { valueUsd: 1.5, weightG: 20 },
    valueStepUsd: 0.1,
    weightStepG: 1,
  });
  assert.throws(() => normalizeDeclareSettings(null), /报关设置必须是对象/);
  assert.throws(() => normalizeDeclareSettings([]), /报关设置必须是对象/);
  for (const input of [{ us: 1 }, { other: [] }]) {
    assert.throws(() => normalizeDeclareSettings(input), /必须是对象/);
  }
  for (const us of [{ valueUsd: 0 }, { valueUsd: '1' }, { valueUsd: -1 }, { weightG: 0 }, { weightG: Infinity }]) {
    assert.throws(() => normalizeDeclareSettings({ us }), /美国(?:金额|重量)必须是正数/);
  }
  for (const group of [{ valueUsd: 0 }, { weightG: '20' }]) {
    assert.throws(() => normalizeDeclareSettings({ other: group }), /其他国家(?:金额|重量)必须是正数/);
    assert.throws(() => normalizeDeclareSettings({ eu: group }), /欧盟(?:金额|重量)必须是正数/);
  }
  assert.throws(() => normalizeDeclareSettings({ valueStepUsd: 0 }), /金额步长必须是正数/);
  assert.throws(() => normalizeDeclareSettings({ weightStepG: -1 }), /重量步长必须是正数/);
  assert.throws(
    () => declareFor({ country: 'US', lines: [line(1, [{ sku: 'A', quantity: 1 }])], settings: { us: { valueUsd: 0 } } }),
    /美国金额必须是正数/,
  );
});

test('当前生效设置可设置，审核流程不带 settings 时使用它', () => {
  try {
    assert.deepEqual(setDeclareSettings({ us: { valueUsd: 2, weightG: 10 } }), {
      us: { valueUsd: 2, weightG: 10 },
      eu: { valueUsd: 1.5, weightG: 20 },
      other: { valueUsd: 1.5, weightG: 20 },
      valueStepUsd: 0.1,
      weightStepG: 1,
    });
    // review-tools 调用 declareFor 时不传 settings，走的正是这条路径。
    const result = declareFor({ country: 'US', lines: [line(2, [{ sku: 'A', quantity: 2 }])] });
    assert.equal(result.unitValueUsd, 1);
    assert.equal(result.unitWeightG, 5);
    assert.equal(result.totalWeightG, 10);

    // 显式传入 settings 时优先于当前生效设置。
    const explicit = declareFor({ country: 'US', lines: [line(1, [{ sku: 'A', quantity: 1 }])], settings: { us: { valueUsd: 3, weightG: 20 } } });
    assert.equal(explicit.unitValueUsd, 3);
    assert.equal(explicit.unitWeightG, 20);
  } finally {
    setDeclareSettings(null);
  }
  assert.deepEqual(getDeclareSettings(), {
    us: { valueUsd: 1, weightG: 20 },
    eu: { valueUsd: 1.5, weightG: 20 },
    other: { valueUsd: 1.5, weightG: 20 },
    valueStepUsd: 0.1,
    weightStepG: 1,
  });
  const back = declareFor({ country: 'US', lines: [line(1, [{ sku: 'A', quantity: 1 }])] });
  assert.equal(back.unitValueUsd, 1);
  assert.equal(back.unitWeightG, 20);
});
