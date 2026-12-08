import React, { useEffect, useState } from "react";
import { Empty, Spin, Typography } from "antd";
import { DuplicateGroup, api, formatBytes } from "../api";

const { Text } = Typography;

export const DuplicatesPage: React.FC = () => {
  const [groups, setGroups] = useState<DuplicateGroup[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    setLoading(true);
    api
      .duplicates()
      .then((res) => setGroups(res.groups))
      .finally(() => setLoading(false));
  }, []);

  const totalReclaimable = groups.reduce((acc, g) => acc + g.reclaimable_bytes, 0);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 22 }}>
      <div>
        <h1 style={{ margin: 0, fontSize: 28, fontWeight: 700, letterSpacing: "-0.03em" }}>
          重复文件分析
        </h1>
        <p style={{ margin: "6px 0 0", fontSize: 14, color: "var(--ov-text-secondary)" }}>
          基于两阶段 xxHash64 快速指纹识别精确重复副本，评估可回收空间
        </p>
      </div>

      {/* Summary Banner */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))",
          gap: 16,
        }}
      >
        <div className="ov-card" style={{ padding: "20px 24px" }}>
          <div style={{ fontSize: 13, color: "var(--ov-text-secondary)" }}>精确重复文件组</div>
          <div className="ov-tabular" style={{ fontSize: 30, fontWeight: 700, marginTop: 6 }}>
            {groups.length.toLocaleString()}
          </div>
        </div>
        <div className="ov-card" style={{ padding: "20px 24px" }}>
          <div style={{ fontSize: 13, color: "var(--ov-text-secondary)" }}>预计可释放空间</div>
          <div
            className="ov-tabular"
            style={{ fontSize: 30, fontWeight: 700, marginTop: 6, color: "#f59e0b" }}
          >
            {formatBytes(totalReclaimable)}
          </div>
        </div>
      </div>

      <Spin spinning={loading}>
        {groups.length === 0 ? (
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
                    flexWrap: "wrap",
                    gap: 8,
                  }}
                >
                  <span
                    style={{
                      fontSize: 12,
                      color: "var(--ov-text-tertiary)",
                      fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
                    }}
                  >
                    Hash {g.fast_hash} · 单文件 {formatBytes(g.size)}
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
                <div>
                  {g.files.map((f) => (
                    <div key={f.id} className="ov-list-row">
                      <Text copyable style={{ fontSize: 13, fontFamily: "ui-monospace, Menlo, monospace" }}>
                        {f.rel_path}
                      </Text>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </Spin>
    </div>
  );
};
