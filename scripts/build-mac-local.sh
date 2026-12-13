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

# Ask before invoking Node, downloading packages or creating any directories.
runner=false
if [[ "${GITHUB_ACTIONS:-}" == true ]]; then
  if [[ "${CI:-}" != true || "${RUNNER_TEMP:-}" != /* || ! -d "${RUNNER_TEMP:-}" || ! -w "${RUNNER_TEMP:-}" || -L "${RUNNER_TEMP:-}" ]]; then
    echo '缺少有效的 GitHub Actions 临时目录，已停止构建。' >&2
    exit 1
  fi
  base="$(cd "$RUNNER_TEMP" && pwd -P)"
  if [[ "$base" == / || "$base" == "$(cd "$HOME" && pwd -P)" || -L "$base/Applications" ]]; then
    echo '构建目录未隔离，已停止构建。' >&2
    exit 1
  fi
  runner=true
  export TMPDIR="$base"
  applications="$base/Applications"
else
  if ! decision="$(/usr/bin/osascript <<'APPLESCRIPT'
try
  set details to "工作台将联网下载并安装项目依赖，在临时目录编译源码，仅对新生成的应用进行本机临时签名并验证签名。" & return & return & "新应用将保存到 ~/Applications/Order Workbench.app。若已有同名应用，将另建文件夹，不覆盖旧版或更改订单数据。" & return & return & "此个人版未经 Apple 公证。操作无需管理员权限，不修改系统安全设置。"
  set choice to display dialog details with title "允许构建并签名 Order Workbench？" buttons {"取消", "允许构建并签名"} default button "取消" cancel button "取消" with icon caution
  return button returned of choice
on error number -128
  return "取消"
end try
APPLESCRIPT
)"; then
    echo '无法显示或读取授权弹窗，未开始构建。' >&2
    exit 1
  fi
  case "$decision" in
    "允许构建并签名") ;;
    "取消") echo '已取消，未开始构建。'; exit 2 ;;
    *) echo '未收到明确授权，未开始构建。' >&2; exit 1 ;;
  esac
  base="${TMPDIR:-/tmp}"
  applications="$HOME/Applications"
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

work="$(mktemp -d "${base%/}/order-workbench-build.XXXXXXXX")"
cleanup() {
  if [[ "$work" == "${base%/}/order-workbench-build."* ]]; then
    /bin/rm -rf "$work"
  fi
}
trap cleanup EXIT

echo '正在复制源码到独立临时目录…'
mkdir -p "$work/.github/scripts" "$work/scripts"
for item in app lib resources package.json package-lock.json electron-builder.yml electron.vite.config.mjs .github/scripts/mac-zip.mjs scripts/build-mac-local.sh; do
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
if [[ "$runner" == false ]]; then
  /usr/bin/open -R "$target"
fi
