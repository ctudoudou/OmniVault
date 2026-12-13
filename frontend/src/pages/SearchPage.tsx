import React, { useEffect, useState } from "react";
import { Button, Dropdown, Empty, Pagination, Segmented, Space, Spin, Typography, message } from "antd";
import {
  AppstoreOutlined,
  CodeOutlined,
  FileImageOutlined,
  FileOutlined,
  FileTextOutlined,
  FileZipOutlined,
  ReadOutlined,
  ReloadOutlined,
  SoundOutlined,
  UnorderedListOutlined,
  VideoCameraOutlined,
} from "@ant-design/icons";
import { SearchHit, api, formatBytes } from "../api";
import { CATEGORY_STYLE } from "../components/FileDetailDrawer";

const { Paragraph } = Typography;

const CATEGORY_PILLS = [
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

function MediaIcon({ category, size = 34 }: { category: string; size?: number }) {
  const meta = CATEGORY_STYLE[category] || CATEGORY_STYLE.other;
  const style = { fontSize: size, color: meta.color };
  if (category === "image") return <FileImageOutlined style={style} />;
  if (category === "video") return <VideoCameraOutlined style={style} />;
  if (category === "audio") return <SoundOutlined style={style} />;
  if (category === "document") return <FileTextOutlined style={style} />;
  if (category === "ebook") return <ReadOutlined style={style} />;
  if (category === "code") return <CodeOutlined style={style} />;
  if (category === "archive") return <FileZipOutlined style={style} />;
  return <FileOutlined style={style} />;
}

interface Props {
  searchQuery: string;
  onSelectFile: (fileId: number) => void;
}

export const SearchPage: React.FC<Props> = ({ searchQuery, onSelectFile }) => {
  const [category, setCategory] = useState("");
  const [viewMode, setViewMode] = useState<"grid" | "list">("grid");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(48);
  const [total, setTotal] = useState(0);
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [loading, setLoading] = useState(false);
  const [reanalyzing, setReanalyzing] = useState(false);

  const handleBatchReanalyze = async (
    body: { category?: string; ai_category?: string },
    label: string
  ) => {
    setReanalyzing(true);
    try {
      const res = await api.reanalyzeBatch(body);
      if (res.matched === 0) {
        message.info(`没有匹配的${label}`);
      } else {
        message.success(`已将 ${res.queued} / ${res.matched} 个${label}加入重新分析队列`);
      }
    } catch (err) {
      message.error(`批量重新分析失败: ${(err as Error).message}`);
    } finally {
      setReanalyzing(false);
    }
  };

  // Reset to page 1 when search query or category changes
  useEffect(() => {
    setPage(1);
  }, [searchQuery, category]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    api
      .search(searchQuery, category, pageSize, (page - 1) * pageSize)
      .then((res) => {
        if (!cancelled) {
          setHits(Array.isArray(res?.items) ? res.items : []);
          setTotal(Number(res?.total || 0));
        }
      })
      .catch(() => {
        if (!cancelled) {
          setHits([]);
          setTotal(0);
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [searchQuery, category, page, pageSize]);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
      {/* Header + Filter Pills + View Switcher */}
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "flex-end",
          flexWrap: "wrap",
          gap: 14,
        }}
      >
        <div>
          <h1 style={{ margin: 0, fontSize: 24, fontWeight: 600, letterSpacing: "-0.025em" }}>
            {searchQuery ? `“${searchQuery}” 的检索结果` : "浏览与语义检索"}
          </h1>
          <p style={{ margin: "4px 0 0", fontSize: 13.5, color: "var(--ov-text-secondary)" }}>
            共 {total.toLocaleString()} 个文件（当前第 {page} 页，每页 {pageSize} 条）· 支持自然语言、OCR 文字与标签混合检索
          </p>
        </div>

        <Space size={10}>
          <Dropdown
            trigger={["click"]}
            menu={{
              items: [
                {
                  key: "video-screenshot",
                  label: "重分析误归类视频（视频 → 截图）",
                  onClick: () =>
                    handleBatchReanalyze(
                      { category: "video", ai_category: "截图" },
                      "误归类视频"
                    ),
                },
                {
                  key: "all-videos",
                  label: "重新分析全部视频",
                  onClick: () =>
                    handleBatchReanalyze({ category: "video" }, "视频文件"),
                },
              ],
            }}
          >
            <Button icon={<ReloadOutlined />} loading={reanalyzing}>
              批量重新分析
            </Button>
          </Dropdown>

          <Segmented
            value={viewMode}
            onChange={(v) => setViewMode(v as "grid" | "list")}
            options={[
              { value: "grid", icon: <AppstoreOutlined />, label: "网格" },
              { value: "list", icon: <UnorderedListOutlined />, label: "列表" },
            ]}
          />
        </Space>
      </div>

      {/* Category Pills */}
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
        {CATEGORY_PILLS.map((c) => (
          <button
            key={c.key || "all"}
            className={`ov-pill ${category === c.key ? "active" : ""}`}
            onClick={() => setCategory(c.key)}
          >
            {c.label}
          </button>
        ))}
      </div>

      {/* Results */}
      <Spin spinning={loading}>
        {hits.length === 0 ? (
          <div className="ov-card" style={{ padding: "56px 24px" }}>
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description="没有匹配的文件，可尝试在顶部搜索框输入自然语言，或先扫描 NAS 目录"
            />
          </div>
        ) : viewMode === "grid" ? (
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fill, minmax(230px, 1fr))",
              gap: 18,
            }}
          >
            {hits.map((h) => {
              const meta = CATEGORY_STYLE[h.category] || CATEGORY_STYLE.other;
              return (
                <div
                  key={h.file_id}
                  className="ov-media-card"
                  onClick={() => onSelectFile(h.file_id)}
                >
                  <div
                    style={{
                      height: 164,
                      overflow: "hidden",
                      position: "relative",
                      background: meta.bg,
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                    }}
                  >
                    {h.has_thumb ? (
                      <img
                        src={`/api/files/${h.file_id}/thumb`}
                        alt={h.filename}
                        style={{ width: "100%", height: "100%", objectFit: "cover" }}
                      />
                    ) : (
                      <MediaIcon category={h.category} size={40} />
                    )}
                    {h.match_type !== "lexical" && (
                      <span
                        style={{
                          position: "absolute",
                          top: 10,
                          right: 10,
                          fontSize: 11,
                          fontWeight: 600,
                          padding: "3px 9px",
                          borderRadius: 999,
                          background: "rgba(0, 0, 0, 0.58)",
                          color: "#fff",
                          backdropFilter: "blur(8px)",
                        }}
                      >
                        {h.match_type === "hybrid" ? "混合命中" : "语义命中"}
                      </span>
                    )}
                  </div>

                  <div style={{ padding: "14px 16px" }}>
                    <div
                      style={{
                        fontSize: 14,
                        fontWeight: 600,
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {h.filename}
                    </div>
                    <div
                      style={{
                        fontSize: 12,
                        color: "var(--ov-text-tertiary)",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                        marginTop: 2,
                      }}
                    >
                      {h.rel_path}
                    </div>
                    {h.summary && (
                      <Paragraph
                        ellipsis={{ rows: 2 }}
                        style={{
                          fontSize: 12.5,
                          color: "var(--ov-text-secondary)",
                          margin: "8px 0 0",
                          lineHeight: 1.5,
                        }}
                      >
                        {h.summary}
                      </Paragraph>
                    )}
                    <div
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        marginTop: 12,
                        fontSize: 11.5,
                        color: "var(--ov-text-tertiary)",
                      }}
                    >
                      <span style={{ color: meta.color, fontWeight: 600 }}>{meta.label}</span>
                      <span className="ov-tabular">{formatBytes(h.size)}</span>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="ov-card" style={{ overflow: "hidden" }}>
            {hits.map((h) => {
              const meta = CATEGORY_STYLE[h.category] || CATEGORY_STYLE.other;
              return (
                <div
                  key={h.file_id}
                  className="ov-list-row clickable"
                  onClick={() => onSelectFile(h.file_id)}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 14, minWidth: 0, flex: 1 }}>
                    <div
                      style={{
                        width: 42,
                        height: 42,
                        borderRadius: 10,
                        overflow: "hidden",
                        background: meta.bg,
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        flexShrink: 0,
                      }}
                    >
                      {h.has_thumb ? (
                        <img
                          src={`/api/files/${h.file_id}/thumb`}
                          alt={h.filename}
                          style={{ width: "100%", height: "100%", objectFit: "cover" }}
                        />
                      ) : (
                        <MediaIcon category={h.category} size={20} />
                      )}
                    </div>
                    <div style={{ minWidth: 0, flex: 1, paddingRight: 16 }}>
                      <div
                        style={{
                          fontSize: 14,
                          fontWeight: 600,
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {h.filename}
                      </div>
                      <div
                        style={{
                          fontSize: 12,
                          color: "var(--ov-text-secondary)",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {h.summary || h.rel_path}
                      </div>
                    </div>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 14, flexShrink: 0 }}>
                    <span
                      style={{
                        fontSize: 11.5,
                        fontWeight: 500,
                        padding: "2px 8px",
                        borderRadius: 6,
                        color: meta.color,
                        background: meta.bg,
                      }}
                    >
                      {meta.label}
                    </span>
                    <span
                      className="ov-tabular"
                      style={{ fontSize: 13, color: "var(--ov-text-secondary)", minWidth: 70, textAlign: "right" }}
                    >
                      {formatBytes(h.size)}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Spin>

      {total > pageSize && (
        <div style={{ display: "flex", justifyContent: "center", paddingTop: 8 }}>
          <Pagination
            current={page}
            pageSize={pageSize}
            total={total}
            showSizeChanger
            showQuickJumper
            pageSizeOptions={[24, 48, 96, 192]}
            showTotal={(t) => `共 ${t.toLocaleString()} 项`}
            onChange={(p, ps) => {
              setPage(p);
              if (ps !== pageSize) setPageSize(ps);
              window.scrollTo({ top: 0, behavior: "smooth" });
            }}
          />
        </div>
      )}
    </div>
  );
};
