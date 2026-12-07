# OmniVault 系统架构设计文档

> **版本**: v0.1 (Design Draft)  
> **目标部署环境**: NAS（首选 Unraid） + 本地私有算力（Nvidia DGX Spark） + 可选外部云端 AI 服务

---

## 1. 项目定位与核心设计原则

**OmniVault** 是一套面向家庭与个人工作室 NAS 的**磁盘内容智能分析、多模态理解与安全整理系统**。它通过“NAS 轻量化控制面 + 外部/本地独立 AI 算力面”的存算分离架构，为 NAS 中的**全类型文件**提供深度内容识别、自然语言语义检索、空间与重复分析，以及可控、可回滚的智能化整理能力。

### 核心设计原则

1. **安全第一（Safety First）**
   - 默认以 **只读模式（`:ro`）** 挂载用户数据目录即可完成全部扫描、多模态索引、检索与分析。
   - 任何文件变更（移动、重命名、去重、归档）严格遵循 **Plan → Preview → Approve → Execute → Undo** 闭环，AI 永不静默修改磁盘文件。
   - 删除操作默认采用 **隔离区（Quarantine）** 或 **硬链接去重（Hardlink）**，避免误删不可逆。
2. **NAS 硬件友好（Unraid Spin-down Friendly）**
   - 尊重 Unraid HDD 阵列休眠机制：元数据数据库、向量索引、缩略图缓存全部落盘至 **NVMe Cache**，扫描任务支持时间窗口调度，避免无意义唤醒机械硬盘。
   - 本地先完成轻量化预处理（缩略图、关键帧、音频抽取、文本解析），绝不将原始大文件直接传输给 AI。
3. **存算分离与统一协议（Compute-Storage Separation）**
   - 所有 AI 能力（VLM、LLM、Embedding、ASR、Rerank）统一抽象为 **OpenAI 兼容接口**，本地 DGX Spark 与外部云端服务可无缝切换、按目录隐私策略动态路由。
4. **双形态灵活部署（Dual Deployment Modes）**
   - 同时提供 **单容器轻量版（Lite / SQLite）** 与 **标准编排版（Standard / PostgreSQL + pgvector）**，满足不同数据规模与运维习惯。
5. **国内网络与私有化友好（ModelScope Native）**
   - Nvidia DGX Spark 部署脚本原生对接 **魔搭社区（ModelScope）** 下载模型，避免 HuggingFace 访问受限问题，并针对 GB10 ARM64 + 128GB 统一内存做精细化编排。

---

## 2. 系统总体架构

```mermaid
flowchart TB
    subgraph Client["用户端"]
        UI["Web UI (Dashboard / 语义检索 / 整理工作台)"]
    end

    subgraph NAS["Unraid NAS (控制面 + 存储面)"]
        API["FastAPI Backend & Auth"]
        ORG["Organizer Engine\n(Plan / Preview / Apply / Undo)"]
        SCAN["Scanner & Selective Watcher\n(增量扫描 / Inbox 监听)"]
        QUEUE["Persistent Task Queue\n(优先级 / 限流 / 预算控制)"]
        PREP["Multimodal Preprocessor\n(图片缩放 / ffmpeg 抽帧 / 文档解析)"]
        ROUTER["AI Gateway & Privacy Router\n(按目录隐私路由 / 熔断回退)"]
        DB[("Metadata & Vector Store\n[Lite: SQLite+FTS5+sqlite-vec]\n[Std: PostgreSQL+pgvector]")]
        CACHE[("NVMe Cache\n缩略图 / 关键帧 / 临时抽取物")]
        DISK[("NAS Storage\n/mnt/user/... (默认 :ro)")]

        UI <--> API
        API <--> ORG
        API <--> DB
        ORG <--> DISK
        SCAN --> DISK
        SCAN --> QUEUE
        QUEUE --> PREP
        PREP --> CACHE
        PREP --> ROUTER
        ROUTER --> DB
    end

    subgraph DGX["Nvidia DGX Spark (私有算力面 · ARM64 + 128GB 统一内存)"]
        GW["Unified AI Gateway\n(Caddy / LiteLLM · Bearer Auth)"]
        VLM["VLM / LLM Service\n(vLLM ARM64)"]
        EMB["Embedding / Rerank Service\n(vLLM / Infinity)"]
        ASR["ASR Service\n(Faster-Whisper / SenseVoice)"]
        MS[("Local Model Store\n(魔搭 ModelScope 预下载)")]

        GW --> VLM
        GW --> EMB
        GW --> ASR
        VLM -.-> MS
        EMB -.-> MS
        ASR -.-> MS
    end

    subgraph Cloud["外部云端 AI 服务 (可选)"]
        EXT["OpenAI / Gemini / Claude\nOpenRouter / DashScope / SiliconFlow"]
    end

    ROUTER -- "LAN OpenAI-Compatible API\n(隐私目录强制走本地)" --> GW
    ROUTER -- "HTTPS OpenAI-Compatible API\n(非隐私/复杂任务可选)" --> EXT
```

---

## 3. 双形态部署架构（Lite vs Standard）

为了兼顾“开箱即用”与“百万级文件高并发性能”，OmniVault 在存储与队列层引入抽象接口，同一套业务代码支持两种部署形态：

| 对比维度 | 形态 A：轻量单容器版（Lite Mode） | 形态 B：标准编排版（Standard Mode） |
| :--- | :--- | :--- |
| **容器组成** | 1 个容器（`omnivault` 内置前端 + 后端 + Worker） | 2 个容器（`omnivault` + `postgres:17-pgvector`） |
| **元数据存储** | SQLite（WAL 模式） | PostgreSQL 17 |
| **全文检索** | SQLite FTS5（配合中文分词/Trigram） | PostgreSQL `pg_trgm` / `tsvector` |
| **向量检索** | `sqlite-vec`（嵌入式向量扩展） | `pgvector`（HNSW 索引） |
| **任务队列** | SQLite 持久化表队列 | PostgreSQL `SELECT ... FOR UPDATE SKIP LOCKED` |
| **适用规模** | 个人 NAS、10 万~30 万文件以内、极简部署 | 50 万~数百万文件、多并发 Worker、高吞吐索引 |
| **Unraid 推荐方式** | Unraid Community Applications 模板 / 单 Docker | Unraid Docker Compose Manager |

### 存储抽象层设计

通过环境变量 `OMNIVAULT_DB_BACKEND=sqlite|postgres`（或 `DATABASE_URL`）自动切换底层实现：
- **`MetadataRepository`**：基于 SQLAlchemy 2.0 Async，SQLite (`aiosqlite`) 与 PostgreSQL (`asyncpg`) 共享 ORM 模型与 Alembic 迁移。
- **`SearchIndexProvider`**：抽象 `upsert_embedding()`、`hybrid_search()`、`delete_by_file()`，分别由 `SqliteVecSearchProvider` 和 `PgVectorSearchProvider` 实现。
- **`JobQueueProvider`**：抽象 `enqueue()`、`claim_next()`、`heartbeat()`、`ack()`、`fail()`，免去引入 Redis/RabbitMQ 的运维负担。

### Unraid 专属挂载与权限规范

- **用户权限**：支持 `PUID=99`、`PGID=100`（Unraid 默认 `nobody:users`），`UMASK=022`，确保整理生成的文件权限与 SMB 共享完全一致。
- **I/O 路径分离**：
  - `/config`（含数据库、缩略图、日志）→ 挂载至 `/mnt/cache/appdata/omnivault`（纯 NVMe，绕过 FUSE）。
  - `/data/<share>` → 挂载至 `/mnt/user/<share>`，**只读分析阶段用 `:ro`**，启用整理功能后再切换为 `:rw`。
- **硬件加速（可选）**：映射 `/dev/dri:/dev/dri`，视频抽帧与缩略图生成可调用 Intel QuickSync 核显，大幅降低 NAS CPU 占用。

---

## 4. 核心子系统设计

### 4.1 磁盘感知与增量扫描器（Scanner & Watcher）

1. **高效增量遍历**：
   - 使用 `os.scandir` 递归遍历，避免重复 `stat` 系统调用。
   - 对比 `(device_id, inode, size, mtime_ns)`：未变化文件直接跳过，不触发内容读取。
   - 支持检测文件移动/重命名（相同 `inode` 或相同内容哈希），保留已有 AI 识别结果与标签，避免重复消耗算力。
2. **两阶段哈希策略（Two-Stage Hashing）**：
   - 阶段一（Fast Hash）：读取文件头 64KB + 中间 64KB + 尾 64KB + 文件大小，计算 `xxHash64`（毫秒级，极低磁盘读取）。
   - 阶段二（Full Hash）：仅当多个文件 `size + fast_hash` 碰撞时，才触发全文件 `xxHash64`/`BLAKE3` 校验，用于精确去重。
3. **过滤与休眠保护**：
   - 内置默认忽略规则（`.DS_Store`、`@eaDir`、`Thumbs.db`、`.git/`、`node_modules/` 等）+ 用户自定义 `.omnivaultignore`。
   - **Array 阵列目录**：仅按计划任务窗口（Cron）扫描。
   - **Inbox / 活跃目录**：可选开启 `watchdog/inotify` 事件监听，新增文件防抖（Debounce 5~10 秒等待写入完成）后自动入队。

---

### 4.2 全类型多模态预处理管线（All-Type Preprocessing Pipeline）

按 MIME + Magic Bytes 将文件路由到对应处理器，统一产出结构化元数据、文本摘要、媒体代理（缩略图/关键帧）并送入 AI 管线：

| 文件大类 | 覆盖格式示例 | NAS 本地预处理 | AI 识别能力 | 产出内容 |
| :--- | :--- | :--- | :--- | :--- |
| **图片** | JPG, PNG, WebP, HEIC, GIF, RAW (CR3/ARW/DNG), PSD | 提取 EXIF/GPS/拍摄参数；计算 `pHash`/`dHash`；生成长边 ≤ 1024px WebP 代理图 | VLM 描述 + 场景/物体/文字 OCR + 语义标签；Embedding 向量化 | 画面描述、OCR 文本、结构化标签、地理/时间索引、视觉相似指纹 |
| **视频** | MP4, MKV, MOV, AVI, WebM, TS | `ffprobe` 提取时长/编码/分辨率；`ffmpeg` 按场景切换抽关键帧（上限 N 帧拼图或分帧）；提取 16kHz 音频轨 | 关键帧走 VLM 识别画面；音频轨走 ASR 转写；LLM 融合生成视频摘要与章节标签 | 视频梗概、关键画面描述、语音字幕全文、代表封面帧 |
| **音频** | MP3, FLAC, WAV, M4A, OGG, AAC | `ffprobe`/Mutagen 提取 ID3 标签、时长、码率；长音频按静音/时长切片 | 语音类走 ASR 转写 + LLM 摘要；音乐类结合元数据分类 | 转写全文、内容摘要、语音/音乐/播客分类标签 |
| **文档与电子书** | PDF, DOCX, XLSX, PPTX, EPUB, MOBI, AZW3, MD, TXT, CSV | 本地解析文本与目录（PyMuPDF / python-docx / openpyxl / ebooklib）；**扫描件 PDF / 含图页面**渲染为图片 | 纯文本直接分块 + LLM 摘要 + Embedding；扫描页走 VLM OCR 理解 | 文档摘要、核心实体（合同/发票/书籍作者/年份）、全文分段向量 |
| **代码与配置** | PY, TS, GO, RS, JSON, YAML, SQL, SH, Dockerfile | 识别编程语言、提取 README/注释/项目结构（限制单文件扫描大小） | LLM 识别项目用途与技术栈；Embedding 索引 | 项目归属、语言栈、功能摘要 |
| **压缩包与镜像** | ZIP, TAR, GZ, 7Z, RAR, ISO | **仅读取目录清单（不解压落盘）**，统计内部文件类型与大小 | 基于清单与文件名由 LLM 推断归档内容（如“2024 备份照片”、“软件安装包”） | 内部文件清单、内容分类、冗余/已解压提示 |
| **杂项与二进制** | DMG, EXE, PKG, APK, 未知二进制 | 提取文件名、大小、时间、路径上下文、哈希 | 基于命名与路径上下文做轻量规则/LLM 归类（安装包、缓存、游戏镜像等） | 分类标签、陈旧大文件清理建议 |

---

### 4.3 异步任务编排引擎（Task Orchestrator）

- **多级队列优先级**：
  1. `CRITICAL`：用户交互操作（立即分析单文件、执行整理计划）
  2. `HIGH`：Inbox 实时落盘文件
  3. `NORMAL`：增量扫描新增文件
  4. `LOW`：全盘历史回填、视频深度抽帧/ASR
- **断点续传与幂等**：单文件处理拆分为 `SCAN → EXTRACT → AI_ANALYZE → EMBED` 四个状态阶段，任何阶段失败均可独立重试，不重复执行已完成步骤。
- **限流与成本控制**：
  - 按 Provider 独立配置最大并发数（如 DGX Spark 并发 4，云端 API 并发 2）。
  - 支持配置每日/每月云端 API Token/费用上限，超限自动降级或暂停云端队列。
  - 支持“静默时段”控制（如仅在 01:00–07:00 执行高负载视频/全盘索引）。

---

### 4.4 AI 适配与隐私路由层（AI Gateway & Privacy Router）

- **Provider 配置**：支持同时配置多个 Provider（如 `dgx-spark-local`、`openai`、`gemini`、`openrouter`、`dashscope`），每个 Provider 声明其提供的模型与能力（`vlm` / `llm` / `embedding` / `asr`）。
- **目录级隐私策略（Privacy Zones）**：
  - `local_only`：强制仅路由至本地 DGX Spark（适用于家庭照片、证件、财务、私密文档），若本地不可用则任务挂起等待，**绝不外发**。
  - `local_preferred`：优先走 DGX Spark，不可用或队列积压时允许回退至云端。
  - `cloud_preferred`：复杂长文档总结、高精度规划可优先走云端旗舰模型。
- **统一结构化输出**：通过 JSON Schema / Structured Outputs 约束 VLM/LLM 返回统一格式（`summary`, `tags[]`, `category`, `suggested_name`, `confidence`, `ocr_text`），降低解析错误率。

---

### 4.5 磁盘分析与去重引擎（Disk Analytics & Deduplication）

- **空间透视**：基于数据库聚合生成实时 Treemap / Sunburst 目录空间分布（无需再次扫盘），支持按文件大类、冷热时间（如 1 年未访问的大文件）、增长趋势筛选。
- **三层去重体系**：
  1. **精确重复（Exact Duplicate）**：全量哈希完全一致 → 支持保留最优副本（按目录优先级/命名规范），其余转为 **Hardlink（零空间占用且保留路径）** 或移入隔离区。
  2. **视觉相似（Visual Similar）**：基于 `pHash/dHash` + 图片 Embedding 聚类连拍照片、不同分辨率缩放图、加水印图 → UI 并排对比，辅助用户挑出最清晰版本。
  3. **语义重复（Semantic Duplicate）**：识别不同版本但内容高度重合的文档（如 `简历_v1.pdf` vs `简历_最终版.docx`）。

---

### 4.6 安全文件整理引擎（Safe Organizer Engine）

整理任务采用类似 Terraform 的严格状态机：

```mermaid
stateDiagram-v2
    [*] --> DRAFT: 规则引擎 / AI 生成建议
    DRAFT --> PLANNED: 冲突检测 & 路径校验
    PLANNED --> APPROVED: 用户在 UI 审查 Diff 并确认
    PLANNED --> CANCELLED: 用户放弃
    APPROVED --> EXECUTING: 逐条前置校验 (mtime/size/hash)
    EXECUTING --> COMPLETED: 全部成功 & 写入 Undo Journal
    EXECUTING --> PARTIAL_FAILED: 部分失败 (记录断点)
    COMPLETED --> ROLLED_BACK: 用户触发一键回滚
    PARTIAL_FAILED --> ROLLED_BACK: 回滚已执行部分
```

- **支持的整理动作**：
  - `MOVE` / `RENAME`（支持按 AI 分类 + EXIF 日期 + 自定义模板重命名，如 `Photos/{year}/{year}-{month}_{location}_{ai_title}.{ext}`）
  - `QUARANTINE`（移入 `.omnivault_quarantine/<plan_id>/`，保留原相对路径，延迟清理）
  - `HARDLINK_DEDUP`（同文件系统/同 Unraid Share 内安全硬链接替换）
  - `TAG_ONLY`（仅在 OmniVault 内打虚拟标签与虚拟目录，不动物理文件）
- **Unraid 跨 Share 移动注意**：同 Share 内移动走原子 `os.rename()`；跨 Share 移动走“复制 → 哈希校验 → 更新索引 → 源文件移入隔离区/删除”，防止断电或空间不足导致数据损坏。

---

## 5. 数据模型与混合检索设计

### 核心表结构概览

| 表名 | 用途 | 关键字段 |
| :--- | :--- | :--- |
| `watched_roots` | 纳入管理的根目录 | `id`, `name`, `path`, `access_mode(ro/rw)`, `privacy_policy`, `scan_cron`, `watch_enabled` |
| `files` | 文件主表 | `id`, `root_id`, `rel_path`, `parent_dir`, `filename`, `ext`, `mime_type`, `category`, `size`, `inode`, `mtime_ns`, `fast_hash`, `full_hash`, `phash`, `status`, `is_deleted` |
| `file_analyses` | AI 多模态识别结果 | `file_id`, `summary`, `ocr_text`, `transcript`, `exif_json`, `ai_category`, `suggested_name`, `model_used`, `analyzed_at` |
| `file_chunks` | 文档/字幕分段 + 向量 | `id`, `file_id`, `chunk_index`, `content`, `embedding`, `meta_json` |
| `tags` / `file_tags` | 标签体系（AI/用户） | `tag_id`, `name`, `source(ai/user/rule)`, `confidence` |
| `duplicate_groups` | 重复/相似文件簇 | `group_id`, `dup_type(exact/visual/semantic)`, `member_count`, `reclaimable_bytes` |
| `jobs` | 持久化任务队列 | `id`, `job_type`, `file_id`, `priority`, `status`, `attempts`, `max_attempts`, `run_after`, `last_error` |
| `ai_providers` | AI 服务配置 | `id`, `name`, `base_url`, `api_key_enc`, `capabilities`, `is_local`, `max_concurrency`, `enabled` |
| `organize_plans` | 整理计划主表 | `id`, `title`, `trigger_type`, `status`, `total_actions`, `created_at`, `executed_at` |
| `organize_actions` | 整理动作明细 & 回滚日志 | `id`, `plan_id`, `action_type`, `src_path`, `dst_path`, `expected_size`, `expected_mtime`, `status`, `undo_payload` |

### 混合检索策略（Hybrid Search）

用户搜索（例如：“去年去日本拍的蓝色海边照片” 或 “2025 年租房合同 PDF”）时并行执行三路召回，通过 **RRF（Reciprocal Rank Fusion）** 融合排序：
1. **结构化过滤**：文件类型、目录、时间范围、大小、标签、EXIF 地点。
2. **全文检索（Lexical）**：命中文件名、路径、OCR 文本、语音字幕、AI 摘要（SQLite FTS5 / PG `pg_trgm`）。
3. **语义向量检索（Vector）**：Query 向量化后检索 `file_chunks`（`sqlite-vec` / `pgvector` HNSW）。

---

## 6. Nvidia DGX Spark 定制化部署架构（ModelScope 魔搭版）

针对 **Nvidia DGX Spark（GB10 Grace Blackwell，ARM64 架构，128GB 统一内存）**，仓库在 `deploy/dgx-spark/` 下提供完整的全新一键编排方案。

### 6.1 硬件与内存规划（128GB Unified Memory）

DGX Spark 具备 128GB 统一内存（约 273 GB/s 带宽）。对于 NAS 批量多模态索引场景，**同时常驻 VLM + Embedding + ASR** 比单跑一个超大稠密模型更高效、吞吐更高：

| 服务模块 | 推荐默认模型（魔搭 ModelScope ID） | 内存/显存预算 | 推理引擎（ARM64） | 说明 |
| :--- | :--- | :--- | :--- | :--- |
| **VLM + LLM** | `Qwen/Qwen2.5-VL-32B-Instruct-AWQ`（均衡推荐）<br>或 `Qwen/Qwen2.5-VL-7B-Instruct`（极速批处理）<br>或 `Qwen/Qwen2.5-VL-72B-Instruct-AWQ`（高精度） | ~45–65 GB<br>(`--gpu-memory-utilization 0.55`) | `vLLM` (NGC ARM64 镜像) | 一模型同时承担图文理解、OCR、文档摘要与整理规划 |
| **Embedding** | `BAAI/bge-m3` 或 `Qwen/Qwen3-Embedding-8B` | ~6–16 GB | `vLLM` / `Infinity` | 中英多语言检索效果极佳，支持长文本 |
| **ASR（语音）** | `Systran/faster-whisper-large-v3`（魔搭镜像）或 `iic/SenseVoiceSmall` | ~4–8 GB | `speaches` / FastAPI ASR 容器 | OpenAI `/v1/audio/transcriptions` 兼容 |
| **API 网关** | Caddy（或可选 LiteLLM Proxy） | < 0.5 GB | `caddy:2-alpine` (ARM64) | 统一单端口暴露 + Bearer API Key 鉴权 + 路由分发 + 健康检查 |
| **系统与 KV 预留** | DGX OS + 文件缓存 + CUDA 缓冲 | ~35–50 GB | — | 避免统一内存 OOM 或触发 Swap 降速 |

> 所有模型 ID 与内存比例均通过 `.env` 配置，可随魔搭平台新模型（如 Qwen3-VL 等）随时切换。

### 6.2 魔搭社区（ModelScope）模型下载策略

为避免容器启动时在黑盒里缓慢拉取模型或失败，采用 **“独立预下载 + 本地卷只读挂载”** 方案：
1. 提供 `scripts/download-models.sh`：
   - 使用官方 `modelscope` CLI（`pip install modelscope` 或专用下载容器）执行断点续传下载：
     ```bash
     modelscope download --model <MODELSCOPE_REPO_ID> --local_dir ${MODEL_DIR}/<local_name>
     ```
   - 支持配置 `MODELSCOPE_API_TOKEN`（用于受限模型）与并发下载参数。
2. 推理容器直接挂载 `${MODEL_DIR}:/models:ro`，启动时离线加载 `/models/<local_name>`，秒级拉起且不受外网波动影响；同时也支持开启 `VLLM_USE_MODELSCOPE=True` 作为按需下载备选。

### 6.3 脚本与文件组成（`deploy/dgx-spark/`）

```text
deploy/dgx-spark/
├── .env.example              # 模型选型(魔搭ID)、内存占比、端口、API Key、下载目录
├── preflight.sh              # 硬件/环境自检 (aarch64, CUDA, NVIDIA Container Toolkit, 内存)
├── download-models.sh        # 从魔搭社区(ModelScope)批量/按需下载模型到本地缓存
├── docker-compose.yml        # 支持 --profile vlm / embed / asr / all 灵活启停
├── gateway/
│   └── Caddyfile             # 统一入口：/v1/chat/completions -> vlm, /v1/embeddings -> embed, /v1/audio/* -> asr
├── setup.sh                  # 一键交互式部署入口（串联 preflight -> download -> compose up -> benchmark）
└── benchmark.sh              # 端到端冒烟与吞吐测试（图文/向量/音频 + 模拟 NAS 并发请求）
```

---

## 7. 技术栈与仓库结构规划

### 技术栈选型

- **后端（NAS 端）**：Python 3.12 + **FastAPI** + **SQLAlchemy 2.0 (Async)** + **Alembic** + `uv` 包管理
- **媒体与文档处理**：`ffmpeg` / `ffprobe`、`Pillow` + `pillow-heif` + `rawpy`、`imagehash`、`PyMuPDF`、`python-docx`、`openpyxl`、`ebooklib`、`xxhash`
- **前端 Web UI**：**React 19 + Vite + TypeScript + Tailwind CSS + TanStack Query**（生产环境构建为静态文件直接由 FastAPI 托管，减少容器数量）
- **实时通信**：Server-Sent Events (SSE) 推送扫描进度、队列状态、整理执行日志

### 仓库目录规划

```text
OmniVault/
├── docs/
│   └── ARCHITECTURE.md          # 本文档
├── backend/                     # NAS 端核心服务 (FastAPI + Worker)
│   ├── app/
│   │   ├── api/                 # REST & SSE 路由
│   │   ├── core/                # 配置、日志、安全
│   │   ├── db/                  # SQLAlchemy 模型 + SQLite/PG 双后端适配
│   │   ├── scanner/             # 增量扫描器、两阶段哈希、Watcher
│   │   ├── pipeline/            # 全类型预处理（图/视/音/文档/压缩包）
│   │   ├── ai/                  # OpenAI 兼容客户端、隐私路由、Prompt/Schema
│   │   ├── queue/               # 持久化任务队列与 Worker 调度
│   │   ├── analytics/           # 空间透视、三层去重
│   │   └── organizer/           # Plan / Preview / Apply / Undo 引擎
│   ├── alembic/                 # 数据库迁移
│   ├── tests/                   # 单元测试与集成测试
│   └── pyproject.toml
├── frontend/                    # Web UI (React + Vite + Tailwind)
├── deploy/
│   ├── dgx-spark/               # Nvidia DGX Spark 魔搭版部署脚本与编排
│   └── unraid/
│       ├── docker-compose.lite.yml      # 形态 A：单容器 SQLite 版
│       ├── docker-compose.standard.yml  # 形态 B：标准 PostgreSQL + pgvector 版
│       └── omnivault.xml                # Unraid Community Applications 模板
├── Dockerfile                   # 多阶段构建（前端静态构建 + Python 后端 + ffmpeg）
└── README.md
```

---

## 8. 分阶段实施路线图（面向 Unraid + DGX 实测）

### Phase 1：基础骨架 + DGX Spark 魔搭部署 + 只读多模态检索 MVP
- 完成 `deploy/dgx-spark/` 全部脚本，在你的 DGX Spark 上通过魔搭平台下载模型并跑通 `VLM + Embedding + Gateway`。
- 搭建 OmniVault 后端骨架，实现 **Lite (SQLite)** 与 **Standard (PostgreSQL/pgvector)** 双形态存储抽象与 Docker 镜像。
- 实现增量扫描器（`:ro` 只读挂载 Unraid 测试目录）+ 图片/文档多模态预处理与索引 + Web 端基础空间统计与自然语言语义检索。

### Phase 2：全类型补齐 + 混合云路由 + 智能去重
- 补齐视频关键帧/QSV 抽帧、音频/视频 ASR（接入 DGX Whisper/SenseVoice）、电子书、压缩包清单、代码文件处理管线。
- 完善多 AI Provider 管理、目录级隐私路由（`local_only` 强制保护）与云端 Token 预算控制。
- 上线三层去重（精确重复 + 视觉相似聚类 + 语义相似）与磁盘空间深度分析面板。

### Phase 3：安全整理引擎 + 自动化工作流
- 实现 Organizer Engine 完整状态机（`Plan → Diff Preview → Approve → Execute → Undo`），开放 Unraid `:rw` 挂载测试。
- 支持 AI 智能重命名、目录归类建议、重复文件 Hardlink/隔离区处理、Inbox 目录自动整理。
- 完善 Unraid CA 模板与完整运维文档。
