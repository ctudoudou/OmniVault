import React, { useEffect, useState } from "react";
import {
  App as AntApp,
  Badge,
  Button,
  ConfigProvider,
  Layout,
  Menu,
  Space,
  Tag,
  Tooltip,
  Typography,
  theme,
} from "antd";
import zhCN from "antd/locale/zh_CN";
import {
  BulbFilled,
  BulbOutlined,
  ClusterOutlined,
  CopyOutlined,
  DashboardOutlined,
  DatabaseOutlined,
  FolderOpenOutlined,
  HddOutlined,
  PauseCircleOutlined,
  PlayCircleOutlined,
  ReloadOutlined,
  SearchOutlined,
} from "@ant-design/icons";
import { AIProvider, FileDetail, HealthInfo, OverviewData, WatchedRoot, api } from "./api";
import { FileDetailDrawer } from "./components/FileDetailDrawer";
import { DashboardPage } from "./pages/DashboardPage";
import { DuplicatesPage } from "./pages/DuplicatesPage";
import { ProvidersPage } from "./pages/ProvidersPage";
import { RootsPage } from "./pages/RootsPage";
import { SearchPage } from "./pages/SearchPage";

const { Header, Sider, Content } = Layout;
const { Text, Title } = Typography;

type TabKey = "dashboard" | "search" | "roots" | "duplicates" | "providers";

const PAGE_TITLES: Record<TabKey, string> = {
  dashboard: "存储与索引概览",
  search: "多模态混合语义检索",
  roots: "NAS 存储目录管理",
  duplicates: "精确重复文件分析",
  providers: "AI 算力节点管理",
};

function OmniVaultShell({
  isDark,
  onToggleTheme,
}: {
  isDark: boolean;
  onToggleTheme: () => void;
}) {
  const { message } = AntApp.useApp();
  const [collapsed, setCollapsed] = useState(false);
  const [tab, setTab] = useState<TabKey>("dashboard");
  const [health, setHealth] = useState<HealthInfo | null>(null);
  const [overview, setOverview] = useState<OverviewData | null>(null);
  const [roots, setRoots] = useState<WatchedRoot[]>([]);
  const [providers, setProviders] = useState<AIProvider[]>([]);
  const [selectedFile, setSelectedFile] = useState<FileDetail | null>(null);

  const refreshAll = async () => {
    try {
      const [h, ov, rs, ps] = await Promise.all([
        api.health(),
        api.overview(),
        api.roots(),
        api.providers(),
      ]);
      setHealth(h);
      setOverview(ov);
      setRoots(rs);
      setProviders(ps);
    } catch (e) {
      message.error(`刷新数据失败: ${String(e)}`);
    }
  };

  useEffect(() => {
    refreshAll();
    const timer = setInterval(() => {
      api.overview().then(setOverview).catch(() => {});
      api.health().then(setHealth).catch(() => {});
    }, 5000);
    return () => clearInterval(timer);
  }, []);

  const handleOpenFile = async (fileId: number) => {
    try {
      const detail = await api.fileDetail(fileId);
      setSelectedFile(detail);
    } catch (e) {
      message.error(`读取文件详情失败: ${String(e)}`);
    }
  };

  const toggleWorker = async () => {
    if (!health) return;
    const res = health.worker_paused ? await api.resumeWorker() : await api.pauseWorker();
    setHealth({ ...health, worker_paused: res.worker_paused });
    message.info(res.worker_paused ? "已暂停后台多模态索引" : "已恢复后台多模态索引");
  };

  const queuedJobs = overview?.jobs?.queued || 0;

  return (
    <Layout style={{ minHeight: "100vh" }}>
      <Sider
        collapsible
        collapsed={collapsed}
        onCollapse={setCollapsed}
        width={236}
        theme={isDark ? "dark" : "light"}
        style={{
          borderRight: isDark ? "1px solid rgba(148,163,184,0.12)" : "1px solid #e2e8f0",
        }}
      >
        {/* Brand */}
        <div
          style={{
            height: 64,
            display: "flex",
            alignItems: "center",
            gap: 10,
            padding: collapsed ? "0 20px" : "0 20px",
            borderBottom: isDark ? "1px solid rgba(148,163,184,0.1)" : "1px solid #f1f5f9",
          }}
        >
          <div
            style={{
              width: 34,
              height: 34,
              borderRadius: 10,
              background: "linear-gradient(135deg, #6366f1, #06b6d4)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              flexShrink: 0,
              color: "#fff",
              fontSize: 18,
            }}
          >
            <HddOutlined />
          </div>
          {!collapsed && (
            <div style={{ lineHeight: 1.2 }}>
              <div style={{ fontWeight: 700, fontSize: 16, letterSpacing: "-0.02em" }}>OmniVault</div>
              <Text type="secondary" style={{ fontSize: 11 }}>
                NAS 多模态整理引擎
              </Text>
            </div>
          )}
        </div>

        <Menu
          mode="inline"
          selectedKeys={[tab]}
          onClick={({ key }) => setTab(key as TabKey)}
          style={{ borderRight: 0, marginTop: 8 }}
          items={[
            { key: "dashboard", icon: <DashboardOutlined />, label: "存储概览" },
            { key: "search", icon: <SearchOutlined />, label: "语义检索" },
            { key: "roots", icon: <FolderOpenOutlined />, label: "NAS 目录" },
            { key: "duplicates", icon: <CopyOutlined />, label: "重复分析" },
            { key: "providers", icon: <ClusterOutlined />, label: "AI 算力节点" },
          ]}
        />

        {!collapsed && (
          <div
            style={{
              position: "absolute",
              bottom: 58,
              left: 14,
              right: 14,
              padding: 12,
              borderRadius: 10,
              background: isDark ? "rgba(30, 41, 59, 0.6)" : "#f8fafc",
              border: isDark ? "1px solid rgba(148,163,184,0.14)" : "1px solid #e2e8f0",
            }}
          >
            <Space direction="vertical" size={8} style={{ width: "100%" }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <Text type="secondary" style={{ fontSize: 12 }}>
                  <DatabaseOutlined /> 数据库
                </Text>
                <Tag color="geekblue" style={{ marginInlineEnd: 0, textTransform: "uppercase" }}>
                  {health?.db_backend || "..."}
                </Tag>
              </div>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <Text type="secondary" style={{ fontSize: 12 }}>
                  排队任务
                </Text>
                <Badge count={queuedJobs} showZero color={queuedJobs > 0 ? "#f59e0b" : "#10b981"} />
              </div>
              <Button
                block
                size="small"
                icon={health?.worker_paused ? <PlayCircleOutlined /> : <PauseCircleOutlined />}
                onClick={toggleWorker}
              >
                {health?.worker_paused ? "恢复后台索引" : "暂停后台索引"}
              </Button>
            </Space>
          </div>
        )}
      </Sider>

      <Layout>
        <Header
          style={{
            padding: "0 24px",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            background: isDark ? "#0f172a" : "#ffffff",
            borderBottom: isDark ? "1px solid rgba(148,163,184,0.12)" : "1px solid #e2e8f0",
          }}
        >
          <Title level={4} style={{ margin: 0 }}>
            {PAGE_TITLES[tab]}
          </Title>

          <Space size="middle">
            <Tag
              color={health?.worker_paused ? "warning" : "processing"}
              style={{ marginInlineEnd: 0 }}
            >
              {health?.worker_paused ? "后台索引已暂停" : `索引服务运行中 · 队列 ${queuedJobs}`}
            </Tag>
            <Tooltip title="手动刷新">
              <Button icon={<ReloadOutlined />} onClick={refreshAll} />
            </Tooltip>
            <Tooltip title={isDark ? "切换浅色主题" : "切换深色主题"}>
              <Button
                icon={isDark ? <BulbFilled style={{ color: "#facc15" }} /> : <BulbOutlined />}
                onClick={onToggleTheme}
              />
            </Tooltip>
          </Space>
        </Header>

        <Content style={{ padding: 24, maxWidth: 1440, width: "100%", margin: "0 auto" }}>
          {tab === "dashboard" && (
            <DashboardPage overview={overview} onSelectFile={handleOpenFile} />
          )}
          {tab === "search" && <SearchPage onSelectFile={handleOpenFile} />}
          {tab === "roots" && <RootsPage roots={roots} onRefresh={refreshAll} />}
          {tab === "duplicates" && <DuplicatesPage />}
          {tab === "providers" && <ProvidersPage providers={providers} onRefresh={refreshAll} />}
        </Content>
      </Layout>

      <FileDetailDrawer file={selectedFile} onClose={() => setSelectedFile(null)} />
    </Layout>
  );
}

export default function App() {
  const [isDark, setIsDark] = useState(true);

  return (
    <ConfigProvider
      locale={zhCN}
      theme={{
        algorithm: isDark ? theme.darkAlgorithm : theme.defaultAlgorithm,
        token: {
          colorPrimary: "#6366f1",
          borderRadius: 10,
          ...(isDark
            ? {
                colorBgBase: "#0b1120",
                colorBgContainer: "#111827",
                colorBgElevated: "#1e293b",
              }
            : {}),
        },
        components: {
          Layout: {
            siderBg: isDark ? "#0f172a" : "#ffffff",
            bodyBg: isDark ? "#0b1120" : "#f1f5f9",
          },
        },
      }}
    >
      <AntApp>
        <OmniVaultShell isDark={isDark} onToggleTheme={() => setIsDark((v) => !v)} />
      </AntApp>
    </ConfigProvider>
  );
}
