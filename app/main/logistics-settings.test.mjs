// 物流设置：默认值、校验、持久化，以及申请运单号前的选择与回读。
// 运行：node --test app/main/logistics-settings.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_LOGISTICS_METHOD,
  LOGISTICS_SETTINGS_FILE,
  applyCountryLogistics,
  describeLogistics,
  getActiveLogisticsSettings,
  matchProvider,
  openLogisticsSettings,
  packageCountry,
  packageKey,
} from './logistics-settings.mjs';

function tempDir(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'logistics-settings-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const base = { defaultMethod: DEFAULT_LOGISTICS_METHOD, defaultAuthId: '', rules: [] };
const savedRules = { ...base, rules: [{ country: 'US', method: '云途全球专线' }] };

test('物流设置默认值、读写与持久化', t => {
  const dir = tempDir(t);
  const settings = openLogisticsSettings(dir);
  assert.equal(settings.file, path.join(dir, LOGISTICS_SETTINGS_FILE));
  assert.deepEqual(settings.get(), base);
  assert.equal(existsSync(settings.file), false);
  assert.deepEqual(getActiveLogisticsSettings(), base);

  const saved = settings.set({ rules: [{ country: 'us', method: '  云途全球专线  ', extra: true }], extra: true });
  assert.deepEqual(saved, savedRules);
  assert.deepEqual(JSON.parse(readFileSync(settings.file, 'utf8')), savedRules);
  assert.deepEqual(getActiveLogisticsSettings(), savedRules);

  const reopened = openLogisticsSettings(dir);
  assert.deepEqual(reopened.get(), savedRules);
  assert.deepEqual(reopened.set({}), savedRules);
  assert.deepEqual(reopened.set({ rules: [
    { country: 'gb', method: '燕文专线' },
    { country: 'US', method: '云途全球专线' },
  ] }), { ...base, rules: [
    { country: 'GB', method: '燕文专线' },
    { country: 'US', method: '云途全球专线' },
  ] });

  const reset = openLogisticsSettings(dir);
  assert.deepEqual(reset.reset(), base);
  assert.equal(existsSync(reset.file), false);
  assert.deepEqual(getActiveLogisticsSettings(), base);
  assert.deepEqual(openLogisticsSettings(dir).get(), base);
});

test('非法物流设置被拒绝且不改变已保存的值', t => {
  const dir = tempDir(t);
  const settings = openLogisticsSettings(dir);
  const saved = settings.set(savedRules);
  assert.throws(() => settings.set(null), /物流设置必须是对象/);
  assert.throws(() => settings.set({ rules: {} }), /物流规则必须是列表/);
  assert.throws(() => settings.set({ rules: ['US'] }), /物流规则必须是对象/);
  assert.throws(() => settings.set({ rules: [{ country: 'USA', method: '云途' }] }), /国家必须是两位代码/);
  assert.throws(() => settings.set({ rules: [{ country: 'US', method: '  ' }] }), /物流方式不能为空/);
  assert.throws(() => settings.set({ rules: [
    { country: 'US', method: '云途' },
    { country: 'us', method: '燕文' },
  ] }), /US 的物流方式重复/);
  assert.throws(() => settings.set({ rules: [{ country: 'US', method: '云'.repeat(201) }] }), /物流方式名称过长/);
  assert.throws(() => settings.set({ defaultMethod: '  ' }), /默认物流方式不能为空/);
  assert.throws(() => settings.set({ defaultAuthId: 'abc' }), /物流方式标识无效/);
  assert.throws(() => settings.set({ rules: [{ country: 'US', method: '云途', authId: '0' }] }), /物流方式标识无效/);
  const tooMany = Array.from({ length: 81 }, (_, i) => ({
    country: String.fromCharCode(65 + Math.floor(i / 26), 65 + (i % 26)),
    method: '云途',
  }));
  assert.throws(() => settings.set({ rules: tooMany }), /物流规则不能超过 80 条/);
  assert.deepEqual(settings.get(), saved);
  assert.deepEqual(JSON.parse(readFileSync(settings.file, 'utf8')), saved);
});

test('物流设置文件损坏时回退空规则', t => {
  const dir = tempDir(t);
  t.mock.method(console, 'warn', () => {});
  writeFileSync(path.join(dir, LOGISTICS_SETTINGS_FILE), '{not json');
  assert.deepEqual(openLogisticsSettings(dir).get(), base);

  writeFileSync(path.join(dir, LOGISTICS_SETTINGS_FILE), JSON.stringify({ rules: [{ country: '美国', method: '云途' }] }));
  assert.deepEqual(openLogisticsSettings(dir).get(), base);

  writeFileSync(path.join(dir, LOGISTICS_SETTINGS_FILE), JSON.stringify({
    rules: [{ country: 'us', method: ' 云途全球专线 ', note: 'drop' }],
    extra: 1,
  }));
  assert.deepEqual(openLogisticsSettings(dir).get(), savedRules);
});

test('包裹标识、国家和物流方式名称', () => {
  assert.equal(packageKey({ idStr: '88', id: 99 }), '88');
  assert.equal(packageKey({ id: 88 }), '88');
  assert.throws(() => packageKey({ id: Number.MAX_SAFE_INTEGER + 2 }), /包裹标识缺失或失去精度/);
  assert.throws(() => packageKey({ id: '0' }), /包裹标识缺失或失去精度/);
  assert.equal(packageCountry({ dxmPackageAddr: { country: 'us' } }), 'US');
  assert.equal(packageCountry({ addr: { countryCode: 'gb' } }), 'GB');
  assert.throws(() => packageCountry({ buyerCountry: '美国' }), /无法识别收件国家/);

  const providers = [
    { idStr: '501', providerName: '云途全球专线', displayName: '云途全球专线' },
    { id: 502, providerName: '燕文专线', displayName: '燕文专线追踪' },
  ];
  assert.deepEqual(matchProvider(providers, '云途全球专线'), { authId: '501', providerName: '云途全球专线', displayName: '云途全球专线', agentName: '' });
  assert.equal(matchProvider({ apAuthList: providers }, '燕文专线追踪').authId, '502');
  assert.equal(matchProvider({ list: providers }, '燕文专线').authId, '502');
  assert.equal(matchProvider(providers, '别的名字', '501').authId, '501');
  assert.equal(describeLogistics([pkg()], base), `US ${DEFAULT_LOGISTICS_METHOD}`);
  assert.equal(describeLogistics([pkg()], savedRules), 'US 云途全球专线');
  assert.throws(() => matchProvider(providers, '不存在'), /不存在/);
  assert.throws(() => matchProvider([
    { idStr: '1', providerName: '同名', displayName: '甲' },
    { idStr: '2', providerName: '乙', displayName: '同名' },
  ], '同名'), /匹配到多个/);
  assert.throws(() => matchProvider([{ providerName: '云途', id: Number.MAX_SAFE_INTEGER + 2 }], '云途'), /物流方式标识缺失或失去精度/);
  assert.throws(() => matchProvider(null, '云途'), /没有返回物流方式列表/);
});

function pkg(country = 'US') {
  return { idStr: '88', id: 8800000000000001, orderId: '99', platform: 'etsy', dxmPackageAddr: { country } };
}

function providerList(name = '云途全球专线', id = '501') {
  return [{ idStr: id, providerName: name, displayName: name }];
}

function logisticsDetail(authId = '9', agentProviderName = '旧物流') {
  return { parentOrder: { ...pkg(), orderState: 'approved', authId, agentProviderName } };
}

test('dryRun 只读物流方式，不调用写入', async () => {
  const calls = [];
  const result = await applyCountryLogistics({
    packages: [pkg()],
    settings: savedRules,
    dryRun: true,
    request(operation, fields) {
      calls.push({ operation, fields });
      if (operation === 'set') throw Error('演练不应写入');
      if (operation === 'providers') return providerList();
      if (operation === 'read') return logisticsDetail();
      throw Error(operation);
    },
  });
  assert.deepEqual(calls.map(call => call.operation), ['providers', 'read']);
  assert.equal(result.dryRun, true);
  assert.equal(result.planned, true);
  assert.deepEqual(result.writes, []);
  assert.equal(result.packages[0].authId, '501');
  assert.equal(result.packages[0].planned, true);
  assert.equal(result.packages[0].readback, '旧物流');
  assert.equal(result.packages[0].changed, false);
  assert.deepEqual(calls[0].fields, { packageId: '88', orderState: 'approved', platform: 'etsy', isSort: '0' });
});

test('已是目标物流时不写入，回读一致', async () => {
  const calls = [];
  const result = await applyCountryLogistics({
    packages: [pkg()],
    settings: savedRules,
    dryRun: false,
    request(operation, fields) {
      calls.push(operation);
      if (operation === 'set') throw Error('不应写入');
      if (operation === 'providers') return { list: providerList() };
      return logisticsDetail('501', '云途全球专线');
    },
  });
  assert.deepEqual(calls, ['providers', 'read']);
  assert.equal(result.packages[0].changed, false);
  assert.equal(result.packages[0].planned, false);
  assert.deepEqual(result.writes, []);
});

test('需要变更时写入 saveType 0 并回读', async () => {
  const calls = [];
  let wrote = false;
  const result = await applyCountryLogistics({
    packages: [pkg()],
    settings: savedRules,
    request(operation, fields) {
      calls.push({ operation, fields });
      if (operation === 'providers') return providerList();
      if (operation === 'read') {
        return wrote ? logisticsDetail('501', '云途全球专线') : logisticsDetail();
      }
      wrote = true;
      return {};
    },
  });
  assert.deepEqual(calls.map(call => call.operation), ['providers', 'read', 'set', 'read']);
  assert.deepEqual(calls[2].fields, {
    packageIds: '88', authId: '501', orderState: 'approved', saveType: '0', isAll: '0',
  });
  assert.deepEqual(result.writes, [calls[2].fields]);
  assert.equal(result.packages[0].changed, true);
  assert.equal(result.packages[0].readback, '云途全球专线');
  assert.equal(result.planned, false);
});

test('回读不一致或未配置国家时失败，且不再继续', async () => {
  await assert.rejects(() => applyCountryLogistics({
    packages: [pkg(), pkg('GB')],
    settings: savedRules,
    dryRun: true,
    request(operation) {
      if (operation === 'set') throw Error('演练不应写入');
      if (operation === 'providers') return providerList();
      return logisticsDetail();
    },
  }), /未继续|不存在/);

  const calls = [];
  await assert.rejects(() => applyCountryLogistics({
    packages: [pkg()],
    settings: savedRules,
    request(operation, fields) {
      calls.push(operation);
      if (operation === 'providers') return providerList();
      if (operation === 'read') return logisticsDetail();
      assert.equal(fields.saveType, '0');
      return {};
    },
  }), /物流方式回读不一致：期望「云途全球专线」，店小秘为「旧物流」/);
  assert.deepEqual(calls, ['providers', 'read', 'set', 'read']);
});

test('渠道标识与回读名称必须同时匹配，详情可带店小秘承运商前缀', async () => {
  const name = DEFAULT_LOGISTICS_METHOD;
  const providers = [{ idStr: '501', providerName: name, agentName: '燕文（新系统）' }];
  const readback = '燕文(新系统)-' + name;
  const result = await applyCountryLogistics({
    packages: [pkg()],
    request(operation) {
      if (operation === 'set') throw Error('已是燕文，不应写入');
      return operation === 'providers' ? providers : logisticsDetail('501', readback);
    },
  });
  assert.equal(result.packages[0].readback, readback);
  assert.equal(result.packages[0].changed, false);

  for (const detail of [logisticsDetail('501', '自定义-USPS'), logisticsDetail('9', name)]) {
    await assert.rejects(() => applyCountryLogistics({
      packages: [pkg()],
      request(operation) {
        if (operation === 'providers') return providers;
        if (operation === 'read') return detail;
      },
    }), /物流方式回读不一致/);
  }
});

test('物流详情回读成其他包裹时拒绝写入', async () => {
  await assert.rejects(() => applyCountryLogistics({
    packages: [pkg()],
    request(operation) {
      if (operation === 'providers') return providerList();
      if (operation === 'set') assert.fail('不能写入身份未经核实的包裹');
      return { parentOrder: { ...logisticsDetail().parentOrder, idStr: '89' } };
    },
    settings: savedRules,
  }), /物流详情与当前包裹不一致/);
});
