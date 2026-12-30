#!/bin/bash

# 💡 强行加载当前用户的 bash 配置（包含 nvm 的路径）
export NVM_DIR="$HOME/.nvm"
[ -s "$NVM_DIR/nvm.sh" ] && \. "$NVM_DIR/nvm.sh"  # 加载 nvm
[ -s "$NVM_DIR/bash_completion" ] && \. "$NVM_DIR/bash_completion"  # 加载 nvm 补全

echo "拉取代码..."
sudo git pull

# 此时环境已齐全
echo "🚀 开始执行 更新..."
pnpm install && pnpm build
