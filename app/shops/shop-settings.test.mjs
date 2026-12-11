import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { numberedEngravingRule, readShopSettings, rememberEngravingRule, writeShopSettings } from './shop-settings.mjs';

function isolate(t) {
  const previous = process.env.ORDER_ASSISTANT_SHOPS_DIR;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shop-settings-'));
  process.env.ORDER_ASSISTANT_SHOPS_DIR = dir;
  t.after(() => {
    if (previous === undefined) delete process.env.ORDER_ASSISTANT_SHOPS_DIR;
    else process.env.ORDER_ASSISTANT_SHOPS_DIR = previous;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

test('店铺首次读取各自的空默认值，保存与明确清空后按实际值持久化', t => {
  isolate(t);
  const engravingSemantics = `${numberedEngravingRule}\nF数字=字体，D数字=图案`;
  assert.deepEqual(readShopSettings('env_demo_01'), { canvaProject: null, engravingSemantics: '' });
  assert.deepEqual(readShopSettings('other'), { canvaProject: null, engravingSemantics: '' });
  writeShopSettings('env_demo_01', { canvaProject: 'DemoTemplate', engravingSemantics });
  assert.deepEqual(readShopSettings('env_demo_01'), { canvaProject: 'DemoTemplate', engravingSemantics });
  writeShopSettings('env_demo_01', { canvaProject: '  ' });
  assert.deepEqual(readShopSettings('env_demo_01'), { canvaProject: null, engravingSemantics });
  writeShopSettings('env_demo_01', { engravingSemantics: ' ' });
  assert.deepEqual(readShopSettings('env_demo_01'), { canvaProject: null, engravingSemantics: '' });
});

test('只有 Canva 项目的旧设置保留空刻字规则', t => {
  const dir = isolate(t);
  writeShopSettings('env_demo_01', { canvaProject: '旧项目' });
  const folder = path.join(dir, 'settings');
  const [file] = fs.readdirSync(folder);
  fs.writeFileSync(path.join(folder, file), JSON.stringify({ canvaProject: '旧项目' }));
  const settings = readShopSettings('env_demo_01');
  assert.equal(settings.canvaProject, '旧项目');
  assert.equal(settings.engravingSemantics, '');
});

test('新进程能读回本店名称，不同 envId 的设置相互独立', t => {
  isolate(t);
  const expected = { canvaProject: '本店图册 2.0', engravingSemantics: '第一个数字是字体\n第二行刻在商品上' };
  writeShopSettings('shopA', { canvaProject: ' 本店图册 2.0 ' });
  assert.deepEqual(writeShopSettings('shopA', { engravingSemantics: ' 第一个数字是字体\r\n第二行刻在商品上 ' }), expected);
  writeShopSettings('shopa', { canvaProject: '另一本图册' });
  const module = new URL('./shop-settings.mjs', import.meta.url);
  const output = execFileSync(process.execPath, ['--input-type=module', '-e',
    `import { readShopSettings } from ${JSON.stringify(module.href)}; console.log(JSON.stringify(readShopSettings('shopA')));`], { encoding: 'utf8' });
  assert.deepEqual(JSON.parse(output), expected);
  assert.equal(readShopSettings('shopa').canvaProject, '另一本图册');
});

test('自动记住新规则，去重或替换同格式规则，保护其他设置和并发编辑', t => {
  isolate(t);
  const base = 'F数字=字体，D数字=图案';
  const first = '斜线三段依次是 Font、Design、刻字';
  const corrected = '斜线三段依次是 Design、Font、刻字';
  writeShopSettings('shop', { canvaProject: '素材', engravingSemantics: base });
  assert.equal(rememberEngravingRule('shop', base, {rule:first}), first);
  const learned = `${base}\n${first}`;
  assert.equal(rememberEngravingRule('shop', learned, {rule:'斜线三段依次是 font、Ｄｅｓｉｇｎ、刻字。'}), undefined);
  assert.equal(rememberEngravingRule('shop', learned, {rule:corrected,replace:['不存在的规则']}), undefined);
  assert.equal(rememberEngravingRule('shop', learned, {rule:corrected,replace:[first]}), corrected);
  assert.throws(() => rememberEngravingRule('shop', learned, {rule:'首行是图案编号'}), /核对期间已更新/);
  const current = `${base}\n${corrected}`;
  assert.deepEqual(readShopSettings('shop'), { canvaProject:'素材', engravingSemantics:current });
  assert.equal(rememberEngravingRule('shop', current, {rule:'新增内容\n另一规则'}), undefined);
  assert.equal(readShopSettings('other').engravingSemantics, '');
});

test('无效输入不会更改已保存的名称，读取损坏的设置会报错', t => {
  const dir = isolate(t);
  writeShopSettings('shop', { canvaProject: '素材' });
  assert.throws(() => writeShopSettings('shop', { canvaProject: 1 }), /项目名称/);
  assert.throws(() => readShopSettings(' '), /envId/);
  assert.throws(() => writeShopSettings('shop', { canvaProject: '被拒绝', engravingSemantics: null }), /刻字语义配置/);
  assert.deepEqual(writeShopSettings('shop', {}), { canvaProject: '素材', engravingSemantics: '' });
  const folder = path.join(dir, 'settings');
  const [file] = fs.readdirSync(folder);
  fs.writeFileSync(path.join(folder, file), '{');
  assert.throws(() => readShopSettings('shop'), /读取店铺设置失败/);
});
