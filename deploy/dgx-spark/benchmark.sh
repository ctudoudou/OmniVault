#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# OmniVault DGX Spark 端到端连通性与吞吐冒烟测试
# ==============================================================================

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ENV_FILE="${SCRIPT_DIR}/.env"
if [[ -f "${ENV_FILE}" ]]; then
  # shellcheck disable=SC1090
  source "${ENV_FILE}"
fi

BASE_URL="${1:-http://127.0.0.1:${GATEWAY_PORT:-8080}}"
API_KEY="${DGX_API_KEY:-}"
VLM_MODEL="${VLM_SERVED_NAME:-omnivault-vlm}"
EMBED_MODEL="${EMBED_SERVED_NAME:-omnivault-embed}"

echo "============================================================"
echo " OmniVault DGX Spark 冒烟测试 -> ${BASE_URL}"
echo "============================================================"

# 1. Gateway Health
echo -n "[1/4] 检查 /health ... "
curl -sf "${BASE_URL}/health" && echo "" || { echo "FAILED"; exit 1; }

# 2. Models list
echo -n "[2/4] 检查 /v1/models ... "
curl -sf -H "Authorization: Bearer ${API_KEY}" "${BASE_URL}/v1/models" | head -c 200
echo "..."

# 3. VLM Vision test (1x1 red PNG base64)
echo "[3/4] 测试 VLM 图文理解 (${VLM_MODEL}) ..."
PNG_B64="iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
T0=$(date +%s%3N 2>/dev/null || python3 -c 'import time; print(int(time.time()*1000))')
VLM_RESP=$(curl -sf -X POST "${BASE_URL}/v1/chat/completions" \
  -H "Authorization: Bearer ${API_KEY}" \
  -H "Content-Type: application/json" \
  -d "{
    \"model\": \"${VLM_MODEL}\",
    \"max_tokens\": 64,
    \"messages\": [{
      \"role\": \"user\",
      \"content\": [
        {\"type\": \"text\", \"text\": \"用一句话说明这张图片的主色调。\"},
        {\"type\": \"image_url\", \"image_url\": {\"url\": \"data:image/png;base64,${PNG_B64}\"}}
      ]
    }]
  }")
T1=$(date +%s%3N 2>/dev/null || python3 -c 'import time; print(int(time.time()*1000))')
echo "      响应耗时: $((T1 - T0)) ms"
echo "      输出片段: ${VLM_RESP:0:220}..."

# 4. Embedding test
echo "[4/4] 测试 Embedding 向量化 (${EMBED_MODEL}) ..."
T0=$(date +%s%3N 2>/dev/null || python3 -c 'import time; print(int(time.time()*1000))')
EMB_RESP=$(curl -sf -X POST "${BASE_URL}/v1/embeddings" \
  -H "Authorization: Bearer ${API_KEY}" \
  -H "Content-Type: application/json" \
  -d "{
    \"model\": \"${EMBED_MODEL}\",
    \"input\": [\"OmniVault NAS 智能磁盘分析与多模态整理\"]
  }")
T1=$(date +%s%3N 2>/dev/null || python3 -c 'import time; print(int(time.time()*1000))')
echo "      响应耗时: $((T1 - T0)) ms"
echo "      输出片段: ${EMB_RESP:0:180}..."

echo "============================================================"
echo "[PASS] DGX Spark AI 节点全部核心接口验证通过！"
echo "============================================================"
