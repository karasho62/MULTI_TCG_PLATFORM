import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import {
  isAbortError,
  SAFE_READ_ONLY_GET_PATHS,
  studioApi,
  type OpenApiOperationDoc,
  type OpenApiSpecDoc,
  type ReadOnlyGetPreviewResult,
} from "../api.js";
import { useI18n } from "../i18n.js";
import { useDialogFocus } from "../useDialogFocus.js";
import { ErrorBanner, type BannerState } from "./ErrorBanner.js";
import { JsonPreviewPanel } from "./JsonPreviewPanel.js";

const DEFAULT_TAGS = [
  "Meta",
  "Settings",
  "Doctor",
  "Jobs",
  "Packs",
  "Authoring",
  "Nakama",
] as const;

const HTTP_METHODS = ["GET", "POST", "PUT", "DELETE"] as const;
type HttpMethod = (typeof HTTP_METHODS)[number];

type RouteEntry = {
  id: string;
  method: string;
  path: string;
  tags: string[];
  summary: string;
  operation: OpenApiOperationDoc;
};

export type OpenApiExplorerModalProps = {
  open: boolean;
  onClose: () => void;
  fallbackFocusRef?: RefObject<HTMLElement | null>;
  onOpenSettings?: () => void;
};

function methodPillClass(method: string): string {
  switch (method.toUpperCase()) {
    case "GET":
      return "pill ok";
    case "POST":
      return "pill info";
    case "PUT":
    case "PATCH":
      return "pill warn";
    case "DELETE":
      return "pill error";
    default:
      return "pill";
  }
}

function collectReferencedSchemas(
  root: unknown,
  allSchemas: Record<string, unknown> | undefined,
): Record<string, unknown> {
  if (!allSchemas) return {};
  const found: Record<string, unknown> = {};
  const visited = new Set<unknown>();
  const queue: unknown[] = [root];

  while (queue.length > 0) {
    const node = queue.shift();
    if (!node || typeof node !== "object" || visited.has(node)) continue;
    visited.add(node);
    if (Array.isArray(node)) {
      for (const item of node) queue.push(item);
      continue;
    }
    const obj = node as Record<string, unknown>;
    if (typeof obj.$ref === "string") {
      const prefix = "#/components/schemas/";
      if (obj.$ref.startsWith(prefix)) {
        const schemaName = obj.$ref.slice(prefix.length);
        if (
          Object.prototype.hasOwnProperty.call(allSchemas, schemaName) &&
          !Object.prototype.hasOwnProperty.call(found, schemaName)
        ) {
          const schemaDef = allSchemas[schemaName];
          found[schemaName] = schemaDef;
          queue.push(schemaDef);
        }
      }
    }
    for (const val of Object.values(obj)) {
      if (val && typeof val === "object") queue.push(val);
    }
  }
  return found;
}

function flattenRoutes(spec: OpenApiSpecDoc | null): RouteEntry[] {
  if (!spec?.paths) return [];
  const entries: RouteEntry[] = [];
  for (const [routePath, methods] of Object.entries(spec.paths)) {
    if (!methods || typeof methods !== "object") continue;
    for (const [rawMethod, operation] of Object.entries(methods)) {
      const method = rawMethod.toUpperCase();
      if (!operation || typeof operation !== "object") continue;
      entries.push({
        id: `${method} ${routePath}`,
        method,
        path: routePath,
        tags: Array.isArray(operation.tags) ? operation.tags : [],
        summary: operation.summary ?? "",
        operation,
      });
    }
  }
  return entries;
}

export function OpenApiExplorerModal({
  open,
  onClose,
  fallbackFocusRef,
  onOpenSettings,
}: OpenApiExplorerModalProps) {
  const { t } = useI18n();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const specAbortRef = useRef<AbortController | null>(null);
  const probeAbortRef = useRef<AbortController | null>(null);

  const [spec, setSpec] = useState<OpenApiSpecDoc | null>(null);
  const [loadingSpec, setLoadingSpec] = useState(false);
  const [banner, setBanner] = useState<BannerState | null>(null);

  const [searchQuery, setSearchQuery] = useState("");
  const [selectedTag, setSelectedTag] = useState("ALL");
  const [selectedMethod, setSelectedMethod] = useState<"ALL" | HttpMethod>(
    "ALL",
  );
  const [selectedRouteId, setSelectedRouteId] = useState<string | null>(null);

  const [probing, setProbing] = useState(false);
  const [probeResult, setProbeResult] =
    useState<ReadOnlyGetPreviewResult | null>(null);

  const loadSpec = useCallback(async () => {
    specAbortRef.current?.abort();
    const controller = new AbortController();
    specAbortRef.current = controller;
    setLoadingSpec(true);
    setBanner(null);
    try {
      const doc = await studioApi.getOpenApiSpec(controller.signal);
      if (controller.signal.aborted) return;
      setSpec(doc);
    } catch (err) {
      if (controller.signal.aborted || isAbortError(err)) return;
      setBanner({
        kind: "error",
        text: err instanceof Error ? err.message : String(err),
        error: err,
      });
    } finally {
      if (!controller.signal.aborted) setLoadingSpec(false);
    }
  }, []);

  useEffect(() => {
    if (!open) {
      specAbortRef.current?.abort();
      probeAbortRef.current?.abort();
      setProbing(false);
      return;
    }
    void loadSpec();
    return () => {
      specAbortRef.current?.abort();
      probeAbortRef.current?.abort();
    };
  }, [open, loadSpec]);

  useDialogFocus({
    open,
    containerRef: dialogRef,
    initialFocusRef: searchInputRef,
    ...(fallbackFocusRef ? { fallbackFocusRef } : {}),
    onEscape: () => {
      if (searchQuery.trim().length > 0) {
        setSearchQuery("");
        searchInputRef.current?.focus();
        return;
      }
      onClose();
    },
  });

  const allRoutes = useMemo(() => flattenRoutes(spec), [spec]);

  const availableTags = useMemo(() => {
    const tagSet = new Set<string>(DEFAULT_TAGS);
    for (const r of allRoutes) {
      for (const tag of r.tags) tagSet.add(tag);
    }
    return Array.from(tagSet);
  }, [allRoutes]);

  const filteredRoutes = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return allRoutes.filter((r) => {
      if (selectedTag !== "ALL" && !r.tags.includes(selectedTag)) return false;
      if (selectedMethod !== "ALL" && r.method !== selectedMethod) return false;
      if (!q) return true;
      return (
        r.path.toLowerCase().includes(q) ||
        r.summary.toLowerCase().includes(q) ||
        (r.operation.operationId ?? "").toLowerCase().includes(q) ||
        r.tags.some((tag) => tag.toLowerCase().includes(q))
      );
    });
  }, [allRoutes, searchQuery, selectedTag, selectedMethod]);

  const selectedRoute = useMemo(() => {
    if (filteredRoutes.length === 0) return null;
    if (selectedRouteId) {
      const match = filteredRoutes.find((r) => r.id === selectedRouteId);
      if (match) return match;
    }
    return filteredRoutes[0] ?? null;
  }, [filteredRoutes, selectedRouteId]);

  useEffect(() => {
    probeAbortRef.current?.abort();
    setProbeResult(null);
    setProbing(false);
  }, [selectedRoute?.id]);

  const selectedSchemaPayload = useMemo(() => {
    if (!selectedRoute) return null;
    const referencedSchemas = collectReferencedSchemas(
      selectedRoute.operation,
      spec?.components?.schemas,
    );
    return {
      method: selectedRoute.method,
      path: selectedRoute.path,
      ...selectedRoute.operation,
      ...(Object.keys(referencedSchemas).length > 0
        ? { referencedSchemas }
        : {}),
    };
  }, [selectedRoute, spec]);

  const canProbeSelected =
    selectedRoute !== null &&
    selectedRoute.method === "GET" &&
    SAFE_READ_ONLY_GET_PATHS.has(selectedRoute.path);

  const handleRunProbe = async () => {
    if (!selectedRoute || !canProbeSelected || probing) return;
    probeAbortRef.current?.abort();
    const controller = new AbortController();
    probeAbortRef.current = controller;
    setProbing(true);
    setBanner(null);
    try {
      const result = await studioApi.readOnlyGetPreview(
        selectedRoute.path,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      setProbeResult(result);
    } catch (err) {
      if (controller.signal.aborted || isAbortError(err)) return;
      setBanner({
        kind: "error",
        text: err instanceof Error ? err.message : String(err),
        error: err,
      });
    } finally {
      if (!controller.signal.aborted) setProbing(false);
    }
  };

  if (!open) return null;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        ref={dialogRef}
        className="modal-panel"
        style={{ width: "min(960px, 100%)" }}
        role="dialog"
        aria-modal="true"
        aria-labelledby="openapi-modal-title"
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="stack">
          <div className="row-between">
            <div>
              <h2 id="openapi-modal-title" className="panel-title">
                {t("openapi.title")}
              </h2>
              <div className="muted" style={{ fontSize: 12 }}>
                {t("openapi.subtitle")}
                {spec?.openapi && spec.info?.version
                  ? ` (OpenAPI ${spec.openapi} · v${spec.info.version})`
                  : ""}
              </div>
            </div>
            <div className="row">
              <button
                type="button"
                className="sm"
                aria-disabled={loadingSpec}
                onClick={() => {
                  if (!loadingSpec) void loadSpec();
                }}
              >
                {t("openapi.reload")}
              </button>
              <button type="button" className="sm ghost" onClick={onClose}>
                {t("common.close")}
              </button>
            </div>
          </div>

          {banner && (
            <ErrorBanner
              banner={banner}
              onDismiss={() => setBanner(null)}
              onRetry={() => void loadSpec()}
              onOpenSettings={onOpenSettings}
            />
          )}

          <div className="grid-3">
            <div className="field">
              <label htmlFor="openapi-search">
                {t("openapi.search_label")}
              </label>
              <input
                ref={searchInputRef}
                id="openapi-search"
                type="search"
                value={searchQuery}
                placeholder={t("openapi.search_placeholder")}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="openapi-tag-filter">
                {t("openapi.tag_label")}
              </label>
              <select
                id="openapi-tag-filter"
                value={selectedTag}
                onChange={(e) => setSelectedTag(e.target.value)}
              >
                <option value="ALL">{t("openapi.tag_all")}</option>
                {availableTags.map((tag) => (
                  <option key={tag} value={tag}>
                    {tag}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="openapi-method-filter">
                {t("openapi.method_label")}
              </label>
              <select
                id="openapi-method-filter"
                value={selectedMethod}
                onChange={(e) =>
                  setSelectedMethod(e.target.value as "ALL" | HttpMethod)
                }
              >
                <option value="ALL">{t("openapi.method_all")}</option>
                {HTTP_METHODS.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {loadingSpec && !spec ? (
            <div className="muted" role="status" aria-live="polite">
              {t("openapi.loading")}
            </div>
          ) : (
            <div className="grid-2" style={{ alignItems: "start" }}>
              <div className="stack" style={{ minWidth: 0 }}>
                <div className="muted" style={{ fontSize: 12 }}>
                  {t("openapi.routes_heading", {
                    count: filteredRoutes.length,
                  })}
                </div>
                {filteredRoutes.length === 0 ? (
                  <div className="panel muted" style={{ padding: 12 }}>
                    {t("openapi.empty_routes")}
                  </div>
                ) : (
                  <div className="table-wrap" style={{ maxHeight: 360 }}>
                    <table>
                      <thead>
                        <tr>
                          <th>{t("openapi.method_label")}</th>
                          <th>Path</th>
                          <th>{t("openapi.tag_label")}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {filteredRoutes.map((route) => {
                          const isSelected = selectedRoute?.id === route.id;
                          return (
                            <tr
                              key={route.id}
                              className={`selectable${isSelected ? " selected" : ""}`}
                              onClick={() => setSelectedRouteId(route.id)}
                            >
                              <td>
                                <span className={methodPillClass(route.method)}>
                                  {route.method}
                                </span>
                              </td>
                              <td className="mono">
                                <button
                                  type="button"
                                  className="sm ghost"
                                  style={{
                                    textAlign: "left",
                                    padding: "2px 4px",
                                  }}
                                  aria-pressed={isSelected}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setSelectedRouteId(route.id);
                                  }}
                                >
                                  {route.path}
                                </button>
                              </td>
                              <td className="muted">
                                {route.tags.join(", ") || "-"}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              <div className="stack" style={{ minWidth: 0 }}>
                {selectedRoute && (
                  <>
                    <div className="row-between" style={{ gap: 8 }}>
                      <div className="row" style={{ gap: 6 }}>
                        <span className={methodPillClass(selectedRoute.method)}>
                          {selectedRoute.method}
                        </span>
                        <span className="mono" style={{ fontSize: 12.5 }}>
                          {selectedRoute.path}
                        </span>
                      </div>
                      {canProbeSelected && (
                        <button
                          type="button"
                          className="sm primary"
                          aria-disabled={probing}
                          onClick={() => {
                            if (!probing) void handleRunProbe();
                          }}
                        >
                          {probing
                            ? t("openapi.probing")
                            : t("openapi.probe_button")}
                        </button>
                      )}
                    </div>
                    {!canProbeSelected && (
                      <div className="muted" style={{ fontSize: 12 }}>
                        {t("openapi.probe_guard_hint")}
                      </div>
                    )}
                    {selectedRoute.summary && (
                      <div style={{ fontSize: 12.5 }}>
                        {selectedRoute.summary}
                      </div>
                    )}
                    <JsonPreviewPanel
                      data={selectedSchemaPayload}
                      label={t("openapi.schema_label")}
                    />
                    {probeResult && (
                      <div className="stack" style={{ gap: 6 }}>
                        <div className="row-between">
                          <span className="muted" style={{ fontSize: 12 }}>
                            {t("openapi.probe_result_label", {
                              status: probeResult.status,
                            })}
                          </span>
                          <span className="pill mono">
                            {probeResult.contentType}
                          </span>
                        </div>
                        {probeResult.format === "text" ? (
                          <pre
                            className="studio-diff-list mono"
                            style={{
                              margin: 0,
                              maxHeight: 240,
                              overflow: "auto",
                              whiteSpace: "pre-wrap",
                              wordBreak: "break-word",
                            }}
                          >
                            {probeResult.rawText}
                          </pre>
                        ) : (
                          <JsonPreviewPanel
                            data={probeResult.data}
                            label={t("openapi.probe_result_label", {
                              status: probeResult.status,
                            })}
                          />
                        )}
                      </div>
                    )}
                  </>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
