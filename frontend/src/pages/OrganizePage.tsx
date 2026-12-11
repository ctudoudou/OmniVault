import React, { useEffect, useState } from "react";
import {
  App as AntApp,
  Button,
  Drawer,
  Empty,
  Form,
  Input,
  Modal,
  Popconfirm,
  Select,
  Space,
  Typography,
} from "antd";
import {
  ArrowRightOutlined,
  CheckCircleOutlined,
  DeleteOutlined,
  EyeOutlined,
  FolderOpenOutlined,
  PlayCircleOutlined,
  PlusOutlined,
  RollbackOutlined,
} from "@ant-design/icons";
import { OrganizePlanDetail, OrganizePlanSummary, WatchedRoot, api, formatBytes } from "../api";

const { Text } = Typography;

const STATUS_BADGE: Record<string, { label: string; color: string; bg: string }> = {
  planned: { label: "待审查", color: "#0071e3", bg: "rgba(0, 113, 227, 0.12)" },
  completed: { label: "已完成", color: "#10b981", bg: "rgba(16, 185, 129, 0.12)" },
  partial_failed: { label: "部分失败", color: "#f59e0b", bg: "rgba(245, 158, 11, 0.14)" },
  rolled_back: { label: "已回滚", color: "#86868b", bg: "rgba(134, 134, 139, 0.14)" },
};

interface Props {
  roots: WatchedRoot[];
}

export const OrganizePage: React.FC<Props> = ({ roots }) => {
  const { message, notification } = AntApp.useApp();
  const [plans, setPlans] = useState<OrganizePlanSummary[]>([]);
  const [selectedPlan, setSelectedPlan] = useState<OrganizePlanDetail | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [form] = Form.useForm();

  const loadPlans = async () => {
    try {
      const res = await api.organizePlans();
      setPlans(Array.isArray(res) ? res : []);
    } catch {
      setPlans([]);
    }
  };

  useEffect(() => {
    loadPlans().catch(() => {});
  }, []);

  const handleGenerate = async () => {
    const vals = await form.validateFields();
    setCreating(true);
    try {
      const excludes = String(vals.exclude_prefixes || "")
        .split(/[\n,，]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const created = await api.generateOrganizePlan({
        root_id: vals.root_id,
        strategy: vals.strategy,
        target_base_dir: vals.target_base_dir?.trim() || undefined,
        title: vals.title?.trim() || undefined,
        exclude_prefixes: excludes,
      });
      message.success("已生成整理预览计划（只读，未修改任何文件）");
      setCreateOpen(false);
      form.resetFields();
      await loadPlans();
      const detail = await api.organizePlanDetail(created.id);
      setSelectedPlan(detail);
    } catch (e) {
      message.error(`生成计划失败：${String(e)}`);
    } finally {
      setCreating(false);
    }
  };

  const handleExecute = async (planId: number) => {
    setBusyId(planId);
    try {
      const res = await api.executeOrganizePlan(planId);
      if (res.failed === 0) {
        notification.success({
          message: "整理计划执行完成",
          description: `成功移动 ${res.succeeded} 个文件，已写入 Undo 回滚日志。`,
        });
      } else {
        notification.warning({
          message: `执行结果：成功 ${res.succeeded}，失败 ${res.failed}`,
          description: res.errors[0] || "部分文件未能移动，请查看明细。",
        });
      }
      await loadPlans();
      if (selectedPlan?.id === planId) {
        setSelectedPlan(await api.organizePlanDetail(planId));
      }
    } catch (e) {
      message.error(`执行失败：${String(e)}`);
    } finally {
      setBusyId(null);
    }
  };

  const handleRollback = async (planId: number) => {
    setBusyId(planId);
    try {
      const res = await api.rollbackOrganizePlan(planId);
      notification.info({
        message: "已执行一键回滚",
        description: `已恢复 ${res.reverted} 个文件到原路径。`,
      });
      await loadPlans();
      if (selectedPlan?.id === planId) {
        setSelectedPlan(await api.organizePlanDetail(planId));
      }
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 22 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end", flexWrap: "wrap", gap: 12 }}>
        <div>
          <h1 style={{ margin: 0, fontSize: 28, fontWeight: 700, letterSpacing: "-0.03em" }}>
            智能整理工作台
          </h1>
          <p style={{ margin: "6px 0 0", fontSize: 14, color: "var(--ov-text-secondary)" }}>
            遵循 Plan → Diff 预览 → 批准执行 → 一键回滚 安全闭环，生成计划时零文件改动
          </p>
        </div>
        <Button
          type="primary"
          shape="round"
          size="large"
          icon={<PlusOutlined />}
          onClick={() => {
            form.setFieldsValue({
              root_id: roots.find((r) => r.path.startsWith("/data/user"))?.id || roots[0]?.id,
              strategy: "junk_and_cache_cleanup",
              exclude_prefixes: "myFiles/待分类删除, 待分类删除",
            });
            setCreateOpen(true);
          }}
        >
          生成整理计划
        </Button>
      </div>

      {plans.length === 0 ? (
        <div className="ov-card" style={{ padding: 56 }}>
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description="还没有整理计划，点击右上角为已扫描目录生成一份只读预览方案"
          />
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          {plans.map((p) => {
            const st = STATUS_BADGE[p.status] || STATUS_BADGE.planned;
            return (
              <div
                key={p.id}
                className="ov-card ov-card-hover"
                style={{
                  padding: "18px 22px",
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  flexWrap: "wrap",
                  gap: 14,
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
                  <div
                    style={{
                      width: 42,
                      height: 42,
                      borderRadius: 12,
                      background: "var(--ov-accent-soft)",
                      color: "var(--ov-accent)",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      fontSize: 18,
                    }}
                  >
                    <FolderOpenOutlined />
                  </div>
                  <div>
                    <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                      <span style={{ fontSize: 15, fontWeight: 600 }}>{p.title}</span>
                      <span
                        style={{
                          fontSize: 11.5,
                          fontWeight: 600,
                          padding: "2px 9px",
                          borderRadius: 999,
                          color: st.color,
                          background: st.bg,
                        }}
                      >
                        {st.label}
                      </span>
                    </div>
                    <div className="ov-tabular" style={{ fontSize: 12, color: "var(--ov-text-tertiary)", marginTop: 3 }}>
                      共 {p.total_actions} 项变更
                      {p.total_bytes ? ` · 涉及 ${formatBytes(p.total_bytes)}` : ""} · 已执行{" "}
                      {p.completed_actions} 项 · 创建于{" "}
                      {new Date(p.created_at).toLocaleString("zh-CN")}
                    </div>
                  </div>
                </div>

                <Space>
                  <Button
                    shape="round"
                    size="small"
                    icon={<EyeOutlined />}
                    onClick={async () => setSelectedPlan(await api.organizePlanDetail(p.id))}
                  >
                    预览 Diff
                  </Button>
                  {p.status === "planned" && p.total_actions > 0 && (
                    <Popconfirm
                      title="确认执行该整理计划？"
                      description="需确保 Unraid 目标目录已挂载为 :rw。执行后会记录完整回滚日志。"
                      onConfirm={() => handleExecute(p.id)}
                    >
                      <Button
                        type="primary"
                        shape="round"
                        size="small"
                        icon={<PlayCircleOutlined />}
                        loading={busyId === p.id}
                      >
                        批准执行
                      </Button>
                    </Popconfirm>
                  )}
                  {(p.status === "completed" || p.status === "partial_failed") && (
                    <Popconfirm
                      title="一键回滚所有已移动文件？"
                      onConfirm={() => handleRollback(p.id)}
                    >
                      <Button
                        shape="round"
                        size="small"
                        icon={<RollbackOutlined />}
                        loading={busyId === p.id}
                      >
                        回滚
                      </Button>
                    </Popconfirm>
                  )}
                  <Popconfirm
                    title="删除该计划记录？"
                    onConfirm={async () => {
                      await api.deleteOrganizePlan(p.id);
                      await loadPlans();
                    }}
                  >
                    <Button type="text" danger size="small" icon={<DeleteOutlined />} />
                  </Popconfirm>
                </Space>
              </div>
            );
          })}
        </div>
      )}

      {/* Create Plan Modal */}
      <Modal
        title="生成整理预览计划（只读安全）"
        open={createOpen}
        onCancel={() => setCreateOpen(false)}
        onOk={handleGenerate}
        confirmLoading={creating}
        okText="生成预览"
      >
        <Form form={form} layout="vertical">
          <Form.Item name="root_id" label="选择源目录" rules={[{ required: true }]}>
            <Select
              options={roots.map((r) => ({
                value: r.id,
                label: `${r.name} (${r.path})`,
              }))}
            />
          </Form.Item>
          <Form.Item name="strategy" label="归类整理策略" rules={[{ required: true }]}>
            <Select
              options={[
                { value: "junk_and_cache_cleanup", label: "① 缓存与废弃物安全隔离（FCPX 渲染缓存 / 废弃 Nextcloud 日志）" },
                { value: "priority_dedup_quarantine", label: "② 按目录优先级精确去重（保留主库，冗余副本进隔离区）" },
                { value: "collection_safe_organize", label: "③ 合集保护 + 零散文件归类（不拆散影视/代码/工程）" },
                { value: "by_category_date", label: "按文件大类 + 拍摄/修改年月（Photos/2026/2026-01/...）" },
                { value: "by_ai_category", label: "按 AI 多模态识别场景归类（家庭照片 / 表情包 / 合同...）" },
              ]}
            />
          </Form.Item>
          <Form.Item
            name="exclude_prefixes"
            label="排除保护目录（逗号分隔，绝不触碰）"
            extra="默认已排除 myFiles/待分类删除，不与其他目录合并或归类"
          >
            <Input placeholder="myFiles/待分类删除, 待分类删除" />
          </Form.Item>
          <Form.Item
            name="target_base_dir"
            label="目标根目录（可选）"
            extra="留空则默认规划在源目录下的 _OmniVault_Organized/ 中"
          >
            <Input placeholder="/data/user/Organized" />
          </Form.Item>
          <Form.Item name="title" label="计划名称（可选）">
            <Input placeholder="例如：WeChat Sticker 智能归类" />
          </Form.Item>
        </Form>
      </Modal>

      {/* Plan Diff Drawer */}
      <Drawer
        open={Boolean(selectedPlan)}
        onClose={() => setSelectedPlan(null)}
        width={680}
        title={selectedPlan ? `${selectedPlan.title} (${selectedPlan.actions.length} 项变更)` : ""}
        styles={{ body: { padding: 20, background: "var(--ov-bg)" } }}
      >
        {selectedPlan && (
          <div className="ov-card" style={{ overflow: "hidden" }}>
            {selectedPlan.actions.length === 0 ? (
              <div style={{ padding: 36 }}>
                <Empty description="当前目录下没有需要移动的文件" />
              </div>
            ) : (
              selectedPlan.actions.map((a) => (
                <div key={a.id} className="ov-list-row" style={{ flexDirection: "column", alignItems: "stretch", gap: 6 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <span style={{ fontSize: 11.5, fontWeight: 600, color: "var(--ov-accent)", textTransform: "uppercase" }}>
                      {a.action_type} · {formatBytes(a.expected_size)}
                    </span>
                    <span style={{ fontSize: 11.5, color: a.status === "completed" ? "#10b981" : "var(--ov-text-tertiary)" }}>
                      {a.status === "completed" && <CheckCircleOutlined />} {a.status}
                    </span>
                  </div>
                  <div style={{ fontSize: 12, fontFamily: "ui-monospace, Menlo, monospace", color: "var(--ov-text-secondary)", wordBreak: "break-all" }}>
                    {a.src_path}
                  </div>
                  <div style={{ fontSize: 12, fontFamily: "ui-monospace, Menlo, monospace", color: "var(--ov-text)", display: "flex", alignItems: "center", gap: 6, wordBreak: "break-all" }}>
                    <ArrowRightOutlined style={{ color: "var(--ov-accent)", flexShrink: 0 }} />
                    <span>{a.dst_path}</span>
                  </div>
                  {a.undo_payload && typeof a.undo_payload.error === "string" && (
                    <Text type="danger" style={{ fontSize: 12 }}>
                      {a.undo_payload.error}
                    </Text>
                  )}
                </div>
              ))
            )}
          </div>
        )}
      </Drawer>
    </div>
  );
};
