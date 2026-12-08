#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# 从 魔搭社区 (ModelScope) 预下载模型到本地目录
# 用法:
#   ./download-models.sh            # 下载全部模型 (vlm + embed + asr)
#   ./download-models.sh vlm embed  # 仅下载指定模块
# ==============================================================================

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ENV_FILE="${SCRIPT_DIR}/.env"
if [[ ! -f "${ENV_FILE}" ]]; then
  echo "[ERROR] 未找到 ${ENV_FILE}，请先执行: cp .env.example .env"
  exit 1
fi

# shellcheck disable=SC1090
source "${ENV_FILE}"

MODEL_DIR="${MODEL_DIR:-/data/omnivault-models}"
PIP_INDEX_URL="${PIP_INDEX_URL:-https://pypi.tuna.tsinghua.edu.cn/simple}"
TARGETS=("$@")
if [[ ${#TARGETS[@]} -eq 0 ]]; then
  TARGETS=("vlm" "embed" "asr")
fi

mkdir -p "${MODEL_DIR}"

download_one() {
  local slot="$1"
  local repo_id="$2"
  local target_dir="${MODEL_DIR}/${slot}"

  if [[ -z "${repo_id}" ]]; then
    echo "[SKIP] ${slot} 未配置 MODELSCOPE_ID，跳过下载。"
    return 0
  fi

  echo "============================================================"
  echo "[ModelScope] 正在下载 [${slot}]: ${repo_id}"
  echo "             目标目录: ${target_dir}"
  echo "============================================================"
  mkdir -p "${target_dir}"

  if command -v modelscope >/dev/null 2>&1; then
    local auth_args=()
    if [[ -n "${MODELSCOPE_API_TOKEN:-}" ]]; then
      auth_args=(--token "${MODELSCOPE_API_TOKEN}")
    fi
    modelscope download --model "${repo_id}" --local_dir "${target_dir}" "${auth_args[@]}"
  else
    echo "[INFO] 宿主机未安装 modelscope CLI，使用临时 Python 容器执行下载..."
    docker run --rm \
      -v "${MODEL_DIR}:/models" \
      -e "MODELSCOPE_API_TOKEN=${MODELSCOPE_API_TOKEN:-}" \
      -e "PIP_INDEX_URL=${PIP_INDEX_URL}" \
      python:3.12-slim bash -c "
        set -euo pipefail
        pip install --no-cache-dir -q modelscope
        if [ -n \"\${MODELSCOPE_API_TOKEN}\" ]; then
          modelscope download --model '${repo_id}' --local_dir '/models/${slot}' --token \"\${MODELSCOPE_API_TOKEN}\"
        else
          modelscope download --model '${repo_id}' --local_dir '/models/${slot}'
        fi
      "
  fi

  cat > "${target_dir}/.modelscope_meta.json" <<EOF
{
  "slot": "${slot}",
  "modelscope_id": "${repo_id}",
  "downloaded_at": "$(date -u +"%Y-%m-%dT%H:%M:%SZ")"
}
EOF
  echo "[OK] [${slot}] 下载完成 -> ${target_dir}"
}

for target in "${TARGETS[@]}"; do
  case "${target}" in
    vlm)
      download_one "vlm" "${VLM_MODELSCOPE_ID:-}"
      ;;
    embed)
      download_one "embed" "${EMBED_MODELSCOPE_ID:-}"
      ;;
    asr)
      download_one "asr" "${ASR_MODELSCOPE_ID:-}"
      ;;
    all)
      download_one "vlm" "${VLM_MODELSCOPE_ID:-}"
      download_one "embed" "${EMBED_MODELSCOPE_ID:-}"
      download_one "asr" "${ASR_MODELSCOPE_ID:-}"
      ;;
    *)
      echo "[WARN] 未知模块 '${target}'，可选: vlm | embed | asr | all"
      ;;
  esac
done

echo "============================================================"
echo "[DONE] 所有指定模型已从魔搭社区下载就绪！"
echo "============================================================"
