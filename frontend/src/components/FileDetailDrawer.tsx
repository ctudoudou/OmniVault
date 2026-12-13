import React, { useState } from "react";
import { Button, Drawer, Image, Space, Tooltip, Typography, message } from "antd";
import {
  CheckCircleFilled,
  CopyOutlined,
  FileTextOutlined,
  ReloadOutlined,
  RobotOutlined,
  TagsOutlined,
} from "@ant-design/icons";
import { api, FileDetail, formatBytes } from "../api";

const { Paragraph, Text } = Typography;

export const CATEGORY_STYLE: Record<
  string,
  { label: string; color: string; bg: string }
> = {
  image: { label: "图片", color: "#0ea5e9", bg: "rgba(14, 165, 233, 0.12)" },
  video: { label: "视频", color: "#8b5cf6", bg: "rgba(139, 92, 246, 0.12)" },
  audio: { label: "音频", color: "#ec4899", bg: "rgba(236, 72, 153, 0.12)" },
  document: { label: "文档", color: "#0071e3", bg: "rgba(0, 113, 227, 0.12)" },
  ebook: { label: "电子书", color: "#f59e0b", bg: "rgba(245, 158, 11, 0.12)" },
  code: { label: "代码", color: "#10b981", bg: "rgba(16, 185, 129, 0.12)" },
  archive: { label: "压缩包", color: "#f97316", bg: "rgba(249, 115, 22, 0.12)" },
  other: { label: "其他", color: "#86868b", bg: "rgba(134, 134, 139, 0.14)" },
};

interface Props {
  file: FileDetail | null;
  onClose: () => void;
  onRefresh?: (fileId: number) => void;
}

export const FileDetailDrawer: React.FC<Props> = ({ file, onClose, onRefresh }) => {
  const [reanalyzing, setReanalyzing] = useState(false);
  const cat = file ? CATEGORY_STYLE[file.category] || CATEGORY_STYLE.other : CATEGORY_STYLE.other;

  const handleReanalyze = async () => {
    if (!file) return;
    setReanalyzing(true);
    try {
      await api.reanalyzeFile(file.id);
      message.success("已加入重新分析队列，稍后自动更新结果");
      onRefresh?.(file.id);
    } catch (err) {
      message.error(`重新分析失败: ${(err as Error).message}`);
    } finally {
      setReanalyzing(false);
    }
  };

  return (
    <Drawer
      open={Boolean(file)}
      onClose={onClose}
      width={520}
      styles={{
        header: { borderBottom: "1px solid var(--ov-border)", padding: "18px 24px" },
        body: { padding: 24, background: "var(--ov-bg)" },
      }}
      title={
        file ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
            <span style={{ fontSize: 16, fontWeight: 600, letterSpacing: "-0.015em" }}>
              {file.filename}
            </span>
            <Text type="secondary" copyable={{ icon: <CopyOutlined /> }} style={{ fontSize: 12 }}>
              {file.rel_path}
            </Text>
          </div>
        ) : null
      }
    >
      {file && (
        <Space direction="vertical" size={18} style={{ width: "100%" }}>
          {/* Quick Look Hero Preview */}
          {file.has_thumb && (
            <div
              className="ov-card"
              style={{
                padding: 10,
                display: "flex",
                justifyContent: "center",
                alignItems: "center",
                overflow: "hidden",
              }}
            >
              <Image
                src={`/api/files/${file.id}/thumb`}
                alt={file.filename}
                style={{ maxHeight: 280, objectFit: "contain", borderRadius: 12 }}
              />
            </div>
          )}

          {/* AI Summary Callout */}
          <div className="ov-card" style={{ padding: 18 }}>
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                marginBottom: 10,
              }}
            >
              <span
                style={{
                  fontSize: 13,
                  fontWeight: 600,
                  color: "var(--ov-accent)",
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 6,
                }}
              >
                <RobotOutlined /> AI 多模态理解
              </span>
              <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                {file.analysis?.model_used && (
                  <span style={{ fontSize: 11, color: "var(--ov-text-tertiary)" }}>
                    {file.analysis.model_used}
                  </span>
                )}
                <Button
                  size="small"
                  type="text"
                  icon={<ReloadOutlined />}
                  loading={reanalyzing}
                  onClick={handleReanalyze}
                  style={{ fontSize: 12, padding: "0 6px" }}
                >
                  重新分析
                </Button>
              </span>
            </div>
            {file.analysis?.summary ? (
              <Paragraph style={{ marginBottom: 0, fontSize: 14, lineHeight: 1.65 }}>
                {file.analysis.summary}
              </Paragraph>
            ) : (
              <Text type="secondary" style={{ fontSize: 13 }}>
                尚未生成 AI 摘要，文件正在队列中等待多模态分析。
              </Text>
            )}

            {file.tags.length > 0 && (
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 14 }}>
                {file.tags.map((t) => (
                  <span
                    key={t}
                    style={{
                      fontSize: 12,
                      padding: "3px 10px",
                      borderRadius: 999,
                      background: "var(--ov-accent-soft)",
                      color: "var(--ov-accent)",
                      fontWeight: 500,
                    }}
                  >
                    #{t}
                  </span>
                ))}
              </div>
            )}
          </div>

          {/* Apple-style Key-Value Metadata Inset List */}
          <div className="ov-card" style={{ overflow: "hidden" }}>
            <div className="ov-list-row">
              <span style={{ fontSize: 13, color: "var(--ov-text-secondary)" }}>类型</span>
              <span
                style={{
                  fontSize: 12,
                  fontWeight: 600,
                  padding: "2px 10px",
                  borderRadius: 999,
                  color: cat.color,
                  background: cat.bg,
                }}
              >
                {cat.label}
              </span>
            </div>
            <div className="ov-list-row">
              <span style={{ fontSize: 13, color: "var(--ov-text-secondary)" }}>大小</span>
              <span className="ov-tabular" style={{ fontSize: 13, fontWeight: 500 }}>
                {formatBytes(file.size)}
              </span>
            </div>
            <div className="ov-list-row">
              <span style={{ fontSize: 13, color: "var(--ov-text-secondary)" }}>索引状态</span>
              <span style={{ fontSize: 13, display: "inline-flex", alignItems: "center", gap: 6 }}>
                <CheckCircleFilled
                  style={{
                    color:
                      file.status === "embedded" || file.status === "analyzed"
                        ? "#10b981"
                        : "#f59e0b",
                    fontSize: 12,
                  }}
                />
                {file.status}
              </span>
            </div>
            <div className="ov-list-row">
              <span style={{ fontSize: 13, color: "var(--ov-text-secondary)" }}>MIME</span>
              <Tooltip title={file.mime_type}>
                <Text code style={{ fontSize: 12 }}>
                  {file.mime_type}
                </Text>
              </Tooltip>
            </div>
            {file.analysis?.ai_category && (
              <div className="ov-list-row">
                <span style={{ fontSize: 13, color: "var(--ov-text-secondary)" }}>
                  <TagsOutlined /> AI 建议分类
                </span>
                <span style={{ fontSize: 13, fontWeight: 500 }}>{file.analysis.ai_category}</span>
              </div>
            )}
            {file.analysis?.suggested_name && (
              <div className="ov-list-row">
                <span style={{ fontSize: 13, color: "var(--ov-text-secondary)" }}>建议重命名</span>
                <Text copyable style={{ fontSize: 13, fontWeight: 500 }}>
                  {file.analysis.suggested_name}
                </Text>
              </div>
            )}
          </div>

          {file.analysis?.ocr_text && (
            <div className="ov-card" style={{ padding: 18 }}>
              <div
                style={{
                  fontSize: 13,
                  fontWeight: 600,
                  marginBottom: 8,
                  color: "var(--ov-text-secondary)",
                  display: "flex",
                  alignItems: "center",
                  gap: 6,
                }}
              >
                <FileTextOutlined /> OCR 识别文本
              </div>
              <Paragraph copyable style={{ whiteSpace: "pre-wrap", marginBottom: 0, fontSize: 13 }}>
                {file.analysis.ocr_text}
              </Paragraph>
            </div>
          )}

          {file.analysis?.extracted_text && (
            <div className="ov-card" style={{ padding: 18 }}>
              <div
                style={{
                  fontSize: 13,
                  fontWeight: 600,
                  marginBottom: 8,
                  color: "var(--ov-text-secondary)",
                }}
              >
                内容片段 / 压缩包清单
              </div>
              <pre
                style={{
                  margin: 0,
                  fontSize: 12,
                  lineHeight: 1.55,
                  maxHeight: 220,
                  overflowY: "auto",
                  whiteSpace: "pre-wrap",
                  color: "var(--ov-text-secondary)",
                  fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
                }}
              >
                {file.analysis.extracted_text}
              </pre>
            </div>
          )}

          {file.last_error && (
            <div
              className="ov-card"
              style={{ padding: 14, borderColor: "rgba(239,68,68,0.35)" }}
            >
              <Text type="danger" style={{ fontSize: 12 }}>
                {file.last_error}
              </Text>
            </div>
          )}
        </Space>
      )}
    </Drawer>
  );
};
