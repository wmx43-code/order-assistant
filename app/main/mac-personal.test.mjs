import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { macPersonalBuilder } from './mac-personal.mjs';

const source = path.resolve('Test App.app');
const signature = 'Identifier=com.wmx43code.orderworkbench\nSignature=adhoc\n';
async function setup(t, overrides = {}) {
  const applications = await mkdtemp(path.join(tmpdir(), 'Test Applications '));
  t.after(() => rm(applications, { recursive:true, force:true }));
  const calls = [], shown = [];
  const opts = {
    platform:'darwin', packaged:true, resourcesPath:path.join(source, 'Contents', 'Resources'),
    applications, confirm:async () => true, reveal: file => shown.push(file),
    run:async (file, args, opts) => {
      assert.deepEqual(Object.keys(opts.env).sort(), ['LC_ALL','PATH']);
      calls.push([file, ...args]);
      if (calls.length === overrides.fail) throw Error('private-path');
      return { stderr:overrides.signature ?? signature };
    },
    ...overrides,
  };
  return { sign:macPersonalBuilder(opts), calls, shown, applications };
}

test('安装版只运行系统 ditto 和 codesign，对独立副本离线签名，重复点击共享一次授权', async t => {
  let approvals = 0;
  const { sign, calls, shown, applications } = await setup(t, { confirm:async () => (++approvals,true) });
  const first = sign('someother.app',{approved:true});
  assert.equal(sign(),first);
  assert.deepEqual(await first,{cancelled:false});
  assert.equal(approvals,1);
  assert.equal(shown.length,1);
  const [copy] = shown;
  assert.equal(path.dirname(path.dirname(copy)),applications);
  assert.equal(path.basename(copy),'Order Workbench.app');
  assert.notEqual(source,copy);
  assert.deepEqual(calls.map(c => c[0]), calls.map((_,i) => i===2 ? '/usr/bin/ditto' : '/usr/bin/codesign'));
  assert.deepEqual(calls[2].slice(1),[source,copy]);
  assert.deepEqual(calls.map(c => c[1]),['--verify','--display',source,'--verify','--display','--force','--verify','--display']);
  for (const i of [0,3,6]) assert.deepEqual(calls[i].slice(1),['--verify','--deep','--strict',i ? copy : source]);
  assert.deepEqual(calls[5].slice(1,4),['--force','--sign','-']);
  assert(!calls[5].includes('--deep'));
  assert.equal(calls[5].at(-1),copy);
  await sign();
  assert.equal(approvals,2);
  assert.notEqual(shown[1],copy);
});

test('取消、未明确授权、对话框异常时不调用命令，不写副本', async t => {
  for (const choice of [false, undefined, 1, 'true']) {
    const { sign, calls, applications } = await setup(t,{confirm:async () => choice});
    assert.deepEqual(await sign({approved:true}),{cancelled:true});
    assert.equal(calls.length,0);
    assert.deepEqual(await readdir(applications),[]);
  }
  const { sign, calls } = await setup(t,{confirm:async () => { throw Error('no window'); }});
  await assert.rejects(sign(),/授权弹窗/);
  assert.equal(calls.length,0);
});

test('其他平台、未打包、非应用目录均拒绝，错误签名和身份不能签', async t => {
  for (const bad of [{platform:'win32'},{packaged:false},{resourcesPath:tmpdir()}]) {
    const { sign, calls } = await setup(t,bad);
    await assert.rejects(sign());
    assert.equal(calls.length,0);
  }
  for (const text of ['', signature.replace('adhoc','other'), signature.replace('wmx43code','other')]) {
    const { sign, calls } = await setup(t,{signature:text});
    await assert.rejects(sign(),/完整性验证失败/);
    assert.equal(calls.length,2);
  }
});

test('任意步骤失败均保留原应用，清理私有临时副本，不显示原始错误路径', async t => {
  for (let fail=1; fail<=8; fail++) {
    const { sign, calls, applications, shown } = await setup(t,{fail});
    await assert.rejects(sign(), e => !e.message.includes('private-path') && /失败|未能为应用副本签名/.test(e.message));
    assert.equal(calls.length,fail);
    assert.deepEqual(shown,[]);
    assert.deepEqual(await readdir(applications),[]);
  }
});
