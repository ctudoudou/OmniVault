# OmniVault — Unraid 双形态部署指南

OmniVault 在 Unraid 上提供两种部署形态，按数据规模与习惯二选一即可：

## 形态 A：轻量单容器版（Lite Mode · SQLite）

适合个人 NAS、10 万~30 万文件规模、零额外依赖：

```bash
cd deploy/unraid
docker compose -f docker-compose.lite.yml up -d --build
```

或者将 `omnivault.xml` 复制到 Unraid 的 `/boot/config/plugins/dockerMan/templates-user/`，在 Unraid Web UI → Docker → Add Container 中直接选择 `OmniVault`。

## 形态 B：标准编排版（Standard Mode · PostgreSQL 17 + pgvector）

适合 50 万+ 海量文件与高并发索引，推荐使用 Unraid **Docker Compose Manager** 插件：

```bash
cd deploy/unraid
docker compose -f docker-compose.standard.yml up -d --build
```

## Unraid 最佳实践提示

1. **`/config` 务必放在 NVMe Cache**（如 `/mnt/cache/appdata/omnivault`），不要放在 `/mnt/user/appdata`，可避免 FUSE 性能损耗与唤醒机械硬盘。
2. **默认使用 `:ro` 只读挂载**：分析、多模态打标、语义检索、重复检测全部在只读模式下即可完成，零数据风险。
3. **接入 DGX Spark**：启动后访问 `http://<UNRAID_IP>:8780`，进入 **AI 算力节点** 页面填入 DGX Spark 的 `Base URL`（`http://<DGX_IP>:8080/v1`）与 `API Key`，点击「测试连通性」即可开始多模态索引。
