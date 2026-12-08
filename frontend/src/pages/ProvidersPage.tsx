import React, { useState } from "react";
import {
  App as AntApp,
  Button,
  Card,
  Col,
  Descriptions,
  Empty,
  Form,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Row,
  Space,
  Switch,
  Tag,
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
    <Space direction="vertical" size="large" style={{ width: "100%" }}>
      <Card
        bordered={false}
        title="AI 算力节点管理（DGX Spark / 外部 OpenAI 兼容服务）"
        extra={
          <Space>
            <Button type="primary" icon={<ThunderboltOutlined />} onClick={() => openPreset("dgx")}>
              添加 DGX Spark 预设
            </Button>
            <Button icon={<PlusOutlined />} onClick={() => openPreset("cloud")}>
              添加云端 API
            </Button>
          </Space>
        }
      >
        {providers.length === 0 ? (
          <Empty description="尚未配置任何 AI 算力节点，请点击右上角添加 DGX Spark 或云端 API" />
        ) : (
          <Row gutter={[16, 16]}>
            {providers.map((p) => (
              <Col xs={24} lg={12} key={p.id}>
                <Card
                  type="inner"
                  title={
                    <Space>
                      {p.is_local ? (
                        <ThunderboltOutlined style={{ color: "#10b981" }} />
                      ) : (
                        <CloudOutlined style={{ color: "#38bdf8" }} />
                      )}
                      <span>{p.name}</span>
                      <Tag color={p.is_local ? "green" : "blue"}>
                        {p.is_local ? "本地私有" : "外部云端"}
                      </Tag>
                    </Space>
                  }
                  extra={
                    <Space>
                      <Button
                        size="small"
                        icon={<ApiOutlined />}
                        loading={testingId === p.id}
                        onClick={() => handleTest(p)}
                      >
                        测试连通性
                      </Button>
                      <Popconfirm
                        title="确认删除该 AI 算力节点？"
                        onConfirm={async () => {
                          await api.deleteProvider(p.id);
                          message.success("已删除节点");
                          await onRefresh();
                        }}
                      >
                        <Button size="small" danger icon={<DeleteOutlined />} />
                      </Popconfirm>
                    </Space>
                  }
                >
                  <Descriptions size="small" column={2}>
                    <Descriptions.Item label="Base URL" span={2}>
                      <Text code copyable style={{ fontSize: 12 }}>
                        {p.base_url}
                      </Text>
                    </Descriptions.Item>
                    <Descriptions.Item label="VLM 模型">
                      {p.vlm_model ? <Tag color="purple">{p.vlm_model}</Tag> : "-"}
                    </Descriptions.Item>
                    <Descriptions.Item label="Embedding 模型">
                      {p.embedding_model ? <Tag color="cyan">{p.embedding_model}</Tag> : "-"}
                    </Descriptions.Item>
                    <Descriptions.Item label="ASR 模型">
                      {p.asr_model ? <Tag color="magenta">{p.asr_model}</Tag> : "-"}
                    </Descriptions.Item>
                    <Descriptions.Item label="最大并发">{p.max_concurrency}</Descriptions.Item>
                  </Descriptions>
                </Card>
              </Col>
            ))}
          </Row>
        )}
      </Card>

      <Modal
        title="配置 AI 算力节点"
        open={open}
        onCancel={() => setOpen(false)}
        onOk={handleSave}
        confirmLoading={submitting}
        width={560}
        okText="保存节点"
      >
        <Form form={form} layout="vertical">
          <Row gutter={12}>
            <Col span={12}>
              <Form.Item name="name" label="节点名称" rules={[{ required: true }]}>
                <Input />
              </Form.Item>
            </Col>
            <Col span={12}>
              <Form.Item name="max_concurrency" label="最大并发数">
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
                <Input placeholder="qwen3.8-27b / omnivault-vlm" />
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
              <Form.Item name="embedding_model" label="Embedding 向量模型">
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
    </Space>
  );
};
