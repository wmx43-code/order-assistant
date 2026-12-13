#!/bin/bash
# Exercise approval and dependency checks. Fixtures contain no build or install commands.
set -euo pipefail
script="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd -P)/scripts/build-mac-local.sh"
"$BASH" -n "$script"
tmp="$(mktemp -d "${TMPDIR:-/tmp}/order-workbench-approval.XXXXXXXX")"
trap 'rm -rf "$tmp"' EXIT
mkdir "$tmp/home" "$tmp/runner"

# Compile the real AppleScript on Mac without displaying a dialog on the runner.
sed -n "/<<'APPLESCRIPT'/,/^APPLESCRIPT$/p" "$script" | sed '1d;$d' > "$tmp/dialog.applescript"
grep -Fq 'default button "取消" cancel button "取消"' "$tmp/dialog.applescript"
if [[ "$(uname -s)" == Darwin ]]; then
  /usr/bin/osacompile -o "$tmp/dialog.scpt" "$tmp/dialog.applescript"
fi

cat > "$tmp/approval.sh" <<'FIXTURE'
set -euo pipefail
mock_dialog() {
  cat > "$HOME/dialog"
  printf '%s\n' "$ANSWER"
  return "$DIALOG_EXIT"
}
FIXTURE
sed -n '/^runner=false$/,/^source_dir=/p' "$script" | sed 's|/usr/bin/osascript|mock_dialog|; $d' >> "$tmp/approval.sh"
echo 'printf "%s\n" "$applications" > "$HOME/approved"' >> "$tmp/approval.sh"

check() {
  local result=0
  rm -f "$tmp/home/approved" "$tmp/home/dialog"
  HOME="$tmp/home" GITHUB_ACTIONS="$1" CI="$2" RUNNER_TEMP="$3" ANSWER="$4" DIALOG_EXIT="$5" \
    "$BASH" "$tmp/approval.sh" || result=$?
  [[ "$result" == "$6" ]]
  if [[ "$1" == true ]]; then
    [[ ! -e "$tmp/home/dialog" ]]
  else
    cmp "$tmp/dialog.applescript" "$tmp/home/dialog"
  fi
  if [[ "$result" == 0 ]]; then
    [[ "$(cat "$tmp/home/approved")" == "$7" ]]
  else
    [[ ! -e "$tmp/home/approved" ]]
  fi
}
check false false '' 取消 0 2
check false true "$tmp/runner" '' 0 1
check false false '' '允许构建并签名' 1 1
check false false '' '允许构建并签名' 0 0 "$tmp/home/Applications"
check true false "$tmp/runner" '' 0 1
check true true "$tmp/missing" '' 0 1
check true true "$tmp/home" '' 0 1
check true true "$tmp/runner" '' 0 0 "$(cd "$tmp/runner" && pwd -P)/Applications"
echo 'Personal build approval checks passed.'

# Restrict detection to fixture paths so a runner's installed Node cannot mask failures.
cat > "$tmp/discover.sh" <<'FIXTURE'
set -euo pipefail
unset NVM_BIN NVM_DIR FNM_DIR XDG_DATA_HOME VOLTA_HOME
mkdir() { command -p mkdir "$@"; }
ln() { command -p ln "$@"; }
FIXTURE
sed -n '/^# Find an installed toolchain/,/^echo "使用 Node.js/p' "$script" |
  sed 's| /opt/homebrew /usr/local;|;|' >> "$tmp/discover.sh"
cat >> "$tmp/discover.sh" <<'FIXTURE'
[[ "$(node --version)" == "$expected" && "$(npm --version)" == 10.9.0 && "$arch" == arm64 ]]
FIXTURE

toolchain() {
  local home="$tmp/home $1" result=0 node_dir npm_dir
  node_dir="$home/$2"
  npm_dir="$home/$3"
  mkdir -p "$home/work" "$node_dir" "$npm_dir" "$home/old"
  printf '#!/bin/sh\necho v22.11.9\n' > "$home/old/node"
  printf '#!/bin/sh\nif [ "$1" = "--version" ]; then echo %s; else echo arm64; fi\n' "$4" > "$node_dir/node"
  chmod +x "$home/old/node" "$node_dir/node"
  if [[ "$3" != missing ]]; then
    printf '#!/bin/sh\n[ "$(node --version)" = "%s" ] || exit 1\necho 10.9.0\n' "$4" > "$npm_dir/npm"
    chmod +x "$npm_dir/npm"
  fi
  HOME="$home" work="$home/work" expected="$4" HOMEBREW_PREFIX="$home/brew" \
    PATH="$home/old:$home/path/node:$home/path/npm" "$BASH" "$tmp/discover.sh" || result=$?
  [[ "$result" == "$5" ]] || { echo "Unexpected result for $1: $result" >&2; exit 1; }
}
toolchain split path/node path/npm v22.12.0 0
toolchain local .local/node-v24.19.0/bin old v24.19.0 0
toolchain nvm .nvm/versions/node/v22.14.0/bin path/npm v22.14.0 0
toolchain fnm 'Library/Application Support/fnm/node-versions/v24.0.0/installation/bin' path/npm v24.0.0 0
toolchain volta .volta/tools/image/node/24.0.0/bin .volta/bin v24.0.0 0
toolchain brew brew/opt/node@22/bin brew/opt/node@22/bin v22.18.0 0
toolchain outdated path/node path/npm v22.11.9 1
toolchain no-npm path/node missing v24.19.0 1
echo 'Personal build Node and npm discovery checks passed.'
