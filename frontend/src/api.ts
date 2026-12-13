export interface HealthInfo {
  status: string;
  app: string;
  db_backend: "sqlite" | "postgres";
  worker_paused: boolean;
  within_run_window?: boolean;
  quiet_hours_enabled?: boolean;
  scanning_count?: number;
}

export interface AutomationPolicy {
  quiet_hours_enabled: boolean;
  quiet_start_hour: number;
  quiet_end_hour: number;
  worker_concurrency: number;
  reuse_duplicate_ai: boolean;
  rule_classify_binaries: boolean;
  within_run_window?: boolean;
}

export interface WatchedRoot {
  id: number;
  name: string;
  path: string;
  access_mode: "ro" | "rw";
  privacy_policy: "local_only" | "local_preferred" | "cloud_preferred";
  scan_cron: string | null;
  watch_enabled: boolean;
  last_scanned_at: string | null;
  is_scanning?: boolean;
  last_scan_summary?: Record<string, number | string> | null;
}

export interface SearchHit {
  file_id: number;
  root_id: number;
  filename: string;
  rel_path: string;
  category: string;
  size: number;
  status: string;
  has_thumb: boolean;
  summary: string | null;
  ai_category: string | null;
  tags: string[];
  score: number;
  match_type: string;
}

export interface OverviewData {
  total_files: number;
  total_bytes: number;
  by_category: { category: string; count: number; bytes: number }[];
  by_status: Record<string, number>;
  by_root: {
    root_id: number;
    name: string;
    path: string;
    privacy_policy: string;
    count: number;
    bytes: number;
  }[];
  largest_files: {
    id: number;
    filename: string;
    rel_path: string;
    category: string;
    size: number;
  }[];
  jobs: Record<string, number>;
}

export interface DuplicateGroup {
  fast_hash: string;
  size: number;
  count: number;
  reclaimable_bytes: number;
  files: { id: number; root_id: number; filename: string; rel_path: string }[];
}

export interface VisualDuplicateCluster {
  anchor_phash: string;
  count: number;
  reclaimable_bytes: number;
  files: {
    id: number;
    filename: string;
    rel_path: string;
    category: string;
    size: number;
    has_thumb: boolean;
    width?: number | null;
    height?: number | null;
    recommended_keep: boolean;
  }[];
}

export interface MediaOptimizationReport {
  video_candidates: {
    id: number;
    filename: string;
    rel_path: string;
    size: number;
    codec: string;
    codec_label?: string;
    probed?: boolean;
    tier?: "legacy" | "high_bitrate_hevc" | "unprobed";
    bitrate_mbps?: number | null;
    is_hdr?: boolean;
    width?: number | null;
    height?: number | null;
    duration_sec?: number | null;
    suggestion: string;
    estimated_savings: number;
  }[];
  image_candidates: {
    id: number;
    filename: string;
    rel_path: string;
    size: number;
    ext: string;
    width?: number | null;
    height?: number | null;
    has_thumb: boolean;
    suggestion: string;
    estimated_savings: number;
  }[];
  unprobed_video_count?: number;
  total_estimated_savings: number;
}

export interface OrganizePlanSummary {
  id: number;
  title: string;
  status: string;
  total_actions: number;
  completed_actions: number;
  total_bytes?: number;
  created_at: string;
  executed_at: string | null;
}

export interface BrowseResult {
  current_path: string;
  parent_path: string | null;
  breadcrumbs: { name: string; path: string }[];
  directories: { name: string; path: string; is_system: boolean }[];
}

export interface OrganizePlanDetail {
  id: number;
  title: string;
  status: string;
  created_at: string;
  executed_at: string | null;
  actions: {
    id: number;
    action_type: string;
    src_path: string;
    dst_path: string | null;
    expected_size: number;
    status: string;
    undo_payload: Record<string, unknown> | null;
  }[];
}

export interface AIProvider {
  id: number;
  name: string;
  base_url: string;
  has_api_key: boolean;
  vlm_model: string | null;
  llm_model: string | null;
  embedding_model: string | null;
  asr_model: string | null;
  is_local: boolean;
  max_concurrency: number;
  enabled: boolean;
}

export interface FileDetail {
  id: number;
  filename: string;
  rel_path: string;
  category: string;
  mime_type: string;
  size: number;
  status: string;
  has_thumb: boolean;
  tags: string[];
  last_error: string | null;
  analysis: {
    summary: string | null;
    ocr_text: string | null;
    extracted_text: string | null;
    ai_category: string | null;
    suggested_name: string | null;
    metadata: Record<string, unknown> | null;
    model_used: string | null;
  } | null;
}

async function req<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    headers: { "Content-Type": "application/json", ...(init?.headers || {}) },
    ...init,
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(text || `HTTP ${res.status}`);
  }
  if (res.status === 204) return undefined as T;
  return res.json();
}

export const api = {
  health: () => req<HealthInfo>("/api/health"),
  browseFs: (path = "/data/user") =>
    req<BrowseResult>(`/api/fs/browse?path=${encodeURIComponent(path)}`),
  overview: () => req<OverviewData>("/api/analytics/overview"),
  duplicates: () => req<{ groups: DuplicateGroup[]; total_groups: number }>("/api/analytics/duplicates"),
  visualDuplicates: () =>
    req<{ clusters: VisualDuplicateCluster[]; total_clusters: number }>("/api/analytics/visual-duplicates"),
  mediaOptimization: () => req<MediaOptimizationReport>("/api/analytics/media-optimization"),
  probeVideoCodecs: (limit = 50) =>
    req<{ checked: number; probed: number; failed: number }>(
      `/api/analytics/media-optimization/probe?limit=${limit}`,
      { method: "POST" }
    ),
  organizePlans: () => req<OrganizePlanSummary[]>("/api/organize/plans"),
  generateOrganizePlan: (body: {
    root_id: number;
    strategy: string;
    target_base_dir?: string;
    title?: string;
    exclude_prefixes?: string[];
  }) => req<{ id: number; title: string; status: string }>("/api/organize/plans/generate", { method: "POST", body: JSON.stringify(body) }),
  organizePlanDetail: (id: number) => req<OrganizePlanDetail>(`/api/organize/plans/${id}`),
  executeOrganizePlan: (id: number) =>
    req<{ plan_id: number; status: string; succeeded: number; failed: number; errors: string[] }>(
      `/api/organize/plans/${id}/execute`,
      { method: "POST" }
    ),
  rollbackOrganizePlan: (id: number) =>
    req<{ plan_id: number; status: string; reverted: number; failed: number }>(
      `/api/organize/plans/${id}/rollback`,
      { method: "POST" }
    ),
  deleteOrganizePlan: (id: number) => req<void>(`/api/organize/plans/${id}`, { method: "DELETE" }),
  roots: () => req<WatchedRoot[]>("/api/roots"),
  addRoot: (body: {
    name: string;
    path: string;
    access_mode: string;
    privacy_policy: string;
    scan_cron?: string;
  }) => req<{ id: number }>("/api/roots", { method: "POST", body: JSON.stringify(body) }),
  updateRoot: (
    id: number,
    body: { access_mode?: string; privacy_policy?: string; scan_cron?: string }
  ) => req<WatchedRoot>(`/api/roots/${id}`, { method: "PATCH", body: JSON.stringify(body) }),
  deleteRoot: (id: number) => req<void>(`/api/roots/${id}`, { method: "DELETE" }),
  automationSettings: () => req<AutomationPolicy>("/api/settings/automation"),
  saveAutomationSettings: (body: AutomationPolicy) =>
    req<AutomationPolicy>("/api/settings/automation", {
      method: "PUT",
      body: JSON.stringify(body),
    }),
  scanRoot: (id: number) =>
    req<{ status: string; root_id: number; already_running?: boolean; message?: string }>(
      `/api/roots/${id}/scan`,
      { method: "POST" }
    ),
  search: (q: string, category?: string, limit = 48, offset = 0) => {
    const params = new URLSearchParams();
    if (q) params.set("q", q);
    if (category) params.set("category", category);
    params.set("limit", String(limit));
    params.set("offset", String(offset));
    return req<{ items: SearchHit[]; total: number; limit: number; offset: number }>(
      `/api/search?${params.toString()}`
    );
  },
  fileDetail: (id: number) => req<FileDetail>(`/api/files/${id}`),
  reanalyzeFile: (id: number) =>
    req<{ status: string; file_id: number }>(`/api/files/${id}/reanalyze`, { method: "POST" }),
  reanalyzeBatch: (body: { category?: string; ai_category?: string; root_id?: number }) =>
    req<{ matched: number; queued: number }>("/api/files/reanalyze-batch", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  providers: () => req<AIProvider[]>("/api/providers"),
  addProvider: (body: Record<string, unknown>) =>
    req<{ id: number }>("/api/providers", { method: "POST", body: JSON.stringify(body) }),
  deleteProvider: (id: number) => req<void>(`/api/providers/${id}`, { method: "DELETE" }),
  testProvider: (id: number) =>
    req<{ ok: boolean; latency_ms: number; models?: string[]; error?: string }>(
      `/api/providers/${id}/test`,
      { method: "POST" }
    ),
  pauseWorker: () => req<{ worker_paused: boolean }>("/api/jobs/pause", { method: "POST" }),
  resumeWorker: () => req<{ worker_paused: boolean }>("/api/jobs/resume", { method: "POST" }),
};

export function formatBytes(bytes: number): string {
  if (!bytes) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  return `${(bytes / Math.pow(1024, i)).toFixed(i === 0 ? 0 : 2)} ${units[i]}`;
}
