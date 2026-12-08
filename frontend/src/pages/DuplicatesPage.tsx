import React, { useEffect, useState } from "react";
import { Card, Col, Empty, List, Row, Space, Spin, Statistic, Tag, Typography } from "antd";
import { CopyOutlined, DeleteRowOutlined } from "@ant-design/icons";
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
    <Space direction="vertical" size="large" style={{ width: "100%" }}>
      <Row gutter={[16, 16]}>
        <Col xs={24} sm={12}>
          <Card bordered={false}>
            <Statistic
              title="精确重复文件簇"
              value={groups.length}
              prefix={<CopyOutlined style={{ color: "#6366f1" }} />}
            />
          </Card>
        </Col>
        <Col xs={24} sm={12}>
          <Card bordered={false}>
            <Statistic
              title="预计可释放空间"
              value={formatBytes(totalReclaimable)}
              prefix={<DeleteRowOutlined style={{ color: "#f59e0b" }} />}
            />
          </Card>
        </Col>
      </Row>

      <Spin spinning={loading}>
        {groups.length === 0 ? (
          <Card bordered={false}>
            <Empty description="暂未检测到精确重复文件" />
          </Card>
        ) : (
          <Space direction="vertical" size="middle" style={{ width: "100%" }}>
            {groups.map((g) => (
              <Card
                key={g.fast_hash}
                size="small"
                bordered={false}
                title={
                  <Space>
                    <Text code style={{ fontSize: 12 }}>
                      xxHash: {g.fast_hash}
                    </Text>
                    <Tag color="blue">单文件 {formatBytes(g.size)}</Tag>
                  </Space>
                }
                extra={
                  <Tag color="warning">
                    {g.count} 份重复 · 可释放 {formatBytes(g.reclaimable_bytes)}
                  </Tag>
                }
              >
                <List
                  size="small"
                  dataSource={g.files}
                  renderItem={(f) => (
                    <List.Item>
                      <Text copyable style={{ fontSize: 13 }}>
                        {f.rel_path}
                      </Text>
                    </List.Item>
                  )}
                />
              </Card>
            ))}
          </Space>
        )}
      </Spin>
    </Space>
  );
};
