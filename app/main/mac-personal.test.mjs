import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { macPersonalBuilder } from './mac-personal.mjs';

const options = {
  platform:'darwin', packaged:true,
  resourcesPath:path.resolve('Test App.app/Contents/Resources'),
  env:{ HOME:'/Users/Test User', GITHUB_ACTIONS:'true', CI:'true', BASH_ENV:'untrusted', MODEL_API_KEY:'private' },
};

test('本机签名只运行安装包内的固定脚本，先验签，拒绝外部参数和 CI 环境，重复点击共享一次授权', async () => {
  const calls = [];
  const build = macPersonalBuilder({...options,run:async (...args) => calls.push(args)});
  const first = build('arbitrary.sh', {approved:true});
  assert.equal(first,build());
  assert.deepEqual(await first,{cancelled:false});
  assert.equal(calls.length,2);
  assert.deepEqual(calls[0].slice(0,2),['/usr/bin/codesign',['--verify','--deep','--strict',path.resolve('Test App.app')]]);
  assert.deepEqual(calls[1].slice(0,2),['/bin/bash',[path.join(options.resourcesPath,'personal-source/scripts/build-mac-local.sh')]]);
  assert.deepEqual(Object.keys(calls[1][2].env).sort(),['HOME','PATH']);
});

test('当前应用验签失败或不是 Mac 安装版时不运行脚本', async () => {
  const calls = [];
  const run = async command => { calls.push(command); throw Error('signature invalid'); };
  await assert.rejects(macPersonalBuilder({...options,run})(),/完整性验证失败/);
  await assert.rejects(macPersonalBuilder({...options,run,platform:'win32'})(),/Mac/);
  await assert.rejects(macPersonalBuilder({...options,run,packaged:false})(),/Mac/);
  assert.deepEqual(calls,['/usr/bin/codesign']);
});

test('只有明确取消才视为取消，无法读到用户选择时停止，无原始日志回传', async () => {
  let error;
  const build = macPersonalBuilder({...options,run:async cmd => { if (cmd==='/bin/bash') throw error; }});
  error = {code:2,stdout:'已取消，未开始构建。\n'};
  assert.deepEqual(await build(),{cancelled:true});
  error = {code:1,stderr:'无法显示或读取授权弹窗，未开始构建。'};
  await assert.rejects(build(),/没有收到授权/);
  error = {code:2,stdout:'private',stderr:'sensitive'};
  await assert.rejects(build(),e=>!/(private|sensitive)/.test(e.message) && e.message.includes('已保留原应用'));
});
