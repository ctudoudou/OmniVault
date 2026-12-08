import React, { useState } from "react";
import {
  App as AntApp,
  Button,
  Card,
  Form,
  Input,
  Modal,
  Popconfirm,
  Radio,
  Select,
  Space,
  Table,
  Tag,
  Typography,
} from "antd";
import {
  DeleteOutlined,
  FolderAddOutlined,
  SafetyCertificateOutlined,
  SyncOutlined,
} from "@ant-design/icons";
import { WatchedRoot, api } from "../api";

const { Text } = Typography;

const PRIVACY_LABELS: Record<string, { label: string; color: string }> = {
  local_only: { label: "仅本地 DGX", color: "green" },
  local_preferred: { label: "优先本地", color: "cyan" },
  cloud_preferred: { label: "优先云端", color: "blue" },
};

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
    const hide = message.loading(`正在增量扫描 ${r.name}...`, 0);
    try {
      const res = await api.scanRoot(r.id);
      hide();
      message.success(
        `${r.name} 扫描完成：新增 ${res.added}，更新 ${res.updated}，未变 ${res.unchanged}，移除 ${res.deleted}`
      );
      await onRefresh();
    } catch (e) {
      hide();
      message.error(`扫描失败：${String(e)}`);
    } finally {
      setScanningId(null);
    }
  };

  return (
    <Card
      bordered={false}
      title="NAS 存储目录管理"
      extra={
        <Button type="primary" icon={<FolderAddOutlined />} onClick={() => setOpen(true)}>
          添加 NAS 目录
        </Button>
      }
    >
      <Table
        rowKey="id"
        dataSource={roots}
        pagination={false}
        columns={[
          {
            title: "名称",
            dataIndex: "name",
            render: (name: string) => <Text strong>{name}</Text>,
          },
          {
            title: "容器内挂载路径",
            dataIndex: "path",
            render: (p: string) => <Text code>{p}</Text>,
          },
          {
            title: "权限模式",
            dataIndex: "access_mode",
            width: 100,
            render: (m: string) => (
              <Tag color={m === "ro" ? "default" : "warning"}>{m === "ro" ? "只读 RO" : "可写 RW"}</Tag>
            ),
          },
          {
            title: "AI 隐私策略",
            dataIndex: "privacy_policy",
            width: 150,
            render: (p: string) => {
              const meta = PRIVACY_LABELS[p] || { label: p, color: "default" };
              return (
                <Tag icon={<SafetyCertificateOutlined />} color={meta.color}>
                  {meta.label}
                </Tag>
              );
            },
          },
          {
            title: "上次扫描时间",
            dataIndex: "last_scanned_at",
            width: 180,
            render: (t: string | null) =>
              t ? new Date(t).toLocaleString("zh-CN") : <Text type="secondary">尚未扫描</Text>,
          },
          {
            title: "操作",
            width: 190,
            align: "right",
            render: (_: unknown, r: WatchedRoot) => (
              <Space>
                <Button
                  type="primary"
                  ghost
                  size="small"
                  icon={<SyncOutlined spin={scanningId === r.id} />}
                  loading={scanningId === r.id}
                  onClick={() => handleScan(r)}
                >
                  增量扫描
                </Button>
                <Popconfirm
                  title="确认移除该目录记录？"
                  description="仅移除 OmniVault 索引，不会删除 NAS 原始文件。"
                  onConfirm={async () => {
                    await api.deleteRoot(r.id);
                    message.success("已移除目录");
                    await onRefresh();
                  }}
                >
                  <Button size="small" danger icon={<DeleteOutlined />} />
                </Popconfirm>
              </Space>
            ),
          },
        ]}
      />

      <Modal
        title="添加 NAS 存储目录"
        open={open}
        onCancel={() => setOpen(false)}
        onOk={handleCreate}
        confirmLoading={submitting}
        okText="保存"
      >
        <Form
          form={form}
          layout="vertical"
          initialValues={{
            path: "/data/user/",
            access_mode: "ro",
            privacy_policy: "local_only",
          }}
        >
          <Form.Item name="name" label="目录名称" rules={[{ required: true, message: "请输入名称" }]}>
            <Input placeholder="例如：家庭照片 / 工作文档" />
          </Form.Item>
          <Form.Item
            name="path"
            label="容器内路径"
            extra="Unraid /mnt/user 已只读挂载到容器内 /data/user，可直接填子目录如 /data/user/photos"
            rules={[{ required: true, message: "请输入路径" }]}
          >
            <Input placeholder="/data/user/photos" />
          </Form.Item>
          <Form.Item name="access_mode" label="挂载权限">
            <Radio.Group>
              <Radio.Button value="ro">只读分析 (RO · 推荐)</Radio.Button>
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
        </Form>
      </Modal>
    </Card>
  );
};
