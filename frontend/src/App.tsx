import React, { useEffect, useRef, useState } from "react";
import { App as AntApp, Button, ConfigProvider, Tooltip, theme } from "antd";
import zhCN from "antd/locale/zh_CN";
import {
  CloseCircleFilled,
  ClusterOutlined,
  CopyOutlined,
  DatabaseOutlined,
  FolderOpenOutlined,
  HddOutlined,
  MoonOutlined,
  PartitionOutlined,
  PauseCircleOutlined,
  PieChartOutlined,
  PlayCircleOutlined,
  ReloadOutlined,
  SearchOutlined,
  SettingOutlined,
  SunOutlined,
} from "@ant-design/icons";
import { AIProvider, FileDetail, HealthInfo, OverviewData, WatchedRoot, api } from "./api";
import { AutomationSettingsDrawer } from "./components/AutomationSettingsDrawer";
import { FileDetailDrawer } from "./components/FileDetailDrawer";
import { DashboardPage } from "./pages/DashboardPage";
import { DuplicatesPage } from "./pages/DuplicatesPage";
import { OrganizePage } from "./pages/OrganizePage";
import { ProvidersPage } from "./pages/ProvidersPage";
import { RootsPage } from "./pages/RootsPage";
import { SearchPage } from "./pages/SearchPage";

class PageErrorBoundary extends React.Component<
  { children: React.ReactNode; resetKey: string },
  { hasError: boolean; errorMsg: string }
> {
  constructor(props: { children: React.ReactNode; resetKey: string }) {
    super(props);
    this.state = { hasError: false, errorMsg: "" };
  }

  static getDerivedStateFromError(error: Error) {
    return { hasError: true, errorMsg: error?.message || String(error) };
  }

  componentDidUpdate(prevProps: { resetKey: string }) {
    if (prevProps.resetKey !== this.props.resetKey && this.state.hasError) {
      this.setState({ hasError: false, errorMsg: "" });
    }
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="ov-card" style={{ padding: 40, textAlign: "center" }}>
          <h3 style={{ margin: "0 0 8px" }}>页面加载遇到异常</h3>
          <p style={{ color: "var(--ov-text-secondary)", fontSize: 13 }}>{this.state.errorMsg}</p>
          <Button
            type="primary"
            shape="round"
            onClick={() => this.setState({ hasError: false, errorMsg: "" })}
          >
            重试加载
          </Button>
        </div>
      );
    }
    return this.props.children;
  }
}

type TabKey = "dashboard" | "search" | "roots" | "organize" | "duplicates" | "providers";

const NAV_ITEMS: { key: TabKey; label: string; icon: React.ReactNode }[] = [
  { key: "dashboard", label: "存储概览", icon: <PieChartOutlined /> },
  { key: "search", label: "智能检索", icon: <SearchOutlined /> },
  { key: "organize", label: "整理工作台", icon: <PartitionOutlined /> },
  { key: "duplicates", label: "去重与优化", icon: <CopyOutlined /> },
  { key: "roots", label: "NAS 目录", icon: <FolderOpenOutlined /> },
  { key: "providers", label: "AI 算力", icon: <ClusterOutlined /> },
];

function OmniVaultShell({
  isDark,
  onToggleTheme,
}: {
  isDark: boolean;
  onToggleTheme: () => void;
}) {
  const { message } = AntApp.useApp();
  const [tab, setTab] = useState<TabKey>("dashboard");
  const [searchInput, setSearchInput] = useState("");
  const [activeQuery, setActiveQuery] = useState("");
  const [health, setHealth] = useState<HealthInfo | null>(null);
  const [overview, setOverview] = useState<OverviewData | null>(null);
  const [roots, setRoots] = useState<WatchedRoot[]>([]);
  const [providers, setProviders] = useState<AIProvider[]>([]);
  const [selectedFile, setSelectedFile] = useState<FileDetail | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);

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
      api.roots().then(setRoots).catch(() => {});
    }, 5000);
    return () => clearInterval(timer);
  }, []);

  // Global Cmd+K / Ctrl+K Spotlight shortcut
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const handleOpenFile = async (fileId: number) => {
    try {
      const detail = await api.fileDetail(fileId);
      setSelectedFile(detail);
    } catch (e) {
      message.error(`读取文件详情失败: ${String(e)}`);
    }
  };

  const handleSpotlightSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setActiveQuery(searchInput.trim());
    setTab("search");
  };

  const toggleWorker = async () => {
    if (!health) return;
    const res = health.worker_paused ? await api.resumeWorker() : await api.pauseWorker();
    setHealth({ ...health, worker_paused: res.worker_paused });
    message.info(res.worker_paused ? "已暂停后台多模态索引" : "已恢复后台多模态索引");
  };

  const queuedJobs = overview?.jobs?.queued || 0;

  return (
    <div style={{ display: "flex", minHeight: "100vh", background: "var(--ov-bg)" }}>
      {/* Frosted macOS Finder Sidebar */}
      <aside
        className="ov-sidebar"
        style={{
          width: 244,
          flexShrink: 0,
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          padding: "18px 14px",
          position: "sticky",
          top: 0,
          height: "100vh",
        }}
      >
        <div>
          {/* Brand */}
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 11,
              padding: "6px 10px 22px",
            }}
          >
            <div
              style={{
                width: 34,
                height: 34,
                borderRadius: 10,
                background: "linear-gradient(145deg, #0071e3, #5e5ce6)",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                color: "#fff",
                fontSize: 17,
                boxShadow: "0 4px 12px rgba(0, 113, 227, 0.28)",
              }}
            >
              <HddOutlined />
            </div>
            <div style={{ lineHeight: 1.15 }}>
              <div style={{ fontWeight: 700, fontSize: 16, letterSpacing: "-0.025em" }}>
                OmniVault
              </div>
              <div style={{ fontSize: 11, color: "var(--ov-text-tertiary)", marginTop: 2 }}>
                智能磁盘空间与多模态库
              </div>
            </div>
          </div>

          {/* Navigation */}
          <nav style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            {NAV_ITEMS.map((item) => (
              <button
                key={item.key}
                className={`ov-nav-item ${tab === item.key ? "active" : ""}`}
                onClick={() => setTab(item.key)}
              >
                <span style={{ fontSize: 16, display: "inline-flex" }}>{item.icon}</span>
                <span>{item.label}</span>
              </button>
            ))}
          </nav>
        </div>

        {/* Bottom System Status Card */}
        <div
          style={{
            padding: 14,
            borderRadius: 14,
            background: "var(--ov-surface)",
            border: "1px solid var(--ov-border)",
            display: "flex",
            flexDirection: "column",
            gap: 10,
          }}
        >
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 12 }}>
            <span style={{ color: "var(--ov-text-secondary)", display: "inline-flex", alignItems: "center", gap: 6 }}>
              <DatabaseOutlined /> 存储引擎
            </span>
            <span
              style={{
                fontWeight: 600,
                fontSize: 11,
                textTransform: "uppercase",
                color: "var(--ov-accent)",
              }}
            >
              {health?.db_backend || "..."}
            </span>
          </div>

          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 12 }}>
            <span style={{ color: "var(--ov-text-secondary)" }}>后台索引队列</span>
            <span className="ov-tabular" style={{ fontWeight: 600 }}>
              {queuedJobs}
            </span>
          </div>

          <Button
            block
            shape="round"
            size="small"
            icon={health?.worker_paused ? <PlayCircleOutlined /> : <PauseCircleOutlined />}
            onClick={toggleWorker}
          >
            {health?.worker_paused ? "恢复索引" : "暂停索引"}
          </Button>
        </div>
      </aside>

      {/* Main Content Area */}
      <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column" }}>
        {/* Frosted Google Drive / Spotlight Top Bar */}
        <header
          className="ov-glass-bar"
          style={{
            height: 66,
            padding: "0 28px",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 20,
            position: "sticky",
            top: 0,
            zIndex: 20,
          }}
        >
          <form onSubmit={handleSpotlightSubmit} style={{ flex: 1, maxWidth: 580 }}>
            <div className="ov-spotlight-input">
              <SearchOutlined style={{ color: "var(--ov-text-tertiary)", fontSize: 15 }} />
              <input
                ref={searchRef}
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="搜索照片画面、文档内容、OCR 文字或文件名..."
              />
              {searchInput ? (
                <CloseCircleFilled
                  onClick={() => {
                    setSearchInput("");
                    setActiveQuery("");
                  }}
                  style={{ color: "var(--ov-text-tertiary)", cursor: "pointer", fontSize: 14 }}
                />
              ) : (
                <kbd
                  style={{
                    fontSize: 11,
                    padding: "2px 6px",
                    borderRadius: 6,
                    border: "1px solid var(--ov-border-strong)",
                    color: "var(--ov-text-tertiary)",
                    fontFamily: "inherit",
                  }}
                >
                  ⌘K
                </kbd>
              )}
            </div>
          </form>

          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <span
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 6,
                fontSize: 12.5,
                color: "var(--ov-text-secondary)",
                padding: "5px 12px",
                borderRadius: 999,
                background: "var(--ov-surface-2)",
                border: "1px solid var(--ov-border)",
              }}
            >
              <span
                style={{
                  width: 7,
                  height: 7,
                  borderRadius: "50%",
                  background: health?.worker_paused
                    ? "#f59e0b"
                    : health?.within_run_window === false
                    ? "#0ea5e9"
                    : "#10b981",
                }}
              />
              {health?.worker_paused
                ? "索引已暂停"
                : (health?.scanning_count || 0) > 0
                ? `后台扫描中 (${health?.scanning_count})`
                : health?.within_run_window === false
                ? "等待夜间窗口"
                : "服务运行中"}
            </span>

            <Tooltip title="自动化调度与加速策略">
              <Button shape="circle" icon={<SettingOutlined />} onClick={() => setSettingsOpen(true)} />
            </Tooltip>

            <Tooltip title="刷新数据">
              <Button shape="circle" icon={<ReloadOutlined />} onClick={refreshAll} />
            </Tooltip>

            <Tooltip title={isDark ? "切换浅色外观" : "切换深色外观"}>
              <Button
                shape="circle"
                icon={isDark ? <SunOutlined /> : <MoonOutlined />}
                onClick={onToggleTheme}
              />
            </Tooltip>
          </div>
        </header>

        {/* Main Scrollable Canvas */}
        <main style={{ flex: 1, padding: "28px 32px 48px", maxWidth: 1320, width: "100%", margin: "0 auto" }}>
          <PageErrorBoundary resetKey={tab}>
            {tab === "dashboard" && (
              <DashboardPage
                overview={overview}
                onSelectFile={handleOpenFile}
                onNavigate={(t) => setTab(t)}
              />
            )}
            {tab === "search" && (
              <SearchPage searchQuery={activeQuery} onSelectFile={handleOpenFile} />
            )}
            {tab === "roots" && <RootsPage roots={roots} onRefresh={refreshAll} />}
            {tab === "organize" && <OrganizePage roots={roots} />}
            {tab === "duplicates" && <DuplicatesPage />}
            {tab === "providers" && <ProvidersPage providers={providers} onRefresh={refreshAll} />}
          </PageErrorBoundary>
        </main>
      </div>

      <FileDetailDrawer
        file={selectedFile}
        onClose={() => setSelectedFile(null)}
        onRefresh={handleOpenFile}
      />
      <AutomationSettingsDrawer
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        onSaved={refreshAll}
      />
    </div>
  );
}

export default function App() {
  const [isDark, setIsDark] = useState(false);

  useEffect(() => {
    document.documentElement.dataset.theme = isDark ? "dark" : "light";
  }, [isDark]);

  return (
    <ConfigProvider
      locale={zhCN}
      theme={{
        algorithm: isDark ? theme.darkAlgorithm : theme.defaultAlgorithm,
        token: {
          colorPrimary: isDark ? "#2997ff" : "#0071e3",
          borderRadius: 12,
          fontFamily:
            '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Inter", "PingFang SC", sans-serif',
          ...(isDark
            ? {
                colorBgBase: "#000000",
                colorBgContainer: "#1c1c1e",
                colorBgElevated: "#242426",
              }
            : {
                colorBgBase: "#f5f5f7",
                colorBgContainer: "#ffffff",
                colorBgElevated: "#ffffff",
              }),
        },
      }}
    >
      <AntApp>
        <OmniVaultShell isDark={isDark} onToggleTheme={() => setIsDark((v) => !v)} />
      </AntApp>
    </ConfigProvider>
  );
}
