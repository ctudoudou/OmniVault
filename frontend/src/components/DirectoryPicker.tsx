import React, { useEffect, useState } from "react";
import { Button, Empty, Spin, Tooltip } from "antd";
import {
  ArrowUpOutlined,
  CheckOutlined,
  FolderFilled,
  RightOutlined,
  WarningOutlined,
} from "@ant-design/icons";
import { BrowseResult, api } from "../api";

interface Props {
  value?: string;
  onSelect: (path: string, folderName: string) => void;
}

export const DirectoryPicker: React.FC<Props> = ({ value, onSelect }) => {
  const [data, setData] = useState<BrowseResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const load = async (targetPath: string) => {
    setLoading(true);
    setError("");
    try {
      const res = await api.browseFs(targetPath);
      setData(res);
    } catch (e) {
      // Fallback to /data if initial /data/user doesn't exist
      if (targetPath !== "/data") {
        try {
          const fallback = await api.browseFs("/data");
          setData(fallback);
          return;
        } catch {
          // ignore
        }
      }
      setError(String(e));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load(value && value.startsWith("/data") ? value : "/data/user");
  }, []);

  return (
    <div
      style={{
        border: "1px solid var(--ov-border-strong)",
        borderRadius: 12,
        overflow: "hidden",
        background: "var(--ov-surface)",
      }}
    >
      {/* Finder Breadcrumb Header */}
      <div
        style={{
          padding: "10px 12px",
          background: "var(--ov-surface-2)",
          borderBottom: "1px solid var(--ov-border)",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 4, flexWrap: "wrap", fontSize: 12.5 }}>
          {data?.parent_path && (
            <Tooltip title="返回上一级">
              <Button
                size="small"
                type="text"
                icon={<ArrowUpOutlined />}
                onClick={() => load(data.parent_path!)}
              />
            </Tooltip>
          )}
          {data?.breadcrumbs.map((b, idx) => (
            <React.Fragment key={b.path}>
              {idx > 0 && <RightOutlined style={{ fontSize: 10, color: "var(--ov-text-tertiary)" }} />}
              <button
                type="button"
                onClick={() => load(b.path)}
                style={{
                  border: "none",
                  background: "transparent",
                  cursor: "pointer",
                  padding: "2px 6px",
                  borderRadius: 6,
                  fontWeight: idx === data.breadcrumbs.length - 1 ? 600 : 400,
                  color:
                    idx === data.breadcrumbs.length - 1
                      ? "var(--ov-text)"
                      : "var(--ov-text-secondary)",
                }}
              >
                {b.name}
              </button>
            </React.Fragment>
          ))}
        </div>

        {data && (
          <Button
            type="primary"
            size="small"
            shape="round"
            icon={<CheckOutlined />}
            onClick={() => {
              const name = data.breadcrumbs[data.breadcrumbs.length - 1]?.name || "NAS";
              onSelect(data.current_path, name);
            }}
          >
            选定当前目录
          </Button>
        )}
      </div>

      {/* Folder List */}
      <Spin spinning={loading}>
        <div style={{ maxHeight: 240, overflowY: "auto" }}>
          {error ? (
            <div style={{ padding: 20, fontSize: 12, color: "#ef4444" }}>{error}</div>
          ) : data && data.directories.length > 0 ? (
            data.directories.map((dir) => {
              const isSelected = value === dir.path;
              return (
                <div
                  key={dir.path}
                  className="ov-list-row clickable"
                  style={{
                    padding: "9px 14px",
                    background: isSelected ? "var(--ov-accent-soft)" : undefined,
                  }}
                  onClick={() => load(dir.path)}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
                    <FolderFilled
                      style={{
                        fontSize: 17,
                        color: dir.is_system ? "#86868b" : "#38bdf8",
                        flexShrink: 0,
                      }}
                    />
                    <span
                      style={{
                        fontSize: 13.5,
                        fontWeight: 500,
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {dir.name}
                    </span>
                    {dir.is_system && (
                      <span
                        style={{
                          fontSize: 11,
                          padding: "1px 7px",
                          borderRadius: 999,
                          background: "rgba(245, 158, 11, 0.14)",
                          color: "#d97706",
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 4,
                        }}
                      >
                        <WarningOutlined style={{ fontSize: 10 }} /> 系统/数据库目录
                      </span>
                    )}
                  </div>

                  <div style={{ display: "flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
                    <Button
                      size="small"
                      type={isSelected ? "primary" : "default"}
                      shape="round"
                      onClick={(e) => {
                        e.stopPropagation();
                        onSelect(dir.path, dir.name);
                      }}
                    >
                      {isSelected ? "已选" : "选择"}
                    </Button>
                    <RightOutlined style={{ fontSize: 11, color: "var(--ov-text-tertiary)" }} />
                  </div>
                </div>
              );
            })
          ) : (
            <div style={{ padding: 20 }}>
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="当前目录下没有更多子文件夹，可直接点击右上角「选定当前目录」" />
            </div>
          )}
        </div>
      </Spin>
    </div>
  );
};
