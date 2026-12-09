#!/usr/bin/env bash
# Case Room - start script (Linux). Run: ./case-room.sh
cd "$(dirname "$0")" || exit 1
[ -s "$HOME/.nvm/nvm.sh" ] && . "$HOME/.nvm/nvm.sh" >/dev/null 2>&1
if ! command -v node >/dev/null 2>&1; then
  echo ""
  echo "  Case Room 需要 Node.js 20.12 以上才能執行。"
  echo "  安裝方式：https://nodejs.org/zh-tw/download（或用你的套件管理員安裝 nodejs）"
  exit 1
fi
exec node scripts/launcher.mjs "$@"
