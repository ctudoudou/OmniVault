import React, { useState } from "react";
import {
  App as AntApp,
  Button,
  Empty,
  Form,
  Input,
  Modal,
  Popconfirm,
  Radio,
  Select,
  Space,
} from "antd";
import {
  DeleteOutlined,
  FolderAddOutlined,
  HddOutlined,
  LockOutlined,
  SyncOutlined,
} from "@ant-design/icons";
import { WatchedRoot, api } from "../api";
import { DirectoryPicker } from "../components/DirectoryPicker";

const PRIVACY_TEXT: Record<string, string> = {
  local_only: "仅本地 DGX",
  local_preferred: "优先本地",
  cloud_preferred: "优先云端",
};

const SCHEDULE_OPTIONS = [
  { value: "manual", label: "仅手动扫描" },
  { value: "hourly", label: "每小时自动增量" },
  { value: "every_6h", label: "每 6 小时自动增量" },
  { value: "daily_02", label: "每天凌晨 02:00" },
  { value: "weekly", label: "每周自动增量" },
];

interface Props {
  roots: WatchedRoot[];
  onRefresh: () => Promise<void>;
}

export const RootsPage: React.FC<Props> = ({ roots, onRefresh }) => {
  const { message } = AntApp.useApp();
  const [open, setOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [scanningId, setScanningId] = useState<number | null>(null);
  const [form] = Form.useForm();
  const watchedPath = Form.useWatch("path", form);

  const handleCreate = async () => {
    const vals = await form.validateFields();
    setSubmitting(true);
    try {
      await api.addRoot(vals);
      message.success(`已添加目录：${vals.name}`);
      form.resetFields();
      setOpen(false);
      await onRefresh();
    } catch (e) {
      message.error(`添加失败：${String(e)}`);
    } finally {
      setSubmitting(false);
    }
  };

  const handleScan = async (r: WatchedRoot) => {
    setScanningId(r.id);
    try {
      const res = await api.scanRoot(r.id);
      if (res.already_running) {
        message.info(`${r.name} 正在后台扫描中，可随时关闭网页`);
      } else {
        message.success(`已启动 ${r.name} 后台增量扫描，现在可以放心关闭网页`);
      }
      await onRefresh();
    } catch (e) {
      message.error(`启动扫描失败：${String(e)}`);
    } finally {
      setScanningId(null);
    }
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 22 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end", flexWrap: "wrap", gap: 12 }}>
        <div>
          <h1 style={{ margin: 0, fontSize: 28, fontWeight: 700, letterSpacing: "-0.03em" }}>
            NAS 存储目录
          </h1>
          <p style={{ margin: "6px 0 0", fontSize: 14, color: "var(--ov-text-secondary)" }}>
            默认采用只读（RO）与仅本地隐私策略，保护 Unraid 数据安全与阵列休眠
          </p>
        </div>
        <Button
          type="primary"
          shape="round"
          size="large"
          icon={<FolderAddOutlined />}
          onClick={() => setOpen(true)}
        >
          添加目录
        </Button>
      </div>

      {roots.length === 0 ? (
        <div className="ov-card" style={{ padding: 56 }}>
          <Empty description="尚未接入任何 NAS 目录，点击右上角添加" />
        </div>
      ) : (
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fill, minmax(360px, 1fr))",
            gap: 16,
          }}
        >
          {roots.map((r) => (
            <div key={r.id} className="ov-card ov-card-hover" style={{ padding: 22 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
                  <div
                    style={{
                      width: 44,
                      height: 44,
                      borderRadius: 12,
                      background: "var(--ov-accent-soft)",
                      color: "var(--ov-accent)",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      fontSize: 20,
                    }}
                  >
                    <HddOutlined />
                  </div>
                  <div>
                    <div style={{ fontSize: 16, fontWeight: 600 }}>{r.name}</div>
                    <div
                      style={{
                        fontSize: 12,
                        color: "var(--ov-text-tertiary)",
                        fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
                        marginTop: 2,
                      }}
                    >
                      {r.path}
                    </div>
                  </div>
                </div>

                <Popconfirm
                  title="移除目录记录？"
                  description="仅清除 OmniVault 索引，不会删除 NAS 原始文件。"
                  onConfirm={async () => {
                    await api.deleteRoot(r.id);
                    message.success("已移除目录");
                    await onRefresh();
                  }}
                >
                  <Button type="text" danger icon={<DeleteOutlined />} />
                </Popconfirm>
              </div>

              <div
                style={{
                  display: "flex",
                  flexWrap: "wrap",
                  gap: 8,
                  marginTop: 18,
                  paddingTop: 16,
                  borderTop: "1px solid var(--ov-border)",
                  justifyContent: "space-between",
                  alignItems: "center",
                }}
              >
                <Space size={8}>
                  <span
                    style={{
                      fontSize: 12,
                      fontWeight: 600,
                      padding: "3px 10px",
                      borderRadius: 999,
                      background: "var(--ov-surface-2)",
                      color: "var(--ov-text-secondary)",
                    }}
                  >
                    {r.access_mode === "ro" ? "只读 RO" : "可写 RW"}
                  </span>
                  <span
                    style={{
                      fontSize: 12,
                      fontWeight: 600,
                      padding: "3px 10px",
                      borderRadius: 999,
                      background: "rgba(16, 185, 129, 0.12)",
                      color: "#10b981",
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 4,
                    }}
                  >
                    <LockOutlined style={{ fontSize: 11 }} />
                    {PRIVACY_TEXT[r.privacy_policy] || r.privacy_policy}
                  </span>
                </Space>

                <Button
                  type="primary"
                  shape="round"
                  size="small"
                  icon={<SyncOutlined spin={Boolean(r.is_scanning) || scanningId === r.id} />}
                  loading={Boolean(r.is_scanning) || scanningId === r.id}
                  onClick={() => handleScan(r)}
                >
                  {r.is_scanning ? "后台扫描中..." : "增量扫描"}
                </Button>
              </div>

              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  fontSize: 11.5,
                  color: "var(--ov-text-tertiary)",
                  marginTop: 12,
                  gap: 10,
                }}
              >
                <span>
                  上次扫描：{r.last_scanned_at ? new Date(r.last_scanned_at).toLocaleString("zh-CN") : "尚未扫描"}
                </span>
                <Select
                  size="small"
                  style={{ width: 144 }}
                  value={r.scan_cron || "manual"}
                  options={SCHEDULE_OPTIONS}
                  onChange={async (val) => {
                    await api.updateRoot(r.id, { scan_cron: val });
                    message.success(`已更新 ${r.name} 自动扫描周期`);
                    await onRefresh();
                  }}
                />
              </div>

              {r.last_scan_summary && (
                <div
                  style={{
                    marginTop: 10,
                    padding: "8px 12px",
                    borderRadius: 10,
                    fontSize: 12,
                    background: r.last_scan_summary.error
                      ? "rgba(239, 68, 68, 0.1)"
                      : "var(--ov-surface-2)",
                    color: r.last_scan_summary.error ? "#ef4444" : "var(--ov-text-secondary)",
                    wordBreak: "break-word",
                  }}
                >
                  {r.last_scan_summary.error ? (
                    <span>扫描异常：{String(r.last_scan_summary.error).slice(0, 160)}</span>
                  ) : r.last_scan_summary.phase === "walking" ? (
                    <span>正在遍历目录树，请稍候（可关闭网页）...</span>
                  ) : r.last_scan_summary.phase === "indexing" ? (
                    <span className="ov-tabular">
                      流式入库中：{r.last_scan_summary.processed || 0} / {r.last_scan_summary.scanned_files || 0} · 新增{" "}
                      {r.last_scan_summary.added || 0}
                    </span>
                  ) : (
                    <span className="ov-tabular">
                      最近扫描：共 {r.last_scan_summary.scanned_files || 0} 文件 · 新增{" "}
                      {r.last_scan_summary.added || 0} · 更新 {r.last_scan_summary.updated || 0}
                    </span>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      <Modal
        title="添加 NAS 存储目录"
        open={open}
        onCancel={() => setOpen(false)}
        onOk={handleCreate}
        confirmLoading={submitting}
        width={600}
        okText="保存"
      >
        <Form
          form={form}
          layout="vertical"
          initialValues={{
            path: "/data/user",
            access_mode: "ro",
            privacy_policy: "local_only",
            scan_cron: "daily_02",
          }}
        >
          <Form.Item label="可视化点选 NAS 目录（单击进入下级，点「选择」直接选中）">
            <DirectoryPicker
              value={watchedPath}
              onSelect={(selectedPath, folderName) => {
                form.setFieldValue("path", selectedPath);
                if (!form.getFieldValue("name")) {
                  form.setFieldValue("name", folderName);
                }
              }}
            />
          </Form.Item>
          <Form.Item name="name" label="目录名称" rules={[{ required: true, message: "请输入名称" }]}>
            <Input placeholder="选中目录后自动填充，也可自定义名称" />
          </Form.Item>
          <Form.Item
            name="path"
            label="已选容器内路径"
            rules={[{ required: true, message: "请选择或输入路径" }]}
          >
            <Input placeholder="/data/user/myFiles/..." />
          </Form.Item>
          <Form.Item name="access_mode" label="挂载权限">
            <Radio.Group>
              <Radio.Button value="ro">只读分析 (RO)</Radio.Button>
              <Radio.Button value="rw">允许整理 (RW)</Radio.Button>
            </Radio.Group>
          </Form.Item>
          <Form.Item name="privacy_policy" label="AI 隐私路由策略">
            <Select
              options={[
                { value: "local_only", label: "仅本地 DGX Spark（绝不外发云端）" },
                { value: "local_preferred", label: "优先本地 DGX，不可用时回退云端" },
                { value: "cloud_preferred", label: "优先外部云端大模型" },
              ]}
            />
          </Form.Item>
          <Form.Item name="scan_cron" label="自动增量扫描周期">
            <Select options={SCHEDULE_OPTIONS} />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
};
