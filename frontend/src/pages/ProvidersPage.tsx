import React, { useState } from "react";
import {
  App as AntApp,
  Button,
  Col,
  Empty,
  Form,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Row,
  Space,
  Switch,
  Typography,
} from "antd";
import {
  ApiOutlined,
  CloudOutlined,
  DeleteOutlined,
  PlusOutlined,
  ThunderboltOutlined,
} from "@ant-design/icons";
import { AIProvider, api } from "../api";

const { Text } = Typography;

interface Props {
  providers: AIProvider[];
  onRefresh: () => Promise<void>;
}

export const ProvidersPage: React.FC<Props> = ({ providers, onRefresh }) => {
  const { message, notification } = AntApp.useApp();
  const [open, setOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [testingId, setTestingId] = useState<number | null>(null);
  const [latencies, setLatencies] = useState<Record<number, { ok: boolean; ms: number }>>({});
  const [form] = Form.useForm();

  const openPreset = (type: "dgx" | "cloud") => {
    if (type === "dgx") {
      form.setFieldsValue({
        name: "DGX-Spark-Local",
        base_url: "http://192.168.8.66:8080/v1",
        api_key: "",
        vlm_model: "qwen3.8-27b",
        llm_model: "qwen3.8-27b",
        embedding_model: "omnivault-embed",
        asr_model: "",
        is_local: true,
        max_concurrency: 4,
      });
    } else {
      form.setFieldsValue({
        name: "External-OpenAI",
        base_url: "https://api.openai.com/v1",
        api_key: "",
        vlm_model: "gpt-4o-mini",
        llm_model: "gpt-4o-mini",
        embedding_model: "text-embedding-3-small",
        asr_model: "",
        is_local: false,
        max_concurrency: 2,
      });
    }
    setOpen(true);
  };

  const handleSave = async () => {
    const vals = await form.validateFields();
    setSubmitting(true);
    try {
      await api.addProvider(vals);
      message.success(`已添加 AI 节点：${vals.name}`);
      setOpen(false);
      await onRefresh();
    } catch (e) {
      message.error(`添加失败：${String(e)}`);
    } finally {
      setSubmitting(false);
    }
  };

  const handleTest = async (p: AIProvider) => {
    setTestingId(p.id);
    try {
      const res = await api.testProvider(p.id);
      setLatencies((prev) => ({ ...prev, [p.id]: { ok: res.ok, ms: res.latency_ms } }));
      if (res.ok) {
        notification.success({
          message: `${p.name} 连接正常 (${res.latency_ms} ms)`,
          description: `可用模型：${(res.models || []).join(", ") || "已响应"}`,
        });
      } else {
        notification.error({
          message: `${p.name} 连接失败 (${res.latency_ms} ms)`,
          description: res.error,
        });
      }
    } finally {
      setTestingId(null);
    }
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 22 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end", flexWrap: "wrap", gap: 12 }}>
        <div>
          <h1 style={{ margin: 0, fontSize: 28, fontWeight: 700, letterSpacing: "-0.03em" }}>
            AI 算力节点
          </h1>
          <p style={{ margin: "6px 0 0", fontSize: 14, color: "var(--ov-text-secondary)" }}>
            统一 OpenAI 兼容协议，支持本地 Nvidia DGX Spark 私有算力与外部云端大模型协同
          </p>
        </div>
        <Space>
          <Button shape="round" size="large" icon={<PlusOutlined />} onClick={() => openPreset("cloud")}>
            云端 API
          </Button>
          <Button
            type="primary"
            shape="round"
            size="large"
            icon={<ThunderboltOutlined />}
            onClick={() => openPreset("dgx")}
          >
            添加 DGX Spark
          </Button>
        </Space>
      </div>

      {providers.length === 0 ? (
        <div className="ov-card" style={{ padding: 56 }}>
          <Empty description="尚未配置任何 AI 算力节点" />
        </div>
      ) : (
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fill, minmax(400px, 1fr))",
            gap: 18,
          }}
        >
          {providers.map((p) => {
            const ping = latencies[p.id];
            return (
              <div key={p.id} className="ov-card ov-card-hover" style={{ padding: 22 }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
                    <div
                      style={{
                        width: 44,
                        height: 44,
                        borderRadius: 12,
                        background: p.is_local ? "rgba(16, 185, 129, 0.12)" : "rgba(0, 113, 227, 0.12)",
                        color: p.is_local ? "#10b981" : "#0071e3",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        fontSize: 20,
                      }}
                    >
                      {p.is_local ? <ThunderboltOutlined /> : <CloudOutlined />}
                    </div>
                    <div>
                      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                        <span style={{ fontSize: 16, fontWeight: 600 }}>{p.name}</span>
                        <span
                          style={{
                            fontSize: 11,
                            fontWeight: 600,
                            padding: "2px 8px",
                            borderRadius: 999,
                            background: p.is_local ? "rgba(16, 185, 129, 0.12)" : "rgba(0, 113, 227, 0.12)",
                            color: p.is_local ? "#10b981" : "#0071e3",
                          }}
                        >
                          {p.is_local ? "本地私有" : "外部云端"}
                        </span>
                      </div>
                      <Text
                        copyable
                        style={{
                          fontSize: 12,
                          color: "var(--ov-text-tertiary)",
                          fontFamily: "ui-monospace, Menlo, monospace",
                        }}
                      >
                        {p.base_url}
                      </Text>
                    </div>
                  </div>

                  <Popconfirm
                    title="删除该算力节点？"
                    onConfirm={async () => {
                      await api.deleteProvider(p.id);
                      message.success("已删除节点");
                      await onRefresh();
                    }}
                  >
                    <Button type="text" danger icon={<DeleteOutlined />} />
                  </Popconfirm>
                </div>

                {/* Model capability chips */}
                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns: "1fr 1fr",
                    gap: 10,
                    marginTop: 18,
                    padding: 14,
                    borderRadius: 12,
                    background: "var(--ov-surface-2)",
                  }}
                >
                  <div>
                    <div style={{ fontSize: 11, color: "var(--ov-text-tertiary)" }}>VLM / LLM 模型</div>
                    <div style={{ fontSize: 13, fontWeight: 600, marginTop: 2 }}>
                      {p.vlm_model || p.llm_model || "未配置"}
                    </div>
                  </div>
                  <div>
                    <div style={{ fontSize: 11, color: "var(--ov-text-tertiary)" }}>Embedding 模型</div>
                    <div style={{ fontSize: 13, fontWeight: 600, marginTop: 2 }}>
                      {p.embedding_model || "未配置"}
                    </div>
                  </div>
                </div>

                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    marginTop: 16,
                  }}
                >
                  <span style={{ fontSize: 12, color: "var(--ov-text-tertiary)" }}>
                    最大并发 {p.max_concurrency}
                    {ping && (
                      <span
                        className="ov-tabular"
                        style={{
                          marginLeft: 10,
                          color: ping.ok ? "#10b981" : "#ef4444",
                          fontWeight: 600,
                        }}
                      >
                        ● {ping.ok ? `${ping.ms} ms` : "连接失败"}
                      </span>
                    )}
                  </span>

                  <Button
                    shape="round"
                    size="small"
                    icon={<ApiOutlined />}
                    loading={testingId === p.id}
                    onClick={() => handleTest(p)}
                  >
                    测试连通性
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <Modal
        title="配置 AI 算力节点"
        open={open}
        onCancel={() => setOpen(false)}
        onOk={handleSave}
        confirmLoading={submitting}
        width={540}
        okText="保存节点"
      >
        <Form form={form} layout="vertical">
          <Row gutter={12}>
            <Col span={14}>
              <Form.Item name="name" label="节点名称" rules={[{ required: true }]}>
                <Input />
              </Form.Item>
            </Col>
            <Col span={10}>
              <Form.Item name="max_concurrency" label="最大并发">
                <InputNumber min={1} max={32} style={{ width: "100%" }} />
              </Form.Item>
            </Col>
          </Row>
          <Form.Item name="base_url" label="OpenAI 兼容 Base URL" rules={[{ required: true }]}>
            <Input placeholder="http://192.168.8.66:8080/v1" />
          </Form.Item>
          <Form.Item name="api_key" label="API Key">
            <Input.Password placeholder="Bearer Token" />
          </Form.Item>
          <Row gutter={12}>
            <Col span={12}>
              <Form.Item name="vlm_model" label="VLM 图文模型">
                <Input placeholder="qwen3.8-27b" />
              </Form.Item>
            </Col>
            <Col span={12}>
              <Form.Item name="llm_model" label="LLM 文本模型">
                <Input placeholder="qwen3.8-27b" />
              </Form.Item>
            </Col>
          </Row>
          <Row gutter={12}>
            <Col span={12}>
              <Form.Item name="embedding_model" label="Embedding 模型">
                <Input placeholder="omnivault-embed" />
              </Form.Item>
            </Col>
            <Col span={12}>
              <Form.Item name="asr_model" label="ASR 语音模型（可选）">
                <Input placeholder="omnivault-asr" />
              </Form.Item>
            </Col>
          </Row>
          <Form.Item name="is_local" label="本地私有节点（服务 local_only 隐私目录）" valuePropName="checked">
            <Switch />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
};
