# OmniVault — Nvidia DGX Spark 部署指南（魔搭 ModelScope 版）

本目录提供针对 **Nvidia DGX Spark（GB10 Grace Blackwell · ARM64 · 128GB 统一内存）** 的独立 AI 推理服务编排脚本。

## 特性

- **原生对接魔搭社区（ModelScope）**：所有模型通过 `modelscope download` 预下载至本地高速存储，容器以离线模式秒级加载。
- **128GB 统一内存精细分配**：默认同时常驻 **VLM/LLM + Embedding + ASR**，免去频繁换模。
- **统一 OpenAI 兼容网关**：单端口暴露 + Bearer API Key 鉴权，Unraid 上的 OmniVault 仅需填写一个 `Base URL` 与 `API Key` 即可接入。

## 快速开始

```bash
cd deploy/dgx-spark

# 1. 复制配置并按需调整模型或内存占比（首次运行 setup.sh 也会自动生成）
cp .env.example .env

# 2. 一键完成：环境自检 -> 魔搭模型下载 -> 启动容器 -> 输出接入参数
chmod +x *.sh
./setup.sh
```

### 按需启用指定服务

如果只想先跑通图文识别和向量检索（不启动 ASR）：

```bash
./download-models.sh vlm embed
docker compose --profile vlm --profile embed up -d
```

### 冒烟与吞吐测试

等待模型加载完毕（可用 `docker compose logs -f vlm embed` 查看）后执行：

```bash
./benchmark.sh
```

## 在 Unraid OmniVault 中接入

在 OmniVault Web UI 的 **AI Providers** 页面点击 **添加 DGX Spark 节点**，填入 `setup.sh` 输出的：
- **Base URL**: `http://<DGX_IP>:8080/v1`
- **API Key**: `.env` 中的 `DGX_API_KEY`
- **VLM Model**: `omnivault-vlm`
- **Embedding Model**: `omnivault-embed`
- **ASR Model**: `omnivault-asr`
- 勾选 **本地私有节点 (`is_local = true`)**，即可服务所有 `local_only` 隐私目录。
