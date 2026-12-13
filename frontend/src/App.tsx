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
      {/* shadcn/ui Sidebar */}
      <aside
        className="ov-sidebar"
        style={{
          width: 240,
          flexShrink: 0,
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          padding: "14px 12px",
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
              gap: 10,
              padding: "4px 8px 18px",
              borderBottom: "1px solid var(--ov-border)",
              marginBottom: 14,
            }}
          >
            <div
              style={{
                width: 30,
                height: 30,
                borderRadius: 7,
                background: "var(--ov-accent)",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                color: "var(--ov-accent-fg)",
                fontSize: 15,
              }}
            >
              <HddOutlined />
            </div>
            <div style={{ lineHeight: 1.15 }}>
              <div style={{ fontWeight: 600, fontSize: 14.5, letterSpacing: "-0.02em" }}>
                OmniVault
              </div>
              <div style={{ fontSize: 11, color: "var(--ov-text-secondary)", marginTop: 2 }}>
                智能磁盘空间与多模态库
              </div>
            </div>
          </div>

          {/* Navigation */}
          <div
            style={{
              fontSize: 11,
              fontWeight: 500,
              color: "var(--ov-text-tertiary)",
              padding: "0 10px 6px",
              letterSpacing: "0.02em",
            }}
          >
            工作区
          </div>
          <nav style={{ display: "flex", flexDirection: "column", gap: 2 }}>
            {NAV_ITEMS.map((item) => (
              <button
                key={item.key}
                className={`ov-nav-item ${tab === item.key ? "active" : ""}`}
                onClick={() => setTab(item.key)}
              >
                <span style={{ fontSize: 15, display: "inline-flex" }}>{item.icon}</span>
                <span>{item.label}</span>
              </button>
            ))}
          </nav>
        </div>

        {/* Bottom System Status Card */}
        <div
          style={{
            padding: 12,
            borderRadius: 8,
            background: "var(--ov-surface)",
            border: "1px solid var(--ov-border)",
            display: "flex",
            flexDirection: "column",
            gap: 9,
          }}
        >
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 12 }}>
            <span style={{ color: "var(--ov-text-secondary)", display: "inline-flex", alignItems: "center", gap: 6 }}>
              <DatabaseOutlined /> 存储引擎
            </span>
            <span
              className="ov-badge"
              style={{
                fontWeight: 600,
                fontSize: 10.5,
                textTransform: "uppercase",
                padding: "1px 6px",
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
        {/* Top Bar */}
        <header
          className="ov-glass-bar"
          style={{
            height: 56,
            padding: "0 24px",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 16,
            position: "sticky",
            top: 0,
            zIndex: 20,
          }}
        >
          <form onSubmit={handleSpotlightSubmit} style={{ flex: 1, maxWidth: 480 }}>
            <div className="ov-spotlight-input">
              <SearchOutlined style={{ color: "var(--ov-text-tertiary)", fontSize: 14 }} />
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
                  style={{ color: "var(--ov-text-tertiary)", cursor: "pointer", fontSize: 13 }}
                />
              ) : (
                <kbd
                  style={{
                    fontSize: 11,
                    padding: "1px 5px",
                    borderRadius: 4,
                    background: "var(--ov-surface-2)",
                    border: "1px solid var(--ov-border)",
                    color: "var(--ov-text-secondary)",
                    fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
                  }}
                >
                  ⌘K
                </kbd>
              )}
            </div>
          </form>

          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <span className="ov-badge" style={{ padding: "4px 10px" }}>
              <span
                style={{
                  width: 6,
                  height: 6,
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
              <Button icon={<SettingOutlined />} onClick={() => setSettingsOpen(true)} />
            </Tooltip>

            <Tooltip title="刷新数据">
              <Button icon={<ReloadOutlined />} onClick={refreshAll} />
            </Tooltip>

            <Tooltip title={isDark ? "切换浅色外观" : "切换深色外观"}>
              <Button
                icon={isDark ? <SunOutlined /> : <MoonOutlined />}
                onClick={onToggleTheme}
              />
            </Tooltip>
          </div>
        </header>

        {/* Main Scrollable Canvas */}
        <main style={{ flex: 1, padding: "24px 28px 44px", maxWidth: 1320, width: "100%", margin: "0 auto" }}>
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
          colorPrimary: isDark ? "#fafafa" : "#18181b",
          borderRadius: 8,
          borderRadiusSM: 6,
          borderRadiusLG: 10,
          controlHeight: 34,
          fontSize: 13.5,
          fontFamily:
            '"Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", sans-serif',
          ...(isDark
            ? {
                colorBgBase: "#09090b",
                colorBgContainer: "#0c0c0e",
                colorBgElevated: "#18181b",
                colorBorder: "#27272a",
                colorBorderSecondary: "#27272a",
                colorText: "#fafafa",
                colorTextSecondary: "#a1a1aa",
              }
            : {
                colorBgBase: "#fafafa",
                colorBgContainer: "#ffffff",
                colorBgElevated: "#ffffff",
                colorBorder: "#e4e4e7",
                colorBorderSecondary: "#e4e4e7",
                colorText: "#09090b",
                colorTextSecondary: "#71717a",
              }),
        },
        components: {
          Button: {
            primaryColor: isDark ? "#18181b" : "#fafafa",
            defaultShadow: "none",
            primaryShadow: "none",
          },
          Drawer: {
            colorBgElevated: isDark ? "#09090b" : "#ffffff",
          },
          Modal: {
            borderRadiusLG: 10,
          },
          Table: {
            borderColor: isDark ? "#27272a" : "#e4e4e7",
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
