import React, { useEffect, useState } from "react";
import { App as AntApp, Button, Empty, Segmented, Spin, Typography } from "antd";
import {
  CheckCircleFilled,
  CopyOutlined,
  FileImageOutlined,
  RadarChartOutlined,
  ThunderboltOutlined,
  VideoCameraOutlined,
} from "@ant-design/icons";
import {
  DuplicateGroup,
  MediaOptimizationReport,
  VisualDuplicateCluster,
  api,
  formatBytes,
} from "../api";

const { Text } = Typography;

type Mode = "exact" | "visual" | "media";

export const DuplicatesPage: React.FC = () => {
  const { message } = AntApp.useApp();
  const [mode, setMode] = useState<Mode>("exact");
  const [groups, setGroups] = useState<DuplicateGroup[]>([]);
  const [visualClusters, setVisualClusters] = useState<VisualDuplicateCluster[]>([]);
  const [mediaReport, setMediaReport] = useState<MediaOptimizationReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [probing, setProbing] = useState(false);

  const loadAll = async () => {
    setLoading(true);
    try {
      const [exactRes, visRes, medRes] = await Promise.all([
        api.duplicates().catch(() => ({ groups: [], total_groups: 0 })),
        api.visualDuplicates().catch(() => ({ clusters: [], total_clusters: 0 })),
        api
          .mediaOptimization()
          .catch(() => ({ video_candidates: [], image_candidates: [], total_estimated_savings: 0 })),
      ]);
      setGroups(Array.isArray(exactRes?.groups) ? exactRes.groups : []);
      setVisualClusters(Array.isArray(visRes?.clusters) ? visRes.clusters : []);
      setMediaReport(medRes || null);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadAll();
  }, []);

  const handleProbeCodecs = async () => {
    setProbing(true);
    const hide = message.loading("正在通过 ffprobe 快速读取大视频文件头探测原编码...", 0);
    try {
      const res = await api.probeVideoCodecs(50);
      hide();
      message.success(`编码探测完成：成功识别 ${res.probed} 个视频的原编码与码率`);
      await loadAll();
    } catch (e) {
      hide();
      message.error(`探测失败：${String(e)}`);
    } finally {
      setProbing(false);
    }
  };

  const exactReclaimable = groups.reduce((acc, g) => acc + g.reclaimable_bytes, 0);
  const visualReclaimable = visualClusters.reduce((acc, c) => acc + c.reclaimable_bytes, 0);
  const mediaSavings = mediaReport?.total_estimated_savings || 0;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 22 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end", flexWrap: "wrap", gap: 14 }}>
        <div>
          <h1 style={{ margin: 0, fontSize: 28, fontWeight: 700, letterSpacing: "-0.03em" }}>
            去重与媒体空间优化
          </h1>
          <p style={{ margin: "6px 0 0", fontSize: 14, color: "var(--ov-text-secondary)" }}>
            覆盖精确哈希去重、连拍/压缩图视觉相似聚类，以及图片/视频编码体积体检
          </p>
        </div>

        <Segmented
          value={mode}
          onChange={(v) => setMode(v as Mode)}
          options={[
            { value: "exact", icon: <CopyOutlined />, label: `精确重复 (${groups.length})` },
            { value: "visual", icon: <FileImageOutlined />, label: `视觉相似 (${visualClusters.length})` },
            { value: "media", icon: <ThunderboltOutlined />, label: "图片/视频优化" },
          ]}
        />
      </div>

      {/* 3-Metric Summary */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
          gap: 16,
        }}
      >
        <div className="ov-card" style={{ padding: "18px 22px" }}>
          <div style={{ fontSize: 13, color: "var(--ov-text-secondary)" }}>精确重复可释放</div>
          <div className="ov-tabular" style={{ fontSize: 26, fontWeight: 700, marginTop: 6, color: "#f59e0b" }}>
            {formatBytes(exactReclaimable)}
          </div>
        </div>
        <div className="ov-card" style={{ padding: "18px 22px" }}>
          <div style={{ fontSize: 13, color: "var(--ov-text-secondary)" }}>视觉相似图可释放</div>
          <div className="ov-tabular" style={{ fontSize: 26, fontWeight: 700, marginTop: 6, color: "#0ea5e9" }}>
            {formatBytes(visualReclaimable)}
          </div>
        </div>
        <div className="ov-card" style={{ padding: "18px 22px" }}>
          <div style={{ fontSize: 13, color: "var(--ov-text-secondary)" }}>音视频编码优化预计省</div>
          <div className="ov-tabular" style={{ fontSize: 26, fontWeight: 700, marginTop: 6, color: "#10b981" }}>
            {formatBytes(mediaSavings)}
          </div>
        </div>
      </div>

      <Spin spinning={loading}>
        {/* TAB 1: EXACT DUPLICATES */}
        {mode === "exact" &&
          (groups.length === 0 ? (
            <div className="ov-card" style={{ padding: 56 }}>
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂未检测到精确重复文件" />
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
              {groups.map((g) => (
                <div key={g.fast_hash} className="ov-card" style={{ overflow: "hidden" }}>
                  <div
                    style={{
                      padding: "14px 20px",
                      borderBottom: "1px solid var(--ov-border)",
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                    }}
                  >
                    <span style={{ fontSize: 12, color: "var(--ov-text-tertiary)", fontFamily: "ui-monospace, Menlo, monospace" }}>
                      xxHash {g.fast_hash} · 单文件 {formatBytes(g.size)}
                    </span>
                    <span
                      className="ov-tabular"
                      style={{
                        fontSize: 12,
                        fontWeight: 600,
                        padding: "3px 10px",
                        borderRadius: 999,
                        background: "rgba(245, 158, 11, 0.14)",
                        color: "#f59e0b",
                      }}
                    >
                      {g.count} 份副本 · 可释放 {formatBytes(g.reclaimable_bytes)}
                    </span>
                  </div>
                  {g.files.map((f) => (
                    <div key={f.id} className="ov-list-row">
                      <Text copyable style={{ fontSize: 13, fontFamily: "ui-monospace, Menlo, monospace" }}>
                        {f.rel_path}
                      </Text>
                    </div>
                  ))}
                </div>
              ))}
            </div>
          ))}

        {/* TAB 2: VISUAL SIMILAR CLUSTERS */}
        {mode === "visual" &&
          (visualClusters.length === 0 ? (
            <div className="ov-card" style={{ padding: 56 }}>
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂未检测到视觉相似的图片或视频" />
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
              {visualClusters.map((c) => (
                <div key={c.anchor_phash} className="ov-card" style={{ padding: 20 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 14 }}>
                    <span style={{ fontSize: 14, fontWeight: 600 }}>
                      相似视觉簇（{c.count} 张 · 自动标记最高清晰度原图）
                    </span>
                    <span className="ov-tabular" style={{ fontSize: 12.5, color: "#0ea5e9", fontWeight: 600 }}>
                      预计可释放 {formatBytes(c.reclaimable_bytes)}
                    </span>
                  </div>
                  <div
                    style={{
                      display: "grid",
                      gridTemplateColumns: "repeat(auto-fill, minmax(190px, 1fr))",
                      gap: 14,
                    }}
                  >
                    {c.files.map((f) => (
                      <div
                        key={f.id}
                        style={{
                          borderRadius: 12,
                          overflow: "hidden",
                          border: f.recommended_keep
                            ? "2px solid #10b981"
                            : "1px solid var(--ov-border)",
                          background: "var(--ov-surface-2)",
                        }}
                      >
                        <div style={{ height: 130, position: "relative", background: "#0f172a15" }}>
                          {f.has_thumb && (
                            <img
                              src={`/api/files/${f.id}/thumb`}
                              alt={f.filename}
                              style={{ width: "100%", height: "100%", objectFit: "cover" }}
                            />
                          )}
                          {f.recommended_keep && (
                            <span
                              style={{
                                position: "absolute",
                                top: 8,
                                left: 8,
                                fontSize: 11,
                                fontWeight: 600,
                                padding: "2px 8px",
                                borderRadius: 999,
                                background: "#10b981",
                                color: "#fff",
                                display: "inline-flex",
                                alignItems: "center",
                                gap: 4,
                              }}
                            >
                              <CheckCircleFilled /> 推荐保留
                            </span>
                          )}
                        </div>
                        <div style={{ padding: 10 }}>
                          <div
                            style={{
                              fontSize: 12.5,
                              fontWeight: 600,
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap",
                            }}
                          >
                            {f.filename}
                          </div>
                          <div className="ov-tabular" style={{ fontSize: 11.5, color: "var(--ov-text-secondary)", marginTop: 2 }}>
                            {f.width && f.height ? `${f.width}×${f.height} · ` : ""}
                            {formatBytes(f.size)}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          ))}

        {/* TAB 3: MEDIA CODEC & SIZE OPTIMIZATION */}
        {mode === "media" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
            <div className="ov-card" style={{ overflow: "hidden" }}>
              <div
                style={{
                  padding: "14px 20px",
                  borderBottom: "1px solid var(--ov-border)",
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  flexWrap: "wrap",
                  gap: 10,
                }}
              >
                <span style={{ fontWeight: 600, display: "inline-flex", alignItems: "center", gap: 8 }}>
                  <VideoCameraOutlined style={{ color: "#8b5cf6" }} /> 视频原编码识别与转码建议
                </span>
                <Button
                  type="primary"
                  shape="round"
                  size="small"
                  icon={<RadarChartOutlined />}
                  loading={probing}
                  onClick={handleProbeCodecs}
                >
                  探测原编码 (ffprobe)
                  {(mediaReport?.unprobed_video_count || 0) > 0
                    ? ` · 待探测 ${mediaReport?.unprobed_video_count}`
                    : ""}
                </Button>
              </div>
              {mediaReport && mediaReport.video_candidates.length > 0 ? (
                mediaReport.video_candidates.map((v) => {
                  const badgeStyle =
                    v.tier === "legacy"
                      ? { color: "#ea580c", bg: "rgba(234, 88, 12, 0.12)" }
                      : v.tier === "high_bitrate_hevc"
                      ? { color: "#8b5cf6", bg: "rgba(139, 92, 246, 0.12)" }
                      : { color: "#86868b", bg: "rgba(134, 134, 139, 0.14)" };
                  return (
                    <div key={v.id} className="ov-list-row">
                      <div style={{ minWidth: 0, flex: 1, paddingRight: 16 }}>
                        <div style={{ fontSize: 14, fontWeight: 600, wordBreak: "break-all" }}>
                          {v.filename}
                        </div>
                        <div
                          style={{
                            display: "flex",
                            flexWrap: "wrap",
                            alignItems: "center",
                            gap: 8,
                            marginTop: 6,
                            fontSize: 12,
                            color: "var(--ov-text-secondary)",
                          }}
                        >
                          <span
                            style={{
                              fontSize: 11.5,
                              fontWeight: 600,
                              padding: "1px 8px",
                              borderRadius: 999,
                              color: badgeStyle.color,
                              background: badgeStyle.bg,
                            }}
                          >
                            原编码: {v.codec_label || v.codec.toUpperCase()}
                            {!v.probed && v.codec !== "unprobed" ? " (文件名推测)" : ""}
                          </span>
                          {v.width && v.height && (
                            <span className="ov-tabular">{v.width}×{v.height}</span>
                          )}
                          {v.bitrate_mbps && (
                            <span className="ov-tabular">{v.bitrate_mbps} Mbps</span>
                          )}
                          {v.is_hdr && (
                            <span
                              style={{
                                fontSize: 11,
                                fontWeight: 600,
                                padding: "1px 6px",
                                borderRadius: 6,
                                background: "rgba(245, 158, 11, 0.14)",
                                color: "#d97706",
                              }}
                            >
                              10-bit / HDR
                            </span>
                          )}
                          <span>· {v.suggestion}</span>
                        </div>
                      </div>
                      <div style={{ textAlign: "right", flexShrink: 0 }}>
                        <div className="ov-tabular" style={{ fontSize: 13.5, fontWeight: 600 }}>
                          {formatBytes(v.size)}
                        </div>
                        <div className="ov-tabular" style={{ fontSize: 11.5, color: "#10b981" }}>
                          预计省 {formatBytes(v.estimated_savings)}
                        </div>
                      </div>
                    </div>
                  );
                })
              ) : (
                <div style={{ padding: 32 }}>
                  <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂未发现需要转码优化的大体积视频" />
                </div>
              )}
            </div>

            <div className="ov-card" style={{ overflow: "hidden" }}>
              <div style={{ padding: "16px 20px", borderBottom: "1px solid var(--ov-border)", fontWeight: 600, display: "flex", alignItems: "center", gap: 8 }}>
                <FileImageOutlined style={{ color: "#0ea5e9" }} /> 超大图片压缩建议（PNG/BMP/大体积 JPEG → WebP/HEIF）
              </div>
              {mediaReport && mediaReport.image_candidates.length > 0 ? (
                mediaReport.image_candidates.map((img) => (
                  <div key={img.id} className="ov-list-row">
                    <div style={{ minWidth: 0, flex: 1, paddingRight: 16 }}>
                      <div style={{ fontSize: 14, fontWeight: 600 }}>{img.filename}</div>
                      <div style={{ fontSize: 12, color: "var(--ov-text-secondary)" }}>
                        {img.width && img.height ? `${img.width}×${img.height} · ` : ""}{img.suggestion}
                      </div>
                    </div>
                    <div style={{ textAlign: "right", flexShrink: 0 }}>
                      <div className="ov-tabular" style={{ fontSize: 13, fontWeight: 600 }}>{formatBytes(img.size)}</div>
                      <div className="ov-tabular" style={{ fontSize: 11.5, color: "#10b981" }}>
                        预计省 {formatBytes(img.estimated_savings)}
                      </div>
                    </div>
                  </div>
                ))
              ) : (
                <div style={{ padding: 32 }}>
                  <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂未发现需要压缩的超大体积图片" />
                </div>
              )}
            </div>
          </div>
        )}
      </Spin>
    </div>
  );
};
