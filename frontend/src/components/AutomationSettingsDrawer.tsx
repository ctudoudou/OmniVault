import React, { useEffect, useState } from "react";
import { App as AntApp, Button, Drawer, Select, Slider, Space, Switch } from "antd";
import { ClockCircleOutlined, ThunderboltOutlined } from "@ant-design/icons";
import { AutomationPolicy, api } from "../api";

const HOUR_OPTIONS = Array.from({ length: 24 }, (_, h) => ({
  value: h,
  label: `${String(h).padStart(2, "0")}:00`,
}));

interface Props {
  open: boolean;
  onClose: () => void;
  onSaved: () => Promise<void>;
}

export const AutomationSettingsDrawer: React.FC<Props> = ({ open, onClose, onSaved }) => {
  const { message } = AntApp.useApp();
  const [saving, setSaving] = useState(false);
  const [policy, setPolicy] = useState<AutomationPolicy>({
    quiet_hours_enabled: false,
    quiet_start_hour: 1,
    quiet_end_hour: 7,
    worker_concurrency: 2,
    reuse_duplicate_ai: true,
    rule_classify_binaries: true,
    within_run_window: true,
  });

  useEffect(() => {
    if (open) {
      api.automationSettings().then(setPolicy).catch(() => {});
    }
  }, [open]);

  const handleSave = async () => {
    setSaving(true);
    try {
      const saved = await api.saveAutomationSettings(policy);
      setPolicy(saved);
      message.success("自动化调度与加速策略已保存");
      await onSaved();
      onClose();
    } catch (e) {
      message.error(`保存失败：${String(e)}`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Drawer
      open={open}
      onClose={onClose}
      width={460}
      title="自动化调度与大规模加速"
      styles={{
        header: { borderBottom: "1px solid var(--ov-border)" },
        body: { padding: 24, background: "var(--ov-bg)" },
      }}
      footer={
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 10 }}>
          <Button shape="round" onClick={onClose}>
            取消
          </Button>
          <Button type="primary" shape="round" loading={saving} onClick={handleSave}>
            保存策略
          </Button>
        </div>
      }
    >
      <Space direction="vertical" size={18} style={{ width: "100%" }}>
        {/* Quiet Hours Card */}
        <div className="ov-card" style={{ padding: 18 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <span style={{ fontSize: 14, fontWeight: 600, display: "inline-flex", alignItems: "center", gap: 8 }}>
              <ClockCircleOutlined style={{ color: "var(--ov-accent)" }} />
              夜间闲时索引窗口
            </span>
            <Switch
              checked={policy.quiet_hours_enabled}
              onChange={(v) => setPolicy({ ...policy, quiet_hours_enabled: v })}
            />
          </div>
          <p style={{ fontSize: 12.5, color: "var(--ov-text-secondary)", margin: "8px 0 14px" }}>
            开启后，仅在指定时段运行后台 DGX 多模态分析，避免白天唤醒 Unraid 机械硬盘或抢占 DGX 算力。
          </p>

          {policy.quiet_hours_enabled && (
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
              <Select
                style={{ flex: 1 }}
                value={policy.quiet_start_hour}
                options={HOUR_OPTIONS}
                onChange={(v) => setPolicy({ ...policy, quiet_start_hour: v })}
              />
              <span style={{ color: "var(--ov-text-tertiary)" }}>至</span>
              <Select
                style={{ flex: 1 }}
                value={policy.quiet_end_hour}
                options={HOUR_OPTIONS}
                onChange={(v) => setPolicy({ ...policy, quiet_end_hour: v })}
              />
            </div>
          )}
        </div>

        {/* Concurrency Card */}
        <div className="ov-card" style={{ padding: 18 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
            <span style={{ fontSize: 14, fontWeight: 600 }}>后台索引并发数</span>
            <span className="ov-tabular" style={{ fontWeight: 700, color: "var(--ov-accent)" }}>
              {policy.worker_concurrency} 并发
            </span>
          </div>
          <Slider
            min={1}
            max={8}
            value={policy.worker_concurrency}
            onChange={(v) => setPolicy({ ...policy, worker_concurrency: v })}
          />
          <div style={{ fontSize: 12, color: "var(--ov-text-tertiary)" }}>
            建议日常使用 2 并发，夜间独享 DGX Spark 时可调至 4–6 并发加速。
          </div>
        </div>

        {/* Smart Acceleration Card */}
        <div className="ov-card" style={{ overflow: "hidden" }}>
          <div style={{ padding: "14px 18px", borderBottom: "1px solid var(--ov-border)", fontWeight: 600, fontSize: 14, display: "flex", alignItems: "center", gap: 8 }}>
            <ThunderboltOutlined style={{ color: "#10b981" }} />
            大规模文件智能加速
          </div>

          <div className="ov-list-row">
            <div style={{ paddingRight: 16 }}>
              <div style={{ fontSize: 13.5, fontWeight: 500 }}>重复文件复用 AI 分析结果</div>
              <div style={{ fontSize: 12, color: "var(--ov-text-secondary)", marginTop: 2 }}>
                相同指纹（size + xxHash）直接克隆摘要、标签与向量，零重复消耗 DGX 算力
              </div>
            </div>
            <Switch
              checked={policy.reuse_duplicate_ai}
              onChange={(v) => setPolicy({ ...policy, reuse_duplicate_ai: v })}
            />
          </div>

          <div className="ov-list-row">
            <div style={{ paddingRight: 16 }}>
              <div style={{ fontSize: 13.5, fontWeight: 500 }}>大镜像 / 安装包自动规则归类</div>
              <div style={{ fontSize: 12, color: "var(--ov-text-secondary)", marginTop: 2 }}>
                对 .img / .iso / .dmg / .exe / .pkg 等大二进制秒级规则打标，不堵塞多模态队列
              </div>
            </div>
            <Switch
              checked={policy.rule_classify_binaries}
              onChange={(v) => setPolicy({ ...policy, rule_classify_binaries: v })}
            />
          </div>
        </div>
      </Space>
    </Drawer>
  );
};
