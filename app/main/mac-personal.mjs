import { execFile } from 'node:child_process';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

const runFile = promisify(execFile);

// Only the signed copy bundled with this installation is eligible. The
// renderer cannot choose a command, a workspace path, or an approval result.
export function macPersonalBuilder({ platform = process.platform, resourcesPath = process.resourcesPath,
  packaged, run = runFile, env = process.env } = {}) {
  let pending;
  async function build() {
    if (platform !== 'darwin' || !packaged || !resourcesPath) throw Error('请在已安装的 Mac 版本中使用本机签名。');
    const bundle = resolve(resourcesPath, '../..');
    const cwd = join(resourcesPath,'personal-source');
    try {
      await run('/usr/bin/codesign', ['--verify','--deep','--strict',bundle], {timeout:120000});
    } catch {
      throw Error('当前应用完整性验证失败，已停止。请使用发布页的 Mac 源码包从头构建。');
    }
    // Use a fixed shell environment. Never pass CI switches, BASH_ENV, user
    // tool settings or API tokens to the signing helper.
    const vars = { PATH:'/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin' };
    for (const key of ['HOME','TMPDIR','USER','LOGNAME','LANG','LC_CTYPE','__CF_USER_TEXT_ENCODING']) {
      if (env[key]) vars[key] = env[key];
    }
    try {
      await run('/bin/bash', [join(cwd,'scripts/build-mac-local.sh')], {cwd, env:vars, maxBuffer:8*1024*1024});
      return { cancelled:false };
    } catch (error) {
      if (error.code === 2 && error.stdout?.trim() === '已取消，未开始构建。') return { cancelled:true };
      const detail = String(error.stderr || '');
      if (detail.includes('需要 Node.js')) throw Error('请先安装 Node.js 22.12 或更高版本及 npm。');
      if (detail.includes('授权弹窗') || detail.includes('未收到明确授权')) throw Error('没有收到授权，未开始构建。');
      if (/ETIMEDOUT|ECONNRESET|ENOTFOUND|EAI_AGAIN/.test(detail)) throw Error('下载构建依赖失败，请检查网络后重试。');
      throw Error('本机构建或验签未完成。已保留原应用，可通过 Mac 源码包在终端查看构建详情。');
    }
  }
  return () => {
    if (!pending) pending = build().finally(() => { pending = null; });
    return pending;
  };
}
