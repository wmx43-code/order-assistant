#!/bin/bash
# Personal build for macOS /bin/bash 3.2. Run as the current user.
set -euo pipefail

if [[ "$(uname -s)" != Darwin ]]; then
  echo '请在 Mac 上运行本脚本。' >&2
  exit 1
fi
if [[ "$EUID" == 0 ]]; then
  echo '请使用普通账户运行，无需 sudo。' >&2
  exit 1
fi

source_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
node_bin=''
for candidate in "$(command -v node || true)" "$HOME"/.local/node-v*/bin/node /opt/homebrew/bin/node /usr/local/bin/node; do
  [[ -x "$candidate" && -x "${candidate%/*}/npm" ]] || continue
  if "$candidate" -e 'const [major,minor]=process.versions.node.split(".").map(Number); process.exit(major>22 || (major===22 && minor>=12) ? 0 : 1)' ; then
    node_bin="${candidate%/*}"
    break
  fi
done
if [[ -z "$node_bin" ]]; then
  echo '需要 Node.js 22.12 或更高版本和 npm。请从 https://nodejs.org/ 下载 macOS 正式版，安装后重新运行本脚本。' >&2
  exit 1
fi
export PATH="$node_bin:$PATH"
arch="$(node -p process.arch)"
echo "使用 Node.js $(node --version) 和 npm $(npm --version)，构建 $arch 个人版。"

if [[ "${GITHUB_ACTIONS:-}" == true ]]; then
  base="${RUNNER_TEMP:?缺少 RUNNER_TEMP}"
  applications="$base/Applications"
else
  base="${TMPDIR:-/tmp}"
  applications="$HOME/Applications"
fi
work="$(mktemp -d "${base%/}/order-workbench-build.XXXXXXXX")"
cleanup() {
  if [[ "$work" == "${base%/}/order-workbench-build."* ]]; then
    /bin/rm -rf "$work"
  fi
}
trap cleanup EXIT

echo '正在复制源码到独立临时目录…'
mkdir -p "$work/.github/scripts"
for item in app lib resources package.json package-lock.json electron-builder.yml electron.vite.config.mjs .github/scripts/mac-zip.mjs; do
  /usr/bin/ditto "$source_dir/$item" "$work/$item"
done
cd "$work"
echo '正在安装锁定版本的依赖并构建应用，首次运行需要联网。'
npm ci --no-audit --no-fund
npm run build
echo '正在进行本机临时签名，校验应用、架构和图片处理组件…'
node .github/scripts/mac-zip.mjs --personal

bundle='Order Workbench.app'
verified="$work/mac-output-$arch/unpacked/$bundle"
mkdir -p "$applications"
target="$applications/$bundle"
# Reserve an empty destination before ditto, which otherwise merges into an existing app.
if [[ -e "$target" || -L "$target" ]]; then
  target="$(mktemp -d "$applications/Order Workbench.XXXXXXXX")/$bundle"
fi
mkdir "$target"
/usr/bin/ditto "$verified" "$target"
/usr/bin/codesign --verify --deep --strict --verbose=2 "$target"
echo "已完成本机构建并验证签名，应用保存在 $target"
echo '此副本仅供个人使用，未经过 Apple 公证。'
if [[ "${GITHUB_ACTIONS:-}" != true ]]; then
  /usr/bin/open -R "$target"
fi
