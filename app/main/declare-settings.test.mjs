// 报关设置：默认值、校验、持久化，以及审核流程使用当前配置。
// 运行：node --test app/main
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setDeclareSettings } from '../sku/declare.mjs';
import { DECLARE_SETTINGS_FILE, openDeclareSettings } from './declare-settings.mjs';
import { createReviewWorkflow } from '../tools/review-tools.mjs';

const DEFAULTS = {
  us: { valueUsd: 1, weightG: 20 },
  eu: { valueUsd: 1.5, weightG: 20 },
  other: { valueUsd: 1.5, weightG: 20 },
  valueStepUsd: 0.1,
  weightStepG: 1,
};

function tempDir(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'declare-settings-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('报关设置默认值、读写与持久化', t => {
  const dir = tempDir(t);
  const settings = openDeclareSettings(dir);
  assert.equal(settings.file, path.join(dir, DECLARE_SETTINGS_FILE));
  assert.deepEqual(settings.get(), DEFAULTS);
  assert.equal(existsSync(settings.file), false); // 没保存过不创建文件

  const saved = settings.set({ us: { valueUsd: 2 } });
  assert.deepEqual(saved, { ...DEFAULTS, us: { valueUsd: 2, weightG: 20 } });
  assert.deepEqual(JSON.parse(readFileSync(settings.file, 'utf8')), saved);

  // 重新打开（模拟重启）仍读到保存值；部分更新与当前值合并。
  const reopened = openDeclareSettings(dir);
  assert.deepEqual(reopened.get(), saved);
  assert.deepEqual(reopened.set({ us: { weightG: 30 }, valueStepUsd: 0.5 }), {
    us: { valueUsd: 2, weightG: 30 },
    eu: { valueUsd: 1.5, weightG: 20 },
    other: { valueUsd: 1.5, weightG: 20 },
    valueStepUsd: 0.5,
    weightStepG: 1,
  });
  assert.deepEqual(openDeclareSettings(dir).get(), {
    us: { valueUsd: 2, weightG: 30 },
    eu: { valueUsd: 1.5, weightG: 20 },
    other: { valueUsd: 1.5, weightG: 20 },
    valueStepUsd: 0.5,
    weightStepG: 1,
  });

  // reset 恢复默认值并删除文件。
  const reset = openDeclareSettings(dir);
  assert.deepEqual(reset.reset(), DEFAULTS);
  assert.equal(existsSync(reset.file), false);
  assert.deepEqual(openDeclareSettings(dir).get(), DEFAULTS);
});

test('旧文件的非美国参数迁移到欧盟，可独立保存两个组', t => {
  const dir = tempDir(t);
  const old = { us: { valueUsd: 2, weightG: 25 }, other: { valueUsd: 4.5, weightG: 63 }, valueStepUsd: 0.5, weightStepG: 2 };
  const file = path.join(dir, DECLARE_SETTINGS_FILE);
  writeFileSync(file, JSON.stringify(old));
  const settings = openDeclareSettings(dir);
  assert.deepEqual(settings.get(), { ...old, eu: old.other });
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), old);

  const saved = settings.set({ other: { weightG: 70 }, eu: { valueUsd: 6 } });
  assert.deepEqual(saved, { ...old, eu: { valueUsd: 6, weightG: 63 }, other: { valueUsd: 4.5, weightG: 70 } });
  assert.deepEqual(settings.set({ other: { valueUsd: 8 } }).eu, saved.eu);
  assert.deepEqual(openDeclareSettings(dir).get().eu, saved.eu);
  assert.deepEqual(settings.reset(), DEFAULTS);
});

test('非法设置被拒绝且不改变已保存的值', t => {
  const dir = tempDir(t);
  const settings = openDeclareSettings(dir);
  const saved = settings.set({ us: { valueUsd: 2, weightG: 30 } });
  assert.throws(() => settings.set({ us: { valueUsd: 0 } }), /美国金额必须是正数/);
  assert.throws(() => settings.set({ other: { weightG: -1 } }), /其他国家重量必须是正数/);
  assert.throws(() => settings.set({ eu: { weightG: -1 } }), /欧盟重量必须是正数/);
  assert.throws(() => settings.set({ valueStepUsd: 0 }), /金额步长必须是正数/);
  assert.throws(() => settings.set({ weightStepG: '1' }), /重量步长必须是正数/);
  assert.throws(() => settings.set(null), /报关设置必须是对象/);
  assert.deepEqual(settings.get(), saved);
  assert.deepEqual(JSON.parse(readFileSync(settings.file, 'utf8')), saved);
});

test('设置文件损坏时回退默认值', t => {
  const dir = tempDir(t);
  t.mock.method(console, 'warn', () => {});
  writeFileSync(path.join(dir, DECLARE_SETTINGS_FILE), '{not json');
  assert.deepEqual(openDeclareSettings(dir).get(), DEFAULTS);

  writeFileSync(path.join(dir, DECLARE_SETTINGS_FILE), JSON.stringify({ us: { valueUsd: -5 }, weightStepG: '1' }));
  assert.deepEqual(openDeclareSettings(dir).get(), DEFAULTS);

  // 文件里缺字段时逐项补默认值。
  writeFileSync(path.join(dir, DECLARE_SETTINGS_FILE), JSON.stringify({ us: { valueUsd: 2 } }));
  assert.deepEqual(openDeclareSettings(dir).get(), { ...DEFAULTS, us: { valueUsd: 2, weightG: 20 } });
});

// 审核流程 review-tools 调用 declareFor 时不传 settings，因此使用 setDeclareSettings 设置的当前配置。
test('审核流程使用设置中的报关参数', async t => {
  const dir = tempDir(t);
  const saved = openDeclareSettings(dir).set({ us: { valueUsd: 2, weightG: 40 }, eu: { valueUsd: 5, weightG: 60 } });
  setDeclareSettings(saved);
  t.after(() => setDeclareSettings(null));
  try {
    const row = {
      rowId: '5', platformSku: 'SPOON', title: 'Spoon', attributes: [], quantity: 1,
      currentSku: 'SPOON', currentQuantity: 1, unitPrice: 3, unitWeight: 5,
      declFields: { nameEn: 'Spoon', nameCh: '勺' },
    };
    const pkg = { packageId: '2', packageNumber: 'P', orderId: 'O' };
    const detail = { ...pkg, shopId: '3', country: 'US', rows: [row] };
    const items = [{ sku: 'SPOON', name: 'Spoon White', id: '11' }];
    const api = {
      listPendingReview: async () => ({ shop: 'unit-store', shopId: '3', packages: [pkg] }),
      getReviewDetail: async () => structuredClone(detail),
      searchInventory: async (keyword, _type, { exact }) => items.filter(item => exact ? item.sku === keyword : item.sku.toLowerCase().includes(keyword.toLowerCase())),
      pairSku: async () => [],
      repairSku: async () => [],
      saveDeclaration: async () => [],
      audit: async () => {},
    };
    const flow = createReviewWorkflow({ makeApi: () => api, loadSheet: async () => ({ rows: [] }) });
    const card = await flow.reviewShop({ shop: 'unit-store', dryRun: true });
    const [pkgCard] = card.packages;
    assert.equal(pkgCard.status, 'planned', JSON.stringify(pkgCard));
    assert.equal(pkgCard.unitValueUsd, 2);
    assert.equal(pkgCard.unitWeightG, 40);

    detail.country = 'FR';
    const frenchCard = await flow.reviewShop({ shop: 'unit-store', dryRun: true });
    const [frenchPackage] = frenchCard.packages;
    assert.equal(frenchPackage.status, 'planned', JSON.stringify(frenchPackage));
    assert.equal(frenchPackage.unitValueUsd, 5);
    assert.equal(frenchPackage.unitWeightG, 60);
  } finally {
    setDeclareSettings(null);
  }
});
