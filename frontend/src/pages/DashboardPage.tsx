import React from "react";
import { Card, Col, Empty, Progress, Row, Space, Statistic, Table, Tag, Tooltip, Typography } from "antd";
import {
  ClockCircleOutlined,
  CloudServerOutlined,
  FileSearchOutlined,
  HddOutlined,
  RobotOutlined,
  SafetyCertificateOutlined,
} from "@ant-design/icons";
import { OverviewData, formatBytes } from "../api";
import { CATEGORY_META } from "../components/FileDetailDrawer";

const { Text } = Typography;

const PROGRESS_COLORS: Record<string, string> = {
  image: "#06b6d4",
  video: "#a855f7",
  audio: "#ec4899",
  document: "#3b82f6",
  ebook: "#eab308",
  code: "#22c55e",
  archive: "#f97316",
  other: "#64748b",
};

interface Props {
  overview: OverviewData | null;
  onSelectFile: (fileId: number) => void;
}

export const DashboardPage: React.FC<Props> = ({ overview, onSelectFile }) => {
  const analyzedCount =
    (overview?.by_status?.analyzed || 0) + (overview?.by_status?.embedded || 0);
  const queuedCount = overview?.jobs?.queued || 0;

  return (
    <Space direction="vertical" size="large" style={{ width: "100%" }}>
      {/* KPI Cards */}
      <Row gutter={[16, 16]}>
        <Col xs={24} sm={12} lg={6}>
          <Card bordered={false} hoverable>
            <Statistic
              title="已索引文件总数"
              value={overview?.total_files || 0}
              prefix={<FileSearchOutlined style={{ color: "#6366f1" }} />}
            />
          </Card>
        </Col>
        <Col xs={24} sm={12} lg={6}>
          <Card bordered={false} hoverable>
            <Statistic
              title="已纳入管理空间"
              value={formatBytes(overview?.total_bytes || 0)}
              prefix={<HddOutlined style={{ color: "#06b6d4" }} />}
            />
          </Card>
        </Col>
        <Col xs={24} sm={12} lg={6}>
          <Card bordered={false} hoverable>
            <Statistic
              title="AI 多模态已识别"
              value={analyzedCount}
              prefix={<RobotOutlined style={{ color: "#10b981" }} />}
            />
          </Card>
        </Col>
        <Col xs={24} sm={12} lg={6}>
          <Card bordered={false} hoverable>
            <Statistic
              title="后台排队任务"
              value={queuedCount}
              prefix={<ClockCircleOutlined style={{ color: "#f59e0b" }} />}
            />
          </Card>
        </Col>
      </Row>

      {/* Main Analytics Grid */}
      <Row gutter={[16, 16]}>
        <Col xs={24} lg={11}>
          <Card title="按文件类型空间分布" bordered={false} style={{ height: "100%" }}>
            {overview && overview.by_category.length > 0 ? (
              <Space direction="vertical" size="middle" style={{ width: "100%" }}>
                {overview.by_category.map((c) => {
                  const meta = CATEGORY_META[c.category] || CATEGORY_META.other;
                  const pct = overview.total_bytes
                    ? Math.max(1, Math.round((c.bytes / overview.total_bytes) * 100))
                    : 0;
                  return (
                    <div key={c.category}>
                      <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 4 }}>
                        <Space size={6}>
                          <Tag color={meta.color} style={{ marginInlineEnd: 0 }}>
                            {meta.label}
                          </Tag>
                          <Text type="secondary" style={{ fontSize: 12 }}>
                            {c.count.toLocaleString()} 个文件
                          </Text>
                        </Space>
                        <Text strong style={{ fontSize: 12, fontVariantNumeric: "tabular-nums" }}>
                          {formatBytes(c.bytes)} ({pct}%)
                        </Text>
                      </div>
                      <Progress
                        percent={pct}
                        showInfo={false}
                        strokeColor={PROGRESS_COLORS[c.category] || "#6366f1"}
                        size="small"
                      />
                    </div>
                  );
                })}
              </Space>
            ) : (
              <Empty description="暂无索引数据，请先在「NAS 目录」中执行增量扫描" />
            )}
          </Card>
        </Col>

        <Col xs={24} lg={13}>
          <Card title="最大文件 Top 10" bordered={false} style={{ height: "100%" }}>
            <Table
              size="small"
              rowKey="id"
              pagination={false}
              dataSource={overview?.largest_files || []}
              locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无文件记录" /> }}
              onRow={(rec) => ({
                onClick: () => onSelectFile(rec.id),
                style: { cursor: "pointer" },
              })}
              columns={[
                {
                  title: "文件名",
                  dataIndex: "filename",
                  ellipsis: true,
                  render: (name: string, rec) => (
                    <Tooltip title={rec.rel_path}>
                      <Text strong>{name}</Text>
                    </Tooltip>
                  ),
                },
                {
                  title: "类型",
                  dataIndex: "category",
                  width: 90,
                  render: (cat: string) => {
                    const meta = CATEGORY_META[cat] || CATEGORY_META.other;
                    return <Tag color={meta.color}>{meta.label}</Tag>;
                  },
                },
                {
                  title: "大小",
                  dataIndex: "size",
                  width: 110,
                  align: "right",
                  render: (sz: number) => (
                    <Text code style={{ fontVariantNumeric: "tabular-nums" }}>
                      {formatBytes(sz)}
                    </Text>
                  ),
                },
              ]}
            />
          </Card>
        </Col>
      </Row>

      {/* Mounted Roots Overview */}
      {overview && overview.by_root.length > 0 && (
        <Card title={<Space><CloudServerOutlined />已接入 NAS 存储目录</Space>} bordered={false}>
          <Row gutter={[12, 12]}>
            {overview.by_root.map((r) => (
              <Col xs={24} sm={12} lg={8} key={r.root_id}>
                <Card size="small" type="inner">
                  <Space direction="vertical" size={4} style={{ width: "100%" }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                      <Text strong>{r.name}</Text>
                      <Tag icon={<SafetyCertificateOutlined />} color="green">
                        {r.privacy_policy}
                      </Tag>
                    </div>
                    <Text type="secondary" code style={{ fontSize: 11 }}>
                      {r.path}
                    </Text>
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      {r.count.toLocaleString()} 文件 · {formatBytes(r.bytes)}
                    </Text>
                  </Space>
                </Card>
              </Col>
            ))}
          </Row>
        </Card>
      )}
    </Space>
  );
};
