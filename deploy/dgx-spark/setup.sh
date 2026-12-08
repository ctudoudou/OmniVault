#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# OmniVault — Nvidia DGX Spark 一键部署脚本 (ModelScope 魔搭版)
# 用法:
#   ./setup.sh                  # 部署全部服务 (vlm + embed + asr + gateway)
#   ./setup.sh --profile vlm    # 仅部署 VLM + Gateway
#   ./setup.sh --skip-download  # 跳过模型下载（模型已就绪时）
# ==============================================================================

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ENV_FILE="${SCRIPT_DIR}/.env"
PROFILE="all"
SKIP_DOWNLOAD="false"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --profile)
      PROFILE="$2"
      shift 2
      ;;
    --skip-download)
      SKIP_DOWNLOAD="true"
      shift
      ;;
    *)
      echo "未知参数: $1"
      echo "用法: $0 [--profile all|vlm|embed|asr] [--skip-download]"
      exit 1
      ;;
  esac
done

# 1. 初始化 .env 并自动生成强随机 API Key
if [[ ! -f "${ENV_FILE}" ]]; then
  cp "${SCRIPT_DIR}/.env.example" "${ENV_FILE}"
  RANDOM_KEY="ov-dgx-$(openssl rand -hex 20 2>/dev/null || head -c 20 /dev/urandom | od -An -tx1 | tr -d ' \n')"
  sed -i.bak "s|DGX_API_KEY=change-me-to-a-strong-random-key|DGX_API_KEY=${RANDOM_KEY}|" "${ENV_FILE}"
  rm -f "${ENV_FILE}.bak"
  echo "[INFO] 已生成配置文件 ${ENV_FILE}（自动创建随机 DGX_API_KEY）"
fi

# shellcheck disable=SC1090
source "${ENV_FILE}"

# 2. 环境自检
bash "${SCRIPT_DIR}/preflight.sh"

# 3. 从魔搭下载模型
if [[ "${SKIP_DOWNLOAD}" != "true" ]]; then
  bash "${SCRIPT_DIR}/download-models.sh" "${PROFILE}"
else
  echo "[INFO] 已跳过模型下载步骤 (--skip-download)"
fi

# 4. 启动容器编排
echo "============================================================"
echo "[DEPLOY] 启动 Docker Compose (profile=${PROFILE})..."
echo "============================================================"
docker compose -f "${SCRIPT_DIR}/docker-compose.yml" --profile "${PROFILE}" up -d

# 5. 等待网关就绪
echo "[WAIT] 等待网关 http://127.0.0.1:${GATEWAY_PORT:-8080}/health 就绪..."
for _ in $(seq 1 30); do
  if curl -sf "http://127.0.0.1:${GATEWAY_PORT:-8080}/health" >/dev/null 2>&1; then
    break
  fi
  sleep 2
done

LAN_IP="$(hostname -I 2>/dev/null | awk '{print $1}' || echo '<DGX_IP>')"
echo ""
echo "============================================================"
echo " OmniVault DGX Spark AI 节点部署完成！"
echo "============================================================"
echo " Base URL  : http://${LAN_IP}:${GATEWAY_PORT:-8080}/v1"
echo " API Key   : ${DGX_API_KEY}"
echo " VLM Model : ${VLM_SERVED_NAME:-omnivault-vlm}"
echo " Emb Model : ${EMBED_SERVED_NAME:-omnivault-embed}"
echo " ASR Model : ${ASR_SERVED_NAME:-omnivault-asr}"
echo "------------------------------------------------------------"
echo " 提示：首次加载大模型约需 1~3 分钟，可用以下命令查看进度："
echo "   docker compose logs -f vlm embed"
echo " 模型加载完成后，运行冒烟测试："
echo "   ./benchmark.sh"
echo "============================================================"
