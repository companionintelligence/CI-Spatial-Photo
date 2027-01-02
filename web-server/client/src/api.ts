// API client for the CI Photo Time Machine processing server.

import { apiUrl, canUseManualCredentials, classifyHost, getApiBase, getApiTarget, getConnectionRevision, localFetchOptions, SAME_ORIGIN } from "./utils/apiTarget";
import { portalAccessToken } from "./utils/portalSession";

/**
 * Which server this browser talks to is a runtime choice, not a build-time one — the
 * user names it, and `utils/apiTarget.ts` explains why and holds the rules. Everything
 * here goes through `apiUrl()` and `requestInit()` so there is exactly one place that
 * knows the target, and changing it takes effect on the next request rather than the
 * next deploy.
 *
 * Re-exported for the handful of callers that need to display or compose a base
 * directly. It is a function, deliberately: as a const it would be captured at module
 * load and every request after the user changed servers would still go to the old one.
 */
export { getApiBase, apiUrl };

export type AssetKind = "splat" | "mesh" | "panorama";
export type Intent = "auto" | "object" | "scene";
/** How the server classifies an upload — server/app/models.py `SourceType`. */
export type SourceType = "image" | "images" | "video";

export interface SceneView { yaw: number; pitch: number; zoom: number }
export interface Postcard { title: string; story: string; opening: SceneView }
export interface PostcardShare { share_id: string; expires_at: string; url?: string }

export interface DepthCamera {
  aspect: number;
  distance: number;
}

export type FillMode = "off" | "inpaint" | "extend";

export interface Asset {
  background_fill?: {
    mode: FillMode;
    status: "generated" | "unavailable" | "no_gaps";
    model: string;
    hidden_pixels: number;
    border_pixels: number;
  } | null;
  asset_id: string;
  owner: string;
  kind: AssetKind;
  engine: string;
  engine_model?: string | null;
  depth_camera?: DepthCamera | null;
  source_type: SourceType;
  source_origin: "upload" | "memory";
  source_filenames: string[];
  temporal: boolean;
  formats: Record<string, string>;
  thumbnail?: string | null;
  share_url: string;
  memory_url?: string;
  memory_id?: string | null;
  source_title?: string | null;
  created_at: string;
  tags: string[];
  postcard?: Postcard | null;
  private?: boolean;
}

export interface Job {
  job_id: string;
  owner: string;
  status: "queued" | "running" | "done" | "error" | "cancelled";
  engine?: string | null;
  message: string;
  error?: string | null;
  asset_id?: string | null;
  retry_job_id?: string | null;
}

/**
 * One selectable checkpoint inside an engine — `EngineModelInfo` in models.py.
 *
 * The depth engines wrap a family of interchangeable weights and advertise them
 * here rather than registering one engine per checkpoint, so an engine's own
 * `license` and `requires_gpu` can be a pointer ("Per-model — see
 * models[].license") while the checkpoint that will actually run carries the
 * real answer. Anything the panel says about licence or hardware for such an
 * engine has to come from here or it is wrong.
 */
export interface EngineModelInfo {
  id: string;
  label: string;
  description: string;
  license: string;
  license_warning?: string | null;
  license_url?: string | null;
  commercial: boolean;
  requires_gpu: boolean;
  temporal: boolean;
  approx_download_mb: number | null;
  weights_cached: boolean;
  available: boolean;
  unavailable_reason?: string | null;
}

/**
 * One entry of `GET /api/v1/engines`, normalized — see {@link normalizeEngine}.
 *
 * Mirrors `EngineCapabilities` in server/app/models.py. Every field here is
 * non-optional because the normalizer guarantees it, NOT because the wire does.
 */
export interface EngineCapabilities {
  supports_background_fill?: boolean;
  name: string;
  description: string;
  inputs: SourceType[];
  intents: Intent[];
  output_kind: AssetKind;
  output_formats: string[];
  commercial: boolean;
  requires_gpu: boolean;
  license: string;
  license_warning?: string | null;
  license_url?: string | null;
  available: boolean;
  unavailable_reason?: string | null;
  /** Empty for a single-model engine; models.py defaults it to []. */
  models: EngineModelInfo[];
  default_model: string | null;
}

/**
 * Coerce one raw `/engines` entry into a shape the Create panel can render blind.
 *
 * The engine roster is server-owned and grows independently of this bundle: a
 * new depth-estimation engine can ship, or an existing one can gain a field,
 * without the client being rebuilt. The panel does arithmetic on the list
 * (`inputs.includes(...)`, `output_formats.join(...)`) the moment it renders, so
 * a single absent array is not a missing label — it is a TypeError thrown during
 * render, which React escalates into an unmounted subtree. The user sees the
 * whole Create tab go blank because one engine shipped without `intents`.
 *
 * So: every field this build knows about gets a conservative default, and the
 * raw object is spread through first so fields it does NOT know about survive
 * for a later build to read. Entries that cannot be an `<option>` at all — no
 * usable `name` — are dropped rather than rendered as a nameless choice.
 */
export function normalizeEngine(raw: unknown): EngineCapabilities | null {
  if (!raw || typeof raw !== "object") return null;
  const e = raw as Record<string, unknown>;

  const name = typeof e.name === "string" ? e.name.trim() : "";
  if (!name) return null;

  // Unrecognised members are kept rather than filtered out: `inputs: ["pointcloud"]`
  // from a future server should make this engine match nothing, not make it match
  // everything by arriving as an empty list.
  const stringList = (v: unknown): string[] =>
    Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  const licenseUrl = (v: unknown): string | null =>
    typeof v === "string" && /^https:\/\//i.test(v) ? v : null;

  const models = (Array.isArray(e.models) ? e.models : [])
    .map((raw): EngineModelInfo | null => {
      if (!raw || typeof raw !== "object") return null;
      const m = raw as Record<string, unknown>;
      const id = typeof m.id === "string" ? m.id.trim() : "";
      if (!id) return null;
      const mb = typeof m.approx_download_mb === "number" ? m.approx_download_mb : null;
      return {
        ...m,
        id,
        label: typeof m.label === "string" && m.label ? m.label : id,
        description: typeof m.description === "string" ? m.description : "",
        license: typeof m.license === "string" ? m.license : "",
        license_warning: typeof m.license_warning === "string" ? m.license_warning : null,
        license_url: licenseUrl(m.license_url),
        commercial: m.commercial === true,
        requires_gpu: m.requires_gpu === true,
        temporal: m.temporal === true,
        approx_download_mb: mb,
        weights_cached: m.weights_cached === true,
        available: m.available !== false,
        unavailable_reason:
          typeof m.unavailable_reason === "string" && m.unavailable_reason.trim()
            ? m.unavailable_reason
            : null,
      };
    })
    .filter((m): m is EngineModelInfo => m !== null);

  return {
    ...e,
    name,
    description: typeof e.description === "string" ? e.description : "",
    inputs: stringList(e.inputs) as SourceType[],
    intents: stringList(e.intents) as Intent[],
    output_kind: e.output_kind === "mesh" ? "mesh" : "splat",
    output_formats: stringList(e.output_formats),
    commercial: e.commercial === true,
    requires_gpu: e.requires_gpu === true,
    license: typeof e.license === "string" ? e.license : "",
    license_warning: typeof e.license_warning === "string" ? e.license_warning : null,
    license_url: licenseUrl(e.license_url),
    // models.py defaults `available` to True, so only an explicit false is a no.
    // Treating "absent" as unavailable would grey out every engine on a server
    // that trims default-valued fields from its JSON.
    available: e.available !== false,
    unavailable_reason:
      typeof e.unavailable_reason === "string" && e.unavailable_reason.trim()
        ? e.unavailable_reason
        : null,
    models,
    supports_background_fill: e.supports_background_fill === true,
    default_model: typeof e.default_model === "string" ? e.default_model : null,
  };
}

export function normalizeEngines(raw: unknown): EngineCapabilities[] {
  const list = raw && typeof raw === "object" ? (raw as { engines?: unknown }).engines : null;
  if (!Array.isArray(list)) return [];
  return list
    .map(normalizeEngine)
    .filter((e): e is EngineCapabilities => e !== null);
}

export type AutoRoutes = Partial<Record<SourceType, Partial<Record<Intent, string | null>>>>;

export interface MemoryMedia {
  ref: string;
  kind: "image" | "video";
  title?: string | null;
  thumbnail_url?: string | null;
  created_at?: string | null;
  place?: string | null;
  people?: string[];
}

function authHeaders(): Record<string, string> {
  const target = getApiTarget();
  if (target === null) return {};
  if (!canUseManualCredentials()) {
    const token = portalAccessToken(target);
    return token ? { Authorization: `Bearer ${token}` } : {};
  }
  try {
    const token = localStorage.getItem("ci_token");
    return token ? { Authorization: `Bearer ${token}` } : {};
  } catch {
    // Blocked site data in a private window. Unauthenticated is the right fallback;
    // throwing here would take down every request instead of just the signed-in ones.
    return {};
  }
}

/** Scene Viewer cannot send a Portal bearer. Give it a temporary GLB-only URL. */
export function sceneViewerAsset(id: string, allowLegacy: boolean): (() => Promise<string>) | undefined {
  const origin = getApiBase() || window.location.origin;
  if (!origin.startsWith("https://")) return undefined;
  const path = `/api/v1/assets/${encodeURIComponent(id)}`;
  return async () => {
    const url = new URL(`${path}/ar-model`, origin);
    const response = await fetch(url, requestInit({ method: "POST" }));
    if (response.status === 404 && allowLegacy && !authHeaders().Authorization) {
      return new URL(`${path}/file?format=glb`, origin).href;
    }
    const { key } = await j<{ key: string }>(response);
    if (!key) throw new Error("The server did not prepare a placement link.");
    url.searchParams.set("key", key);
    return url.href;
  };
}

/**
 * Options every request needs: the bearer token, plus whatever the configured target
 * requires of the browser.
 *
 * The second part is the easy one to forget. A server on localhost or a LAN address is
 * reached from an HTTPS page only if the fetch is annotated `targetAddressSpace:
 * "local"`, and an un-annotated request fails in a way that looks like the server is
 * down. Funnelling every call through here is what stops one route being missed.
 */
function requestInit(extra: RequestInit = {}): RequestInit & { headers: Record<string, string> } {
  return {
    ...localFetchOptions(),
    ...extra,
    headers: { ...authHeaders(), ...(extra.headers as Record<string, string> | undefined) },
  };
}

// A Hub proxy can send a sign-in or error page even for a file download.
async function checkResponse(res: Response): Promise<void> {
  const htmlError = "Check your Hub connection and try again.";
  if (res.headers?.get?.("content-type")?.toLowerCase().startsWith("text/html")) throw new Error(htmlError);
  if (res.ok) return;
  const body = await res.text();
  if (/^\s*<(?:!doctype\s+html|html|head|body)\b/i.test(body)) throw new Error(htmlError);
  let message = body || res.statusText;
  try {
    const parsed = JSON.parse(body);
    if (typeof parsed.detail === "string") message = parsed.detail;
  } catch { /* Plain-text responses already have readable copy. */ }
  throw new Error(message);
}

async function j<T>(res: Response): Promise<T> {
  await checkResponse(res);
  return res.json() as Promise<T>;
}

export const api = {
  listEngines: (signal?: AbortSignal): Promise<{ engines: EngineCapabilities[]; auto_routes?: AutoRoutes }> =>
    fetch(apiUrl("/api/v1/engines"), requestInit({ signal }))
      .then((r) => j<unknown>(r))
      .then((raw) => ({
        engines: normalizeEngines(raw),
        auto_routes: (raw as { auto_routes?: AutoRoutes } | null)?.auto_routes,
      })),

  createJob: (opts: {
    files?: File[];
    memoryRefs?: string[];
    engine?: string;
    intent?: Intent;
    /*
      Which checkpoint inside the engine should run. Optional, and omitted
      rather than sent empty: the server treats an absent `model` as "use this
      engine's default_model", and sending "" would be a request for a
      checkpoint named "" — a 4xx instead of the default.

      Only meaningful for engines that advertise `models`. The single-model
      engines (preview, triposplat, sharp, photogrammetry) ignore it.
    */
    model?: string;
    sourceType?: SourceType;
    privateDraft?: boolean;
    backgroundFill?: FillMode;
  }) => {
    const fd = new FormData();
    (opts.files || []).forEach((f) => fd.append("files", f));
    if (opts.memoryRefs?.length) fd.append("memory_refs", JSON.stringify(opts.memoryRefs));
    if (opts.engine) fd.append("engine", opts.engine);
    if (opts.intent) fd.append("intent", opts.intent);
    if (opts.model) fd.append("model", opts.model);
    if (opts.backgroundFill && opts.backgroundFill !== "off") fd.append("background_fill", opts.backgroundFill);
    if (opts.sourceType) fd.append("source_type", opts.sourceType);
    if (opts.privateDraft) fd.append("private_draft", "true");
    return fetch(apiUrl("/api/v1/jobs"), requestInit({ method: "POST", body: fd })).then(
      (r) => j<Job>(r)
    );
  },

  getJob: (id: string) =>
    fetchHubRead(apiUrl(`/api/v1/jobs/${id}`), requestInit()).then((r) => j<Job>(r)),

  listJobs: (signal?: AbortSignal) =>
    fetchHubRead(apiUrl("/api/v1/jobs"), requestInit({ signal })).then(j<{ jobs: Job[] }>),

  changeJob: (id: string, action: "cancel" | "retry") =>
    fetch(apiUrl(`/api/v1/jobs/${id}/${action}`), requestInit({ method: "POST" })).then(j<Job>),

  listAssets: (signal?: AbortSignal) =>
    fetchHubRead(apiUrl("/api/v1/assets"), requestInit({ signal })).then((r) =>
      j<{ assets: Asset[] }>(r)
    ),

  getAsset: async (id: string, share?: PostcardAccess, signal?: AbortSignal) =>
    fetchScene(share ? postcardPath(id, share) : apiUrl(`/api/v1/assets/${id}`), share, signal).then(j<Asset>),

  savePostcard: (id: string, postcard: Postcard) =>
    fetch(apiUrl(`/api/v1/assets/${id}/postcard`), requestInit({
      method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(postcard),
    })).then(j<Asset>),

  savePostcardCover: (id: string, postcard: Postcard, cover: Blob) => {
    const body = new FormData();
    body.set("postcard", JSON.stringify(postcard));
    body.set("cover", cover, "cover.jpg");
    return fetch(apiUrl(`/api/v1/assets/${id}/postcard-cover`), requestInit({ method: "PUT", body })).then(j<Asset>);
  },

  savePanorama: (file: File, cover: Blob, postcard: Postcard) => {
    const body = new FormData();
    body.set("file", file);
    body.set("cover", cover, "cover.jpg");
    body.set("postcard", JSON.stringify(postcard));
    return fetch(apiUrl("/api/v1/panoramas"), requestInit({ method: "POST", body })).then(j<Asset>);
  },

  listShares: (id: string, signal?: AbortSignal) =>
    fetch(apiUrl(`/api/v1/assets/${id}/shares`), requestInit({ signal })).then(j<{ shares: PostcardShare[] }>),

  createShare: (id: string, days: number) =>
    fetch(apiUrl(`/api/v1/assets/${id}/shares?days=${days}`), requestInit({ method: "POST" })).then(j<PostcardShare>),

  revokeShare: async (id: string, shareId: string) => {
    const response = await fetch(apiUrl(`/api/v1/assets/${id}/shares/${shareId}`), requestInit({ method: "DELETE" }));
    if (!response.ok) await j(response);
  },

  selectMemoryPhoto: (eventId: string, signal: AbortSignal) =>
    // This POST only looks up the chosen event. Keep its ID in the JSON body.
    fetchHubRead(apiUrl("/api/v1/memory/selection"), requestInit({
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ event_id: eventId }), signal,
    })).then(j<{ media: MemoryMedia[]; status: "ready"; next_cursor?: undefined }>),

  listMemoryMedia: (type: "image" | "video" = "image", signal?: AbortSignal, after?: string) =>
    fetchHubRead(apiUrl(`/api/v1/memory/media?type=${type}${after ? `&after=${encodeURIComponent(after)}` : ""}`), requestInit({ signal })).then((r) =>
      j<{ media: MemoryMedia[]; status?: "ready" | "disconnected" | "unavailable"; next_cursor?: string }>(r)
    ),

  assetFileUrl: (id: string, format: string) =>
    apiUrl(`/api/v1/assets/${id}/file?format=${format}`),

  /*
    Consumed as an `<img src>` (Gallery), which is why a plain-HTTP server on a private
    address shows splats but no thumbnails: an element load cannot carry the annotation
    that exempts a local request from mixed-content blocking. `describeTarget` warns
    about it rather than letting it be discovered.
  */
  thumbnailUrl: (id: string) => apiUrl(`/api/v1/assets/${id}/thumbnail`),
};

// Poll a job to completion.
export async function waitForJob(
  id: string,
  onUpdate?: (job: Job) => void,
  intervalMs = 1500,
  timeoutMs = 20 * 60 * 1000
): Promise<Job> {
  const start = Date.now();
  const connection = getConnectionRevision();
  // eslint-disable-next-line no-constant-condition
  while (true) {
    if (getConnectionRevision() !== connection) throw new Error("The processing server changed.");
    const job = await api.getJob(id);
    if (getConnectionRevision() !== connection) throw new Error("The processing server changed.");
    onUpdate?.(job);
    if (job.status === "done" || job.status === "error" || job.status === "cancelled") return job;
    if (Date.now() - start > timeoutMs) throw new Error("Timed out waiting for job.");
    await new Promise((r) => setTimeout(r, intervalMs));
  }
}

// Best on-the-wire format available for an asset.
export function bestFormat(asset: Asset): { format: string; url: string } {
  const order = asset.kind === "mesh" ? ["glb", "gltf"] : ["spz", "sog", "ply", "splat"];
  const fmt = order.find((f) => asset.formats[f]) || Object.keys(asset.formats)[0];
  return { format: fmt, url: api.assetFileUrl(asset.asset_id, fmt) };
}

// Format the Spark viewer's format registry can parse, smallest-on-the-wire first.
export function viewerSplatFormat(asset: Asset): string {
  return ["spz", "sog", "ply"].find((f) => asset.formats[f]) || Object.keys(asset.formats)[0];
}

// Download an asset artifact as a named File (so the viewer's extension-based format
// detection works regardless of the query-string download URL).
export type PostcardAccess = { key: string; hub?: string };

function postcardPath(id: string, share: PostcardAccess): string {
  if (!/^[0-9a-f]{32}\.[A-Za-z0-9_-]{43}$/.test(share.key)) {
    throw new Error("This postcard link is incomplete.");
  }
  const assetId = encodeURIComponent(id);
  // Older links opened the viewer on the same Hub and used the asset route.
  if (share.hub === undefined) return `/api/v1/assets/${assetId}`;
  try {
    const hub = new URL(share.hub);
    if (hub.protocol === "https:" && !hub.username && !hub.password && !hub.search &&
        !hub.hash && hub.pathname === "/" && classifyHost(hub.hostname) !== "loopback") {
      return `${hub.origin}/api/v1/shared/${assetId}`;
    }
  } catch { /* Fall through to the invalid-address message. */ }
  throw new Error("This postcard link has an invalid Hub address.");
}

async function fetchScene(url: string, share?: PostcardAccess, signal?: AbortSignal): Promise<Response> {
  if (share) {
    return fetch(url, {
      signal, headers: { "X-Postcard-Key": share.key }, credentials: "omit",
      redirect: "error", referrerPolicy: "no-referrer", cache: "no-store",
    });
  }

  return fetchHubRead(url, requestInit({ signal }));
}

// For repeatable reads only. Never use for job submission, uploads or sharing.
async function fetchHubRead(url: string, init: ReturnType<typeof requestInit>): Promise<Response> {
  if (getApiTarget() !== SAME_ORIGIN) return fetch(url, init);
  const connection = getConnectionRevision();
  try {
    return await fetch(url, init);
  } catch (error) {
    // Retry once before headers, while the same Hub and account are still active.
    if (!(error instanceof TypeError) || init.signal?.aborted || getApiTarget() !== SAME_ORIGIN ||
        getConnectionRevision() !== connection || authHeaders().Authorization !== init.headers.Authorization) {
      throw error;
    }
    return fetch(url, init);
  }
}

export async function fetchAssetAsFile(asset: Asset, format: string, signal?: AbortSignal, share?: PostcardAccess): Promise<File> {
  const url = share
    ? `${postcardPath(asset.asset_id, share)}/file?format=${encodeURIComponent(format)}`
    : api.assetFileUrl(asset.asset_id, format);
  const res = await fetchScene(url, share, signal);
  await checkResponse(res);
  const blob = await res.blob();
  return new File([blob], `model.${format}`, { type: blob.type });
}

/** An image element cannot attach a bearer; fetch its bytes and hand it a blob URL. */
export async function fetchAssetThumbnail(id: string, signal?: AbortSignal): Promise<Blob> {
  const res = await fetch(api.thumbnailUrl(id), requestInit({ signal }));
  await checkResponse(res);
  return res.blob();
}
