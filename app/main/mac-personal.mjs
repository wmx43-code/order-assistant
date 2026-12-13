import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

const runFile = promisify(execFile);
const codesign = '/usr/bin/codesign';
const options = { timeout: 120000, env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LC_ALL: 'C' } };

// The main process owns both the source path and consent. Never sign a path
// supplied by IPC or repair a broken seal by replacing it.
export function macPersonalBuilder({ platform = process.platform, resourcesPath = process.resourcesPath,
  packaged, run = runFile, applications = join(homedir(), 'Applications'), confirm, reveal } = {}) {
  let pending;
  async function verify(bundle) {
    await run(codesign, ['--verify', '--deep', '--strict', bundle], options);
    const { stderr } = await run(codesign, ['--display', '--verbose=4', bundle], options);
    if (!/^Identifier=com\.wmx43code\.orderworkbench$/m.test(stderr) || !/^Signature=adhoc$/m.test(stderr)) {
      throw Error('不是 Order Workbench 的个人临时签名版本。');
    }
  }
  async function sign() {
    if (platform !== 'darwin' || !packaged || !resourcesPath) throw Error('请在已安装的 Mac 版本中使用本机签名。');
    const source = resolve(resourcesPath, '../..');
    if (!source.endsWith('.app') || join(source, 'Contents', 'Resources') !== resolve(resourcesPath)) {
      throw Error('未找到当前应用包，无法配置签名。');
    }
    let approved;
    try { approved = await confirm(); }
    catch { throw Error('未能显示授权弹窗，已停止。'); }
    if (approved !== true) return { cancelled: true };
    try { await verify(source); }
    catch { throw Error('当前应用的签名或完整性验证失败，已停止。请核实下载来源，或使用发布页的 Mac 源码包自行构建。'); }

    let folder, copy;
    let stage = '创建个人应用目录失败，请确认「个人」下的「应用程序」可写。';
    try {
      await mkdir(applications, { recursive: true });
      folder = await mkdtemp(join(applications, 'Order Workbench-'));
      copy = join(folder, 'Order Workbench.app');
      stage = '复制应用失败，请检查剩余空间及目录权限。';
      await run('/usr/bin/ditto', [source, copy], options);
      stage = '应用副本完整性验证失败，未开始签名。';
      await verify(copy);
      // Only replace the outer ad-hoc seal. Keep permissions, hardened runtime,
      // framework signatures, and all macOS security settings intact.
      stage = 'macOS 未能为应用副本签名。';
      await run(codesign, ['--force', '--sign', '-', '--preserve-metadata=identifier,entitlements,flags,runtime',
        '--generate-entitlement-der', copy], options);
      stage = '应用副本签名后的完整性验证失败。';
      await verify(copy);
    } catch {
      if (folder) await rm(folder, { recursive: true, force: true }).catch(() => {});
      throw Error(stage + '已保留原应用。');
    }
    try { await reveal(copy); }
    catch { throw Error('新副本签名验证已通过，请在「个人」下的「应用程序」中查找新文件夹。'); }
    return { cancelled: false };
  }
  return () => {
    if (!pending) pending = sign().finally(() => { pending = null; });
    return pending;
  };
}
