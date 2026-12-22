#!/usr/bin/env bash
# 生成 Windows release 安装包（默认 NSIS .exe）。
#
# 用法:
#   ./scripts/dist-win-release.sh              # 默认 nsis
#   ./scripts/dist-win-release.sh nsis portable
#   ./scripts/dist-win-release.sh zip
#   SKIP_BUILD=1 ./scripts/dist-win-release.sh
#   USE_MIRROR=1 ./scripts/dist-win-release.sh
#
# 产物目录: release/
# 建议在 Windows（或 Git Bash / MSYS）本机打包。Linux/mac 交叉打 nsis 可能需要 Wine。
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

TARGETS=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    nsis|portable|zip|msi|dir|appx)
      TARGETS+=("$1")
      ;;
    -h|--help)
      sed -n '2,14p' "$0"
      exit 0
      ;;
    *)
      echo "未知参数: $1（支持: nsis portable zip msi dir appx）" >&2
      exit 2
      ;;
  esac
  shift
done

if [[ ${#TARGETS[@]} -eq 0 ]]; then
  TARGETS=(nsis)
fi

if [[ "${USE_MIRROR:-}" == "1" ]]; then
  export ELECTRON_MIRROR="${ELECTRON_MIRROR:-https://npmmirror.com/mirrors/electron/}"
  export ELECTRON_BUILDER_BINARIES_MIRROR="${ELECTRON_BUILDER_BINARIES_MIRROR:-https://npmmirror.com/mirrors/electron-builder-binaries/}"
  echo "使用镜像:"
  echo "  ELECTRON_MIRROR=$ELECTRON_MIRROR"
  echo "  ELECTRON_BUILDER_BINARIES_MIRROR=$ELECTRON_BUILDER_BINARIES_MIRROR"
fi

case "$(uname -s)" in
  MINGW*|MSYS*|CYGWIN*|Windows_NT) ;;
  *)
    echo "警告: 当前非 Windows（$(uname -s)）。交叉打 nsis 可能需要 Wine；建议在 Windows 上执行。" >&2
    ;;
esac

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

echo "==> electron-builder --win ${TARGETS[*]}"
npx electron-builder --win "${TARGETS[@]}"

echo
echo "==> 产物（release/）"
ls -lh release/*.{exe,msi,zip,appx} 2>/dev/null || ls -lh release/ | head -40

echo
echo "安装示例: 运行 release/visual-agent-shell-*-setup-*.exe（NSIS）完成安装。"
echo "便携版: 若打了 portable，直接运行对应 .exe，无需安装。"
