#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ENV_FILE="${SCRIPT_DIR}/.env"
if [[ -f "${ENV_FILE}" ]]; then
  # shellcheck disable=SC1090
  source "${ENV_FILE}"
fi

MODEL_DIR="${MODEL_DIR:-/data/omnivault-models}"

RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m'

pass() { echo -e "${GREEN}[OK]${NC} $*"; }
warn() { echo -e "${YELLOW}[WARN]${NC} $*"; }
fail() { echo -e "${RED}[FAIL]${NC} $*"; exit 1; }

echo "============================================================"
echo " OmniVault — Nvidia DGX Spark 环境自检 (Preflight Check)"
echo "============================================================"

# 1. CPU 架构
ARCH="$(uname -m)"
if [[ "${ARCH}" == "aarch64" || "${ARCH}" == "arm64" ]]; then
  pass "CPU 架构: ${ARCH} (匹配 DGX Spark Grace ARM64)"
else
  warn "CPU 架构为 ${ARCH}（非 ARM64，确认容器镜像架构与当前主机一致）"
fi

# 2. 内存检测
if [[ -r /proc/meminfo ]]; then
  MEM_KB=$(awk '/MemTotal/ {print $2}' /proc/meminfo)
  MEM_GB=$((MEM_KB / 1024 / 1024))
  if (( MEM_GB >= 100 )); then
    pass "系统/统一内存: ${MEM_GB} GB (满足 VLM + Embedding + ASR 同驻)"
  elif (( MEM_GB >= 48 )); then
    warn "系统内存: ${MEM_GB} GB（建议将 VLM 切换为 7B 或调低 VLM_GPU_MEM_UTIL）"
  else
    warn "系统内存: ${MEM_GB} GB（可能不足以同时运行全部模型）"
  fi
fi

# 3. NVIDIA 驱动 & GPU
if command -v nvidia-smi >/dev/null 2>&1; then
  GPU_INFO=$(nvidia-smi --query-gpu=name,driver_version --format=csv,noheader | head -n 1 || true)
  pass "NVIDIA GPU 就绪: ${GPU_INFO:-detected}"
else
  fail "未检测到 nvidia-smi，请确认已正确安装 NVIDIA 驱动"
fi

# 4. Docker & Compose
if command -v docker >/dev/null 2>&1; then
  pass "Docker 已安装: $(docker --version)"
else
  fail "未安装 Docker，请先安装 Docker Engine"
fi

if docker compose version >/dev/null 2>&1; then
  pass "Docker Compose 已安装: $(docker compose version)"
else
  fail "未安装 docker compose 插件"
fi

# 5. NVIDIA Container Toolkit
if docker info 2>/dev/null | grep -qi "nvidia"; then
  pass "NVIDIA Container Toolkit 已注册到 Docker"
else
  warn "docker info 中未发现 nvidia runtime，请确认已运行 nvidia-ctk runtime configure"
fi

# 6. 模型目录与磁盘空间
mkdir -p "${MODEL_DIR}" 2>/dev/null || warn "无法直接创建 ${MODEL_DIR}，下载时可能需要 sudo 权限"
if [[ -d "${MODEL_DIR}" ]]; then
  AVAIL_GB=$(df -BG "${MODEL_DIR}" 2>/dev/null | awk 'NR==2 {gsub(/G/,"",$4); print $4}' || echo "0")
  if [[ "${AVAIL_GB}" =~ ^[0-9]+$ ]] && (( AVAIL_GB >= 80 )); then
    pass "模型目录 ${MODEL_DIR} 可用空间: ${AVAIL_GB} GB"
  else
    warn "模型目录 ${MODEL_DIR} 可用空间约 ${AVAIL_GB} GB（推荐至少预留 100 GB）"
  fi
fi

echo "------------------------------------------------------------"
pass "环境自检完成！"
