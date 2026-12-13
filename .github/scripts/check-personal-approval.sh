#!/bin/bash
# Exercise only the approval block. The fixture contains no build or install commands.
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
