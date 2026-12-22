#!/usr/bin/env bash
# 生成 macOS release 安装包（默认 .dmg）。
#
# 用法:
#   ./scripts/dist-mac-release.sh            # 默认 dmg
#   ./scripts/dist-mac-release.sh dmg zip    # dmg + zip
#   ./scripts/dist-mac-release.sh zip
#   SKIP_BUILD=1 ./scripts/dist-mac-release.sh
#   USE_MIRROR=1 ./scripts/dist-mac-release.sh
#
# 产物目录: release/
# 建议在 macOS 本机打包。未配置签名时产物为未公证包，本机可开，分发需自行 codesign/notarize。
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

TARGETS=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    dmg|zip|pkg|mas|dir)
      TARGETS+=("$1")
      ;;
    -h|--help)
      sed -n '2,14p' "$0"
      exit 0
      ;;
    *)
      echo "未知参数: $1（支持: dmg zip pkg mas dir）" >&2
      exit 2
      ;;
  esac
  shift
done

if [[ ${#TARGETS[@]} -eq 0 ]]; then
  TARGETS=(dmg)
fi

if [[ "${USE_MIRROR:-}" == "1" ]]; then
  export ELECTRON_MIRROR="${ELECTRON_MIRROR:-https://npmmirror.com/mirrors/electron/}"
  export ELECTRON_BUILDER_BINARIES_MIRROR="${ELECTRON_BUILDER_BINARIES_MIRROR:-https://npmmirror.com/mirrors/electron-builder-binaries/}"
  echo "使用镜像:"
  echo "  ELECTRON_MIRROR=$ELECTRON_MIRROR"
  echo "  ELECTRON_BUILDER_BINARIES_MIRROR=$ELECTRON_BUILDER_BINARIES_MIRROR"
fi

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "警告: 当前非 macOS（$(uname -s)）。交叉打 mac 包通常不可靠，建议在 Darwin 上执行。" >&2
fi

if [[ "${SKIP_BUILD:-}" != "1" ]]; then
  echo "==> npm run build"
  npm run build
else
  echo "==> SKIP_BUILD=1，跳过编译"
  if [[ ! -f dist-electron/main/index.js || ! -f dist-renderer/index.html ]]; then
    echo "缺少 dist-electron 或 dist-renderer，请先 npm run build" >&2
    exit 1
  fi
fi

echo "==> electron-builder --mac ${TARGETS[*]}"
npx electron-builder --mac "${TARGETS[@]}"

echo
echo "==> 产物（release/）"
ls -lh release/*.{dmg,zip,pkg} 2>/dev/null || ls -lh release/ | head -40

echo
echo "安装示例: 打开 release/*.dmg，将 visual-agent-shell.app 拖入 Applications。"
echo "签名/公证（可选）: 配置 CSC_LINK / APPLE_ID 等后再打包，见 electron-builder 文档。"
