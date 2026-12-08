import React from "react";
import { Empty, Tooltip } from "antd";
import {
  ArrowRightOutlined,
  HddOutlined,
  LockOutlined,
} from "@ant-design/icons";
import { OverviewData, formatBytes } from "../api";
import { CATEGORY_STYLE } from "../components/FileDetailDrawer";

interface Props {
  overview: OverviewData | null;
  onSelectFile: (fileId: number) => void;
  onNavigate: (tab: "search" | "roots" | "duplicates" | "providers") => void;
}

export const DashboardPage: React.FC<Props> = ({ overview, onSelectFile, onNavigate }) => {
  const totalFiles = overview?.total_files || 0;
  const totalBytes = overview?.total_bytes || 0;
  const analyzedCount =
    (overview?.by_status?.analyzed || 0) + (overview?.by_status?.embedded || 0);
  const queuedCount = overview?.jobs?.queued || 0;
  const categories = overview?.by_category || [];

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 24 }}>
      {/* Hero Headline */}
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end", flexWrap: "wrap", gap: 12 }}>
        <div>
          <h1
            style={{
              margin: 0,
              fontSize: 28,
              fontWeight: 700,
              letterSpacing: "-0.03em",
              lineHeight: 1.2,
            }}
          >
            存储概览
          </h1>
          <p style={{ margin: "6px 0 0", fontSize: 14, color: "var(--ov-text-secondary)" }}>
            实时掌握 Unraid 空间分布、多模态识别进度与大文件占比
          </p>
        </div>
      </div>

      {/* 4 Clean Apple-style Metric Tiles */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))",
          gap: 16,
        }}
      >
        {[
          { label: "已索引文件", value: totalFiles.toLocaleString(), sub: "全部纳入管理目录" },
          { label: "已分析空间", value: formatBytes(totalBytes), sub: "当前只读安全模式" },
          {
            label: "AI 多模态识别",
            value: analyzedCount.toLocaleString(),
            sub: totalFiles > 0 ? `覆盖率 ${Math.round((analyzedCount / totalFiles) * 100)}%` : "等待扫描",
          },
          {
            label: "队列待处理",
            value: queuedCount.toLocaleString(),
            sub: queuedCount > 0 ? "DGX Spark 后台处理中" : "全部已完成",
          },
        ].map((m) => (
          <div key={m.label} className="ov-card" style={{ padding: "20px 22px" }}>
            <div style={{ fontSize: 13, color: "var(--ov-text-secondary)", fontWeight: 500 }}>
              {m.label}
            </div>
            <div
              className="ov-tabular"
              style={{
                fontSize: 30,
                fontWeight: 700,
                letterSpacing: "-0.03em",
                marginTop: 6,
                lineHeight: 1.15,
              }}
            >
              {m.value}
            </div>
            <div style={{ fontSize: 12, color: "var(--ov-text-tertiary)", marginTop: 6 }}>
              {m.sub}
            </div>
          </div>
        ))}
      </div>

      {/* macOS System Settings–style Segmented Storage Bar */}
      <div className="ov-card" style={{ padding: "22px 24px" }}>
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "baseline",
            marginBottom: 14,
          }}
        >
          <span style={{ fontSize: 16, fontWeight: 600, letterSpacing: "-0.015em" }}>
            按文件类型空间分布
          </span>
          <span className="ov-tabular" style={{ fontSize: 13, color: "var(--ov-text-secondary)" }}>
            共 {formatBytes(totalBytes)}
          </span>
        </div>

        {categories.length > 0 && totalBytes > 0 ? (
          <>
            <div
              style={{
                display: "flex",
                height: 16,
                borderRadius: 999,
                overflow: "hidden",
                background: "var(--ov-surface-2)",
                gap: 2,
              }}
            >
              {categories.map((c) => {
                const pct = Math.max(1.2, (c.bytes / totalBytes) * 100);
                const meta = CATEGORY_STYLE[c.category] || CATEGORY_STYLE.other;
                return (
                  <Tooltip
                    key={c.category}
                    title={`${meta.label}: ${formatBytes(c.bytes)} (${c.count.toLocaleString()} 文件)`}
                  >
                    <div
                      style={{
                        width: `${pct}%`,
                        background: meta.color,
                        height: "100%",
                        transition: "opacity 0.15s ease",
                      }}
                    />
                  </Tooltip>
                );
              })}
            </div>

            <div
              style={{
                display: "flex",
                flexWrap: "wrap",
                gap: "12px 22px",
                marginTop: 16,
              }}
            >
              {categories.map((c) => {
                const meta = CATEGORY_STYLE[c.category] || CATEGORY_STYLE.other;
                return (
                  <div
                    key={c.category}
                    style={{ display: "inline-flex", alignItems: "center", gap: 8, fontSize: 13 }}
                  >
                    <span
                      style={{
                        width: 10,
                        height: 10,
                        borderRadius: "50%",
                        background: meta.color,
                        flexShrink: 0,
                      }}
                    />
                    <span style={{ fontWeight: 500 }}>{meta.label}</span>
                    <span className="ov-tabular" style={{ color: "var(--ov-text-secondary)" }}>
                      {formatBytes(c.bytes)}
                    </span>
                    <span style={{ color: "var(--ov-text-tertiary)", fontSize: 12 }}>
                      ({c.count})
                    </span>
                  </div>
                );
              })}
            </div>
          </>
        ) : (
          <div style={{ padding: "18px 0" }}>
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={
                <span style={{ color: "var(--ov-text-secondary)" }}>
                  尚未扫描文件，前往{" "}
                  <a onClick={() => onNavigate("roots")}>NAS 目录</a> 开始首次增量扫描
                </span>
              }
            />
          </div>
        )}
      </div>

      {/* Bottom 2-Column Split: Largest Files + Mounted Volumes */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(340px, 1fr))",
          gap: 20,
        }}
      >
        {/* Top 10 Largest Files */}
        <div className="ov-card" style={{ overflow: "hidden" }}>
          <div
            style={{
              padding: "18px 20px",
              borderBottom: "1px solid var(--ov-border)",
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
            }}
          >
            <span style={{ fontSize: 15, fontWeight: 600 }}>占用空间最大 Top 10</span>
            <button
              onClick={() => onNavigate("search")}
              style={{
                border: "none",
                background: "transparent",
                color: "var(--ov-accent)",
                fontSize: 13,
                fontWeight: 500,
                cursor: "pointer",
                display: "inline-flex",
                alignItems: "center",
                gap: 4,
              }}
            >
              全部文件 <ArrowRightOutlined style={{ fontSize: 11 }} />
            </button>
          </div>
          {overview && overview.largest_files.length > 0 ? (
            <div>
              {overview.largest_files.map((f) => {
                const meta = CATEGORY_STYLE[f.category] || CATEGORY_STYLE.other;
                return (
                  <div
                    key={f.id}
                    className="ov-list-row clickable"
                    onClick={() => onSelectFile(f.id)}
                  >
                    <div style={{ minWidth: 0, flex: 1, paddingRight: 14 }}>
                      <div
                        style={{
                          fontSize: 13.5,
                          fontWeight: 500,
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {f.filename}
                      </div>
                      <div
                        style={{
                          fontSize: 11.5,
                          color: "var(--ov-text-tertiary)",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {f.rel_path}
                      </div>
                    </div>
                    <div style={{ display: "flex", alignItems: "center", gap: 10, flexShrink: 0 }}>
                      <span
                        style={{
                          fontSize: 11,
                          fontWeight: 600,
                          padding: "2px 8px",
                          borderRadius: 999,
                          color: meta.color,
                          background: meta.bg,
                        }}
                      >
                        {meta.label}
                      </span>
                      <span
                        className="ov-tabular"
                        style={{ fontSize: 13, fontWeight: 600, minWidth: 68, textAlign: "right" }}
                      >
                        {formatBytes(f.size)}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div style={{ padding: 28 }}>
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无大文件记录" />
            </div>
          )}
        </div>

        {/* Mounted Volumes */}
        <div className="ov-card" style={{ overflow: "hidden" }}>
          <div
            style={{
              padding: "18px 20px",
              borderBottom: "1px solid var(--ov-border)",
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
            }}
          >
            <span style={{ fontSize: 15, fontWeight: 600 }}>已接入 NAS 目录</span>
            <button
              onClick={() => onNavigate("roots")}
              style={{
                border: "none",
                background: "transparent",
                color: "var(--ov-accent)",
                fontSize: 13,
                fontWeight: 500,
                cursor: "pointer",
                display: "inline-flex",
                alignItems: "center",
                gap: 4,
              }}
            >
              管理目录 <ArrowRightOutlined style={{ fontSize: 11 }} />
            </button>
          </div>
          {overview && overview.by_root.length > 0 ? (
            <div>
              {overview.by_root.map((r) => (
                <div key={r.root_id} className="ov-list-row">
                  <div style={{ display: "flex", alignItems: "center", gap: 12, minWidth: 0 }}>
                    <div
                      style={{
                        width: 36,
                        height: 36,
                        borderRadius: 10,
                        background: "var(--ov-accent-soft)",
                        color: "var(--ov-accent)",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        fontSize: 16,
                        flexShrink: 0,
                      }}
                    >
                      <HddOutlined />
                    </div>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontSize: 14, fontWeight: 600 }}>{r.name}</div>
                      <div
                        style={{
                          fontSize: 12,
                          color: "var(--ov-text-tertiary)",
                          fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
                        }}
                      >
                        {r.path}
                      </div>
                    </div>
                  </div>
                  <div style={{ textAlign: "right", flexShrink: 0 }}>
                    <div className="ov-tabular" style={{ fontSize: 13, fontWeight: 600 }}>
                      {formatBytes(r.bytes)}
                    </div>
                    <div
                      style={{
                        fontSize: 11,
                        color: "#10b981",
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 4,
                      }}
                    >
                      <LockOutlined style={{ fontSize: 10 }} /> {r.privacy_policy}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div style={{ padding: 28 }}>
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="尚未配置目录" />
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
