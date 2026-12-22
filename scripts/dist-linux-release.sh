#!/usr/bin/env bash
# 生成 Linux release 安装包（.deb / .rpm）。
#
# 用法:
#   ./scripts/dist-linux-release.sh           # 默认 deb + rpm
#   ./scripts/dist-linux-release.sh deb       # 仅 deb
#   ./scripts/dist-linux-release.sh rpm       # 仅 rpm
#   ./scripts/dist-linux-release.sh deb rpm   # 显式二者
#   SKIP_BUILD=1 ./scripts/dist-linux-release.sh   # 跳过 npm run build（已有 dist-*）
#   USE_MIRROR=1 ./scripts/dist-linux-release.sh   # 使用 npmmirror Electron 镜像
#
# 产物目录: release/
# 依赖: Node.js、npm；打 rpm 需 fpm 或 electron-builder 自带的 rpm 工具链
#       （Debian/Ubuntu 可: sudo apt install rpm；或安装 fpm）
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

TARGETS=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    deb|rpm|AppImage|appimage)
      t="$1"
      [[ "$t" == "appimage" ]] && t="AppImage"
      TARGETS+=("$t")
      ;;
    -h|--help)
      sed -n '2,16p' "$0"
      exit 0
      ;;
    *)
      echo "未知参数: $1（支持: deb rpm AppImage）" >&2
      exit 2
      ;;
  esac
  shift
done

if [[ ${#TARGETS[@]} -eq 0 ]]; then
  TARGETS=(deb rpm)
fi

if [[ "${USE_MIRROR:-}" == "1" ]]; then
  export ELECTRON_MIRROR="${ELECTRON_MIRROR:-https://npmmirror.com/mirrors/electron/}"
  export ELECTRON_BUILDER_BINARIES_MIRROR="${ELECTRON_BUILDER_BINARIES_MIRROR:-https://npmmirror.com/mirrors/electron-builder-binaries/}"
  echo "使用镜像:"
  echo "  ELECTRON_MIRROR=$ELECTRON_MIRROR"
  echo "  ELECTRON_BUILDER_BINARIES_MIRROR=$ELECTRON_BUILDER_BINARIES_MIRROR"
fi

if [[ "$(uname -s)" != "Linux" ]]; then
  echo "警告: 当前非 Linux（$(uname -s)）。electron-builder 交叉打 Linux 包可能失败或需额外依赖。" >&2
fi

need_rpm=0
for t in "${TARGETS[@]}"; do
  [[ "$t" == "rpm" ]] && need_rpm=1
done
if [[ "$need_rpm" -eq 1 ]]; then
  if ! command -v rpmbuild >/dev/null 2>&1 && ! command -v fpm >/dev/null 2>&1; then
    echo "提示: 未检测到 rpmbuild/fpm。Debian/Ubuntu 可先安装: sudo apt-get install -y rpm" >&2
    echo "      若构建失败，请安装后再重试。" >&2
  fi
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

echo "==> electron-builder --linux ${TARGETS[*]}"
npx electron-builder --linux "${TARGETS[@]}"

echo
echo "==> 产物（release/）"
ls -lh release/*.{deb,rpm,AppImage} 2>/dev/null || ls -lh release/ | head -40

echo
echo "安装示例:"
echo "  deb: sudo apt install ./release/visual-agent-shell-*-linux-*.deb"
echo "  rpm: sudo rpm -i release/visual-agent-shell-*-linux-*.rpm   # 或 dnf/yum localinstall"
