#!/bin/bash
# Case Room - double-click to start (macOS).
# First time: right-click this file > Open (macOS asks once because it was downloaded from the internet).
cd "$(dirname "$0")" || exit 1
for p in /opt/homebrew/bin /usr/local/bin "$HOME/.volta/bin"; do
  [ -x "$p/node" ] && export PATH="$p:$PATH"
done
[ -s "$HOME/.nvm/nvm.sh" ] && . "$HOME/.nvm/nvm.sh" >/dev/null 2>&1

if ! command -v node >/dev/null 2>&1; then
  echo ""
  echo "  Case Room 需要免費的 Node.js 才能執行，這台 Mac 還沒有安裝。"
  if command -v brew >/dev/null 2>&1; then
    read -r -p "  要用 Homebrew 自動安裝嗎？(y/n) " ans
    if [ "$ans" = "y" ] || [ "$ans" = "Y" ]; then
      brew install node && exec node scripts/launcher.mjs "$@"
    fi
  fi
  echo "  已幫你打開 Node.js 官網：下載 LTS 版本安裝，裝好後再點一次 Case Room.command。"
  open "https://nodejs.org/zh-tw/download"
  read -r -p "  按 Enter 關閉 " _
  exit 1
fi
exec node scripts/launcher.mjs "$@"
