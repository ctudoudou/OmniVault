import React from "react";
import { Card, Descriptions, Drawer, Empty, Image, Space, Tag, Typography } from "antd";
import {
  FileTextOutlined,
  RobotOutlined,
  TagsOutlined,
} from "@ant-design/icons";
import { FileDetail, formatBytes } from "../api";

const { Paragraph, Text } = Typography;

export const CATEGORY_META: Record<string, { label: string; color: string }> = {
  image: { label: "图片", color: "cyan" },
  video: { label: "视频", color: "purple" },
  audio: { label: "音频", color: "magenta" },
  document: { label: "文档", color: "blue" },
  ebook: { label: "电子书", color: "gold" },
  code: { label: "代码", color: "green" },
  archive: { label: "压缩包", color: "orange" },
  other: { label: "其他", color: "default" },
};

interface Props {
  file: FileDetail | null;
  onClose: () => void;
}

export const FileDetailDrawer: React.FC<Props> = ({ file, onClose }) => {
  const cat = file ? CATEGORY_META[file.category] || CATEGORY_META.other : CATEGORY_META.other;

  return (
    <Drawer
      open={Boolean(file)}
      onClose={onClose}
      width={540}
      title={
        file ? (
          <Space direction="vertical" size={2} style={{ width: "100%" }}>
            <Text strong ellipsis style={{ fontSize: 16 }}>
              {file.filename}
            </Text>
            <Text type="secondary" copyable style={{ fontSize: 12 }}>
              {file.rel_path}
            </Text>
          </Space>
        ) : null
      }
    >
      {file && (
        <Space direction="vertical" size="middle" style={{ width: "100%" }}>
          {file.has_thumb && (
            <div
              style={{
                borderRadius: 10,
                overflow: "hidden",
                textAlign: "center",
                background: "rgba(15, 23, 42, 0.5)",
                padding: 8,
              }}
            >
              <Image
                src={`/api/files/${file.id}/thumb`}
                alt={file.filename}
                style={{ maxHeight: 280, objectFit: "contain", borderRadius: 6 }}
              />
            </div>
          )}

          <Descriptions bordered size="small" column={2}>
            <Descriptions.Item label="文件类型">
              <Tag color={cat.color}>{cat.label}</Tag>
            </Descriptions.Item>
            <Descriptions.Item label="大小">{formatBytes(file.size)}</Descriptions.Item>
            <Descriptions.Item label="索引状态">
              <Tag color={file.status === "embedded" || file.status === "analyzed" ? "success" : "processing"}>
                {file.status}
              </Tag>
            </Descriptions.Item>
            <Descriptions.Item label="MIME">
              <Text code style={{ fontSize: 11 }}>
                {file.mime_type}
              </Text>
            </Descriptions.Item>
            {file.analysis?.ai_category && (
              <Descriptions.Item label="AI 分类" span={2}>
                <Tag color="geekblue">{file.analysis.ai_category}</Tag>
              </Descriptions.Item>
            )}
            {file.analysis?.suggested_name && (
              <Descriptions.Item label="建议命名" span={2}>
                <Text copyable code>
                  {file.analysis.suggested_name}
                </Text>
              </Descriptions.Item>
            )}
            {file.analysis?.model_used && (
              <Descriptions.Item label="识别模型" span={2}>
                <Text type="secondary">{file.analysis.model_used}</Text>
              </Descriptions.Item>
            )}
          </Descriptions>

          {file.tags.length > 0 && (
            <Card size="small" title={<Space><TagsOutlined />智能标签</Space>}>
              <Space size={[6, 8]} wrap>
                {file.tags.map((t) => (
                  <Tag key={t} color="indigo">
                    #{t}
                  </Tag>
                ))}
              </Space>
            </Card>
          )}

          {file.analysis?.summary ? (
            <Card size="small" title={<Space><RobotOutlined />AI 多模态摘要</Space>}>
              <Paragraph style={{ marginBottom: 0 }}>{file.analysis.summary}</Paragraph>
            </Card>
          ) : (
            <Card size="small">
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="尚未生成 AI 摘要（等待后台队列或配置 AI 节点）" />
            </Card>
          )}

          {file.analysis?.ocr_text && (
            <Card size="small" title={<Space><FileTextOutlined />OCR 识别文字</Space>}>
              <Paragraph copyable style={{ whiteSpace: "pre-wrap", marginBottom: 0, fontSize: 13 }}>
                {file.analysis.ocr_text}
              </Paragraph>
            </Card>
          )}

          {file.analysis?.extracted_text && (
            <Card size="small" title="提取文本 / 归档清单预览">
              <Paragraph
                style={{
                  whiteSpace: "pre-wrap",
                  marginBottom: 0,
                  fontSize: 12,
                  maxHeight: 220,
                  overflowY: "auto",
                  fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
                }}
              >
                {file.analysis.extracted_text}
              </Paragraph>
            </Card>
          )}

          {file.last_error && (
            <Card size="small" title="最近错误">
              <Text type="danger">{file.last_error}</Text>
            </Card>
          )}
        </Space>
      )}
    </Drawer>
  );
};
