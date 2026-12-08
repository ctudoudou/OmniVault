import React, { useEffect, useState } from "react";
import {
  Copy,
  Cpu,
  Database,
  FolderOpen,
  HardDrive,
  Pause,
  Play,
  RefreshCw,
  Search,
  Shield,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import {
  AIProvider,
  DuplicateGroup,
  FileDetail,
  HealthInfo,
  OverviewData,
  SearchHit,
  WatchedRoot,
  api,
  formatBytes,
} from "./api";

type Tab = "dashboard" | "search" | "roots" | "duplicates" | "providers";

const CATEGORIES = ["", "image", "video", "audio", "document", "ebook", "code", "archive", "other"];

export default function App() {
  const [tab, setTab] = useState<Tab>("dashboard");
  const [health, setHealth] = useState<HealthInfo | null>(null);
  const [overview, setOverview] = useState<OverviewData | null>(null);
  const [roots, setRoots] = useState<WatchedRoot[]>([]);
  const [providers, setProviders] = useState<AIProvider[]>([]);
  const [duplicates, setDuplicates] = useState<DuplicateGroup[]>([]);

  // Search state
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("");
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [selectedFile, setSelectedFile] = useState<FileDetail | null>(null);

  // Forms
  const [rootForm, setRootForm] = useState({
    name: "",
    path: "/data/",
    access_mode: "ro",
    privacy_policy: "local_only",
  });
  const [providerForm, setProviderForm] = useState({
    name: "DGX-Spark-Local",
    base_url: "http://192.168.1.100:8080/v1",
    api_key: "",
    vlm_model: "omnivault-vlm",
    llm_model: "omnivault-vlm",
    embedding_model: "omnivault-embed",
    asr_model: "omnivault-asr",
    is_local: true,
    max_concurrency: 4,
  });
  const [notice, setNotice] = useState<string>("");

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
      setNotice(`加载失败: ${String(e)}`);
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

  useEffect(() => {
    if (tab === "search") {
      api.search(query, category).then((r) => setHits(r.items)).catch(() => {});
    } else if (tab === "duplicates") {
      api.duplicates().then((r) => setDuplicates(r.groups)).catch(() => {});
    }
  }, [tab, category]);

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = await api.search(query, category);
    setHits(res.items);
  };

  const handleAddRoot = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await api.addRoot(rootForm);
      setNotice(`已添加目录: ${rootForm.name}`);
      setRootForm({ ...rootForm, name: "", path: "/data/" });
      await refreshAll();
    } catch (err) {
      setNotice(`添加失败: ${String(err)}`);
    }
  };

  const handleScan = async (id: number) => {
    setNotice("正在执行增量扫描...");
    try {
      const res = await api.scanRoot(id);
      setNotice(
        `扫描完成：新增 ${res.added}，更新 ${res.updated}，未变 ${res.unchanged}，删除 ${res.deleted}`
      );
      await refreshAll();
    } catch (err) {
      setNotice(`扫描失败: ${String(err)}`);
    }
  };

  const handleAddProvider = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await api.addProvider(providerForm);
      setNotice(`已添加 AI 节点: ${providerForm.name}`);
      await refreshAll();
    } catch (err) {
      setNotice(`添加节点失败: ${String(err)}`);
    }
  };

  const handleTestProvider = async (id: number) => {
    setNotice("正在测试连通性...");
    const res = await api.testProvider(id);
    if (res.ok) {
      setNotice(`连接成功 (${res.latency_ms} ms)，模型: ${(res.models || []).join(", ")}`);
    } else {
      setNotice(`连接失败 (${res.latency_ms} ms): ${res.error}`);
    }
  };

  const toggleWorker = async () => {
    if (!health) return;
    const res = health.worker_paused ? await api.resumeWorker() : await api.pauseWorker();
    setHealth({ ...health, worker_paused: res.worker_paused });
  };

  return (
    <div className="min-h-screen flex bg-slate-950 text-slate-100">
      {/* Sidebar */}
      <aside className="w-64 border-r border-slate-800 bg-slate-900/60 p-4 flex flex-col justify-between">
        <div>
          <div className="flex items-center gap-2.5 px-2 py-3 mb-4">
            <HardDrive className="w-6 h-6 text-indigo-400" />
            <div>
              <h1 className="font-bold text-lg tracking-tight">OmniVault</h1>
              <p className="text-xs text-slate-400">NAS 多模态整理引擎</p>
            </div>
          </div>

          <nav className="space-y-1">
            {[
              { id: "dashboard", label: "存储概览", icon: HardDrive },
              { id: "search", label: "语义检索", icon: Search },
              { id: "roots", label: "NAS 目录", icon: FolderOpen },
              { id: "duplicates", label: "重复分析", icon: Copy },
              { id: "providers", label: "AI 算力节点", icon: Cpu },
            ].map((item) => {
              const Icon = item.icon;
              const active = tab === item.id;
              return (
                <button
                  key={item.id}
                  onClick={() => setTab(item.id as Tab)}
                  className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm transition ${
                    active
                      ? "bg-indigo-600/20 text-indigo-300 border border-indigo-500/30"
                      : "text-slate-300 hover:bg-slate-800/70"
                  }`}
                >
                  <Icon className="w-4 h-4" />
                  {item.label}
                </button>
              );
            })}
          </nav>
        </div>

        {/* Bottom status */}
        <div className="rounded-xl bg-slate-900 border border-slate-800 p-3 text-xs space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-slate-400 flex items-center gap-1.5">
              <Database className="w-3.5 h-3.5" />
              模式
            </span>
            <span className="font-mono text-emerald-400 uppercase">
              {health?.db_backend || "..."}
            </span>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-slate-400">排队任务</span>
            <span className="font-mono text-amber-300">{overview?.jobs?.queued || 0}</span>
          </div>
          <button
            onClick={toggleWorker}
            className="w-full mt-1 flex items-center justify-center gap-1.5 py-1.5 rounded-md bg-slate-800 hover:bg-slate-700 text-slate-200"
          >
            {health?.worker_paused ? (
              <>
                <Play className="w-3.5 h-3.5 text-emerald-400" /> 恢复后台索引
              </>
            ) : (
              <>
                <Pause className="w-3.5 h-3.5 text-amber-400" /> 暂停后台索引
              </>
            )}
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <main className="flex-1 p-6 overflow-y-auto">
        {notice && (
          <div className="mb-4 px-4 py-2.5 rounded-lg bg-indigo-950/70 border border-indigo-500/40 text-indigo-200 text-sm flex justify-between items-center">
            <span>{notice}</span>
            <button onClick={() => setNotice("")} className="text-indigo-300 hover:text-white">
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* TAB 1: DASHBOARD */}
        {tab === "dashboard" && overview && (
          <div className="space-y-6">
            <h2 className="text-xl font-semibold">存储与索引概览</h2>
            <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
              <StatCard label="已索引文件" value={overview.total_files.toLocaleString()} />
              <StatCard label="总占用空间" value={formatBytes(overview.total_bytes)} />
              <StatCard
                label="已完成 AI 分析"
                value={String((overview.by_status.analyzed || 0) + (overview.by_status.embedded || 0))}
              />
              <StatCard label="待处理队列" value={String(overview.jobs.queued || 0)} />
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              <div className="rounded-xl bg-slate-900 border border-slate-800 p-5">
                <h3 className="font-medium mb-4">按文件类型分布</h3>
                <div className="space-y-3">
                  {overview.by_category.map((c) => {
                    const pct = overview.total_bytes
                      ? Math.max(2, Math.round((c.bytes / overview.total_bytes) * 100))
                      : 0;
                    return (
                      <div key={c.category}>
                        <div className="flex justify-between text-xs mb-1">
                          <span className="uppercase text-slate-300">{c.category}</span>
                          <span className="text-slate-400">
                            {c.count} 文件 · {formatBytes(c.bytes)}
                          </span>
                        </div>
                        <div className="h-2 bg-slate-800 rounded-full overflow-hidden">
                          <div className="h-full bg-indigo-500 rounded-full" style={{ width: `${pct}%` }} />
                        </div>
                      </div>
                    );
                  })}
                  {overview.by_category.length === 0 && (
                    <p className="text-sm text-slate-500">暂无数据，请先在「NAS 目录」添加并扫描目录。</p>
                  )}
                </div>
              </div>

              <div className="rounded-xl bg-slate-900 border border-slate-800 p-5">
                <h3 className="font-medium mb-4">最大文件 Top 10</h3>
                <div className="space-y-2 text-sm">
                  {overview.largest_files.map((f) => (
                    <div
                      key={f.id}
                      className="flex justify-between items-center py-1.5 border-b border-slate-800/60"
                    >
                      <span className="truncate max-w-xs text-slate-200" title={f.rel_path}>
                        {f.filename}
                      </span>
                      <span className="font-mono text-xs text-slate-400">{formatBytes(f.size)}</span>
                    </div>
                  ))}
                  {overview.largest_files.length === 0 && (
                    <p className="text-sm text-slate-500">暂无文件记录。</p>
                  )}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* TAB 2: SEMANTIC SEARCH */}
        {tab === "search" && (
          <div className="space-y-5">
            <h2 className="text-xl font-semibold flex items-center gap-2">
              <Sparkles className="w-5 h-5 text-indigo-400" />
              多模态混合语义检索
            </h2>

            <form onSubmit={handleSearch} className="flex gap-2">
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="输入自然语言描述、OCR文字、文件名或标签（如：海边照片 / 房贷合同）..."
                className="flex-1 bg-slate-900 border border-slate-700 rounded-lg px-4 py-2.5 text-sm focus:outline-none focus:border-indigo-500"
              />
              <button
                type="submit"
                className="px-5 py-2.5 bg-indigo-600 hover:bg-indigo-500 rounded-lg text-sm font-medium"
              >
                搜索
              </button>
            </form>

            <div className="flex flex-wrap gap-2">
              {CATEGORIES.map((c) => (
                <button
                  key={c || "all"}
                  onClick={() => setCategory(c)}
                  className={`px-3 py-1 rounded-full text-xs border ${
                    category === c
                      ? "bg-indigo-600/30 border-indigo-400 text-indigo-200"
                      : "bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200"
                  }`}
                >
                  {c || "全部类型"}
                </button>
              ))}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {hits.map((h) => (
                <div
                  key={h.file_id}
                  onClick={() => api.fileDetail(h.file_id).then(setSelectedFile)}
                  className="cursor-pointer rounded-xl bg-slate-900 border border-slate-800 hover:border-indigo-500/50 overflow-hidden transition"
                >
                  {h.has_thumb && (
                    <img
                      src={`/api/files/${h.file_id}/thumb`}
                      alt={h.filename}
                      className="w-full h-40 object-cover bg-slate-950"
                    />
                  )}
                  <div className="p-4 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-sm truncate">{h.filename}</span>
                      <span className="text-[11px] px-2 py-0.5 rounded bg-slate-800 text-slate-300 uppercase">
                        {h.category}
                      </span>
                    </div>
                    <p className="text-xs text-slate-400 truncate">{h.rel_path}</p>
                    {h.summary && <p className="text-xs text-slate-300 line-clamp-2">{h.summary}</p>}
                    <div className="flex flex-wrap gap-1 pt-1">
                      {h.tags.slice(0, 5).map((t) => (
                        <span
                          key={t}
                          className="text-[10px] px-1.5 py-0.5 rounded bg-indigo-950 text-indigo-300 border border-indigo-800/50"
                        >
                          #{t}
                        </span>
                      ))}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* TAB 3: ROOTS */}
        {tab === "roots" && (
          <div className="space-y-6">
            <h2 className="text-xl font-semibold">NAS 存储目录管理</h2>
            <form
              onSubmit={handleAddRoot}
              className="rounded-xl bg-slate-900 border border-slate-800 p-5 grid grid-cols-1 md:grid-cols-4 gap-3"
            >
              <input
                required
                placeholder="名称（如 Photos）"
                value={rootForm.name}
                onChange={(e) => setRootForm({ ...rootForm, name: e.target.value })}
                className="bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-sm"
              />
              <input
                required
                placeholder="容器内路径（如 /data/photos）"
                value={rootForm.path}
                onChange={(e) => setRootForm({ ...rootForm, path: e.target.value })}
                className="bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-sm"
              />
              <select
                value={rootForm.privacy_policy}
                onChange={(e) => setRootForm({ ...rootForm, privacy_policy: e.target.value })}
                className="bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-sm"
              >
                <option value="local_only">仅本地 DGX (local_only)</option>
                <option value="local_preferred">优先本地 (local_preferred)</option>
                <option value="cloud_preferred">优先云端 (cloud_preferred)</option>
              </select>
              <button
                type="submit"
                className="bg-indigo-600 hover:bg-indigo-500 rounded-lg px-4 py-2 text-sm font-medium"
              >
                添加目录
              </button>
            </form>

            <div className="space-y-3">
              {roots.map((r) => (
                <div
                  key={r.id}
                  className="rounded-xl bg-slate-900 border border-slate-800 p-4 flex items-center justify-between"
                >
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-medium">{r.name}</span>
                      <span className="text-xs px-2 py-0.5 rounded bg-slate-800 text-slate-300 uppercase">
                        {r.access_mode}
                      </span>
                      <span className="text-xs px-2 py-0.5 rounded bg-emerald-950 text-emerald-300 flex items-center gap-1">
                        <Shield className="w-3 h-3" /> {r.privacy_policy}
                      </span>
                    </div>
                    <p className="text-xs text-slate-400 font-mono mt-1">{r.path}</p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => handleScan(r.id)}
                      className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-xs"
                    >
                      <RefreshCw className="w-3.5 h-3.5" /> 增量扫描
                    </button>
                    <button
                      onClick={async () => {
                        await api.deleteRoot(r.id);
                        await refreshAll();
                      }}
                      className="p-1.5 rounded-lg bg-slate-800 hover:bg-rose-900/60 text-slate-400 hover:text-rose-300"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* TAB 4: DUPLICATES */}
        {tab === "duplicates" && (
          <div className="space-y-5">
            <h2 className="text-xl font-semibold">精确重复文件分析</h2>
            {duplicates.length === 0 ? (
              <p className="text-sm text-slate-400">未发现精确重复文件。</p>
            ) : (
              <div className="space-y-4">
                {duplicates.map((g) => (
                  <div key={g.fast_hash} className="rounded-xl bg-slate-900 border border-slate-800 p-4">
                    <div className="flex justify-between text-sm mb-2">
                      <span className="font-mono text-xs text-slate-400">Hash: {g.fast_hash}</span>
                      <span className="text-amber-300 text-xs">
                        {g.count} 份 · 可释放 {formatBytes(g.reclaimable_bytes)}
                      </span>
                    </div>
                    <ul className="space-y-1 text-xs text-slate-300 font-mono">
                      {g.files.map((f) => (
                        <li key={f.id}>• {f.rel_path}</li>
                      ))}
                    </ul>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* TAB 5: AI PROVIDERS */}
        {tab === "providers" && (
          <div className="space-y-6">
            <div className="flex items-center justify-between">
              <h2 className="text-xl font-semibold">AI 算力节点（DGX Spark / 云端 API）</h2>
            </div>

            <form
              onSubmit={handleAddProvider}
              className="rounded-xl bg-slate-900 border border-slate-800 p-5 grid grid-cols-1 md:grid-cols-3 gap-3"
            >
              <input
                required
                placeholder="节点名称"
                value={providerForm.name}
                onChange={(e) => setProviderForm({ ...providerForm, name: e.target.value })}
                className="bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-sm"
              />
              <input
                required
                placeholder="Base URL (如 http://dgx-ip:8080/v1)"
                value={providerForm.base_url}
                onChange={(e) => setProviderForm({ ...providerForm, base_url: e.target.value })}
                className="bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-sm"
              />
              <input
                type="password"
                placeholder="API Key"
                value={providerForm.api_key}
                onChange={(e) => setProviderForm({ ...providerForm, api_key: e.target.value })}
                className="bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-sm"
              />
              <input
                placeholder="VLM 模型名 (omnivault-vlm)"
                value={providerForm.vlm_model}
                onChange={(e) => setProviderForm({ ...providerForm, vlm_model: e.target.value })}
                className="bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-sm"
              />
              <input
                placeholder="Embedding 模型名 (omnivault-embed)"
                value={providerForm.embedding_model}
                onChange={(e) => setProviderForm({ ...providerForm, embedding_model: e.target.value })}
                className="bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-sm"
              />
              <div className="flex items-center justify-between gap-2">
                <label className="flex items-center gap-2 text-xs text-slate-300">
                  <input
                    type="checkbox"
                    checked={providerForm.is_local}
                    onChange={(e) => setProviderForm({ ...providerForm, is_local: e.target.checked })}
                  />
                  本地私有节点 (DGX)
                </label>
                <button
                  type="submit"
                  className="bg-indigo-600 hover:bg-indigo-500 rounded-lg px-4 py-2 text-sm font-medium"
                >
                  保存节点
                </button>
              </div>
            </form>

            <div className="space-y-3">
              {providers.map((p) => (
                <div
                  key={p.id}
                  className="rounded-xl bg-slate-900 border border-slate-800 p-4 flex items-center justify-between"
                >
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-medium">{p.name}</span>
                      <span
                        className={`text-xs px-2 py-0.5 rounded ${
                          p.is_local
                            ? "bg-emerald-950 text-emerald-300"
                            : "bg-sky-950 text-sky-300"
                        }`}
                      >
                        {p.is_local ? "本地私有" : "外部云端"}
                      </span>
                    </div>
                    <p className="text-xs text-slate-400 font-mono mt-1">{p.base_url}</p>
                    <p className="text-xs text-slate-500 mt-0.5">
                      VLM: {p.vlm_model || "-"} · Embed: {p.embedding_model || "-"} · ASR:{" "}
                      {p.asr_model || "-"}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => handleTestProvider(p.id)}
                      className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs"
                    >
                      测试连通性
                    </button>
                    <button
                      onClick={async () => {
                        await api.deleteProvider(p.id);
                        await refreshAll();
                      }}
                      className="p-1.5 rounded-lg bg-slate-800 hover:bg-rose-900/60 text-slate-400 hover:text-rose-300"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </main>

      {/* File Detail Drawer */}
      {selectedFile && (
        <div className="fixed inset-0 bg-black/60 flex justify-end z-50">
          <div className="w-full max-w-lg bg-slate-900 border-l border-slate-800 p-6 overflow-y-auto space-y-4">
            <div className="flex justify-between items-start">
              <div>
                <h3 className="font-semibold text-lg">{selectedFile.filename}</h3>
                <p className="text-xs text-slate-400 font-mono">{selectedFile.rel_path}</p>
              </div>
              <button onClick={() => setSelectedFile(null)} className="text-slate-400 hover:text-white">
                <X className="w-5 h-5" />
              </button>
            </div>
            {selectedFile.has_thumb && (
              <img
                src={`/api/files/${selectedFile.id}/thumb`}
                alt={selectedFile.filename}
                className="w-full rounded-lg bg-slate-950 max-h-72 object-contain"
              />
            )}
            <div className="text-xs text-slate-300 space-y-2">
              <div>大小：{formatBytes(selectedFile.size)} · 类型：{selectedFile.category} · 状态：{selectedFile.status}</div>
              {selectedFile.analysis?.summary && (
                <div className="p-3 rounded-lg bg-slate-950 border border-slate-800">
                  <div className="text-slate-400 mb-1">AI 内容摘要</div>
                  <p className="text-slate-200 leading-relaxed">{selectedFile.analysis.summary}</p>
                </div>
              )}
              {selectedFile.analysis?.suggested_name && (
                <div>建议命名：<span className="font-mono text-indigo-300">{selectedFile.analysis.suggested_name}</span></div>
              )}
              {selectedFile.analysis?.ocr_text && (
                <div className="p-3 rounded-lg bg-slate-950 border border-slate-800">
                  <div className="text-slate-400 mb-1">OCR 识别文字</div>
                  <p className="whitespace-pre-wrap">{selectedFile.analysis.ocr_text}</p>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function StatCard({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl bg-slate-900 border border-slate-800 p-4">
      <div className="text-xs text-slate-400">{label}</div>
      <div className="text-2xl font-bold mt-1 text-slate-100">{value}</div>
    </div>
  );
}
