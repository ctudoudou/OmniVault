# OmniVault

面向 NAS（首选 Unraid）的磁盘内容分析、全类型多模态 AI 识别与安全整理系统。

## 核心特性

- **全类型多模态理解**：支持图片（含 RAW/HEIC）、视频（抽帧 + 语音转写）、音频、PDF/Office/电子书、代码、压缩包清单与杂项文件。
- **存算分离 & 隐私可控**：统一 OpenAI 兼容协议，支持对接本地私有算力或外部云端 AI 服务，支持按目录配置 `local_only` 隐私保护。
- **双形态灵活部署**：
  - **Lite Mode**：单容器（内置 SQLite + FTS5 + `sqlite-vec`），开箱即用。
  - **Standard Mode**：Docker Compose（OmniVault + PostgreSQL 17 + `pgvector`），面向海量文件与高并发。
- **安全整理机制**：默认只读挂载即可分析与检索；所有文件整理操作遵循 `Plan → Preview → Approve → Execute → Undo` 闭环，支持隔离区与硬链接去重。
- **Nvidia DGX Spark 定制部署**：提供面向 GB10 ARM64 + 128GB 统一内存的全新编排脚本，原生支持从 **魔搭社区（ModelScope）** 下载模型。

## 架构设计

详细系统架构、数据模型、双形态部署方案与分阶段实施路线见：[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)。
