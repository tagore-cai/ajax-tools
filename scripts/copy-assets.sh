#!/usr/bin/env sh
# 沙箱环境下 WXT 的 Node copyFile 无法复制二进制文件，改用 shell 复制图标资源。
set -e
OUT="${1:-.output/chrome-mv3}"
mkdir -p "$OUT/icons/iconfont"
cp public/icons/*.png "$OUT/icons/" 2>/dev/null || true
cp public/icons/iconfont/* "$OUT/icons/iconfont/" 2>/dev/null || true
cp public/icons/ajax-tools.png "$OUT/icons/" 2>/dev/null || true
echo "[copy-assets] 图标资源已复制到 $OUT/icons"
