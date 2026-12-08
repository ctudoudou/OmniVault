import React, { useEffect, useState } from "react";
import { Card, Col, Empty, Input, Row, Space, Spin, Tag, Typography } from "antd";
import {
  CodeOutlined,
  FileImageOutlined,
  FileOutlined,
  FileTextOutlined,
  FileZipOutlined,
  ReadOutlined,
  SearchOutlined,
  SoundOutlined,
  VideoCameraOutlined,
} from "@ant-design/icons";
import { SearchHit, api, formatBytes } from "../api";
import { CATEGORY_META } from "../components/FileDetailDrawer";

const { Paragraph, Text } = Typography;

const CATEGORY_LIST = [
  { key: "", label: "全部" },
  { key: "image", label: "图片" },
  { key: "video", label: "视频" },
  { key: "audio", label: "音频" },
  { key: "document", label: "文档" },
  { key: "ebook", label: "电子书" },
  { key: "code", label: "代码" },
  { key: "archive", label: "压缩包" },
  { key: "other", label: "其他" },
];

function CategoryPlaceholder({ category }: { category: string }) {
  const style = { fontSize: 38, opacity: 0.55 };
  const icon =
    category === "image" ? <FileImageOutlined style={style} /> :
    category === "video" ? <VideoCameraOutlined style={style} /> :
    category === "audio" ? <SoundOutlined style={style} /> :
    category === "document" ? <FileTextOutlined style={style} /> :
    category === "ebook" ? <ReadOutlined style={style} /> :
    category === "code" ? <CodeOutlined style={style} /> :
    category === "archive" ? <FileZipOutlined style={style} /> :
    <FileOutlined style={style} />;

  return (
    <div
      style={{
        height: 150,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        background: "linear-gradient(135deg, rgba(99,102,241,0.12), rgba(6,182,212,0.08))",
      }}
    >
      {icon}
    </div>
  );
}

interface Props {
  onSelectFile: (fileId: number) => void;
}

export const SearchPage: React.FC<Props> = ({ onSelectFile }) => {
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("");
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [loading, setLoading] = useState(false);

  const runSearch = async (q: string, cat: string) => {
    setLoading(true);
    try {
      const res = await api.search(q, cat);
      setHits(res.items);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    runSearch(query, category);
  }, [category]);

  return (
    <Space direction="vertical" size="middle" style={{ width: "100%" }}>
      <Card bordered={false}>
        <Space direction="vertical" size="middle" style={{ width: "100%" }}>
          <Input.Search
            size="large"
            allowClear
            enterButton={<Space><SearchOutlined />智能检索</Space>}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onSearch={(val) => runSearch(val, category)}
            placeholder="输入自然语言、OCR 文字、文件名或标签（如：海边日落照片 / 2026 合同 / 架构文档）..."
          />
          <Space size={[8, 8]} wrap>
            {CATEGORY_LIST.map((c) => (
              <Tag.CheckableTag
                key={c.key || "all"}
                checked={category === c.key}
                onChange={() => setCategory(c.key)}
                style={{
                  padding: "3px 12px",
                  borderRadius: 999,
                  border: category === c.key ? "1px solid #6366f1" : "1px solid rgba(148,163,184,0.2)",
                }}
              >
                {c.label}
              </Tag.CheckableTag>
            ))}
          </Space>
        </Space>
      </Card>

      <Spin spinning={loading}>
        {hits.length === 0 ? (
          <Card bordered={false}>
            <Empty description="没有找到匹配的文件，尝试更换关键词或先扫描 NAS 目录" />
          </Card>
        ) : (
          <Row gutter={[16, 16]}>
            {hits.map((h) => {
              const meta = CATEGORY_META[h.category] || CATEGORY_META.other;
              return (
                <Col xs={24} sm={12} md={8} xl={6} key={h.file_id}>
                  <Card
                    hoverable
                    bordered={false}
                    className="ov-file-card"
                    onClick={() => onSelectFile(h.file_id)}
                    cover={
                      h.has_thumb ? (
                        <img
                          src={`/api/files/${h.file_id}/thumb`}
                          alt={h.filename}
                          style={{ height: 150, objectFit: "cover" }}
                        />
                      ) : (
                        <CategoryPlaceholder category={h.category} />
                      )
                    }
                    styles={{ body: { padding: 14 } }}
                  >
                    <Space direction="vertical" size={6} style={{ width: "100%" }}>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6 }}>
                        <Text strong ellipsis style={{ flex: 1 }}>
                          {h.filename}
                        </Text>
                        <Tag color={meta.color} style={{ marginInlineEnd: 0 }}>
                          {meta.label}
                        </Tag>
                      </div>
                      <Text type="secondary" ellipsis style={{ fontSize: 11 }}>
                        {h.rel_path}
                      </Text>
                      {h.summary && (
                        <Paragraph
                          type="secondary"
                          ellipsis={{ rows: 2 }}
                          style={{ fontSize: 12, marginBottom: 0 }}
                        >
                          {h.summary}
                        </Paragraph>
                      )}
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", paddingTop: 4 }}>
                        <Text type="secondary" style={{ fontSize: 11 }}>
                          {formatBytes(h.size)}
                        </Text>
                        {h.match_type === "hybrid" && <Tag color="purple">混合命中</Tag>}
                        {h.match_type === "semantic" && <Tag color="geekblue">语义命中</Tag>}
                      </div>
                      {h.tags.length > 0 && (
                        <Space size={[4, 4]} wrap>
                          {h.tags.slice(0, 4).map((t) => (
                            <Tag key={t} style={{ fontSize: 11, marginInlineEnd: 0 }}>
                              #{t}
                            </Tag>
                          ))}
                        </Space>
                      )}
                    </Space>
                  </Card>
                </Col>
              );
            })}
          </Row>
        )}
      </Spin>
    </Space>
  );
};
