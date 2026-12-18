import crypto from "node:crypto";
import { PACK_TASK_NAMES, PLATFORM_TASK_NAMES } from "./doctor-service.js";

type OpenApiMethod = "get" | "post" | "put" | "delete";

export type OpenApiQuerySpec =
  string | readonly [string, string | Record<string, unknown>];

// [method, path, tag, summary, responseSchema?, requestSchema?, queryParams?]
export type OpenApiRouteTuple = readonly [
  OpenApiMethod,
  string,
  string,
  string,
  (string | undefined)?,
  (string | undefined)?,
  (readonly OpenApiQuerySpec[])?,
];

const int0 = { type: "integer", minimum: 0 };
const intR = (minimum: number, maximum: number) => ({
  type: "integer",
  minimum,
  maximum,
});

export const OPENAPI_ROUTE_SPECS: readonly OpenApiRouteTuple[] = [
  ["get", "/api/health", "Meta", "Health", "HealthReport"],
  ["get", "/api/openapi.json", "Meta", "OpenAPI spec", "Obj"],
  ["get", "/api/settings", "Settings", "Read settings", "PublicStudioSettings"],
  [
    "put",
    "/api/settings",
    "Settings",
    "Update settings",
    "PublicStudioSettings",
    "Obj",
  ],
  ["get", "/api/doctor", "Doctor", "Diagnostics", "DoctorReport"],
  ["post", "/api/doctor/run", "Doctor", "Run job", "JobRecord", "DoctorRun"],
  ["get", "/api/jobs", "Jobs", "List jobs"],
  ["get", "/api/jobs/{jobId}", "Jobs", "Get job", "JobRecord"],
  ["post", "/api/jobs/{jobId}/cancel", "Jobs", "Cancel job", "JobRecord"],
  ["get", "/api/jobs/{jobId}/stream", "Jobs", "SSE job log"],
  ["get", "/api/packs", "Packs", "List packs"],
  [
    "post",
    "/api/packs/mount",
    "Packs",
    "Mount pack",
    "PackDetail",
    "MountPath",
  ],
  [
    "post",
    "/api/packs/unmount",
    "Packs",
    "Unmount pack",
    undefined,
    "MountPath",
  ],
  ["get", "/api/packs/{packId}", "Packs", "Pack detail", "PackDetail"],
  [
    "put",
    "/api/packs/{packId}/manifest",
    "Packs",
    "Update manifest",
    "PackDetail",
  ],
  ["put", "/api/packs/{packId}/board", "Packs", "Update board", "PackDetail"],
  ["post", "/api/packs/{packId}/validate-deck", "Packs", "Validate deck"],
  [
    "get",
    "/api/packs/{packId}/cards",
    "Packs",
    "List cards",
    undefined,
    undefined,
    ["set", "q", "status", ["limit", int0], ["offset", int0]],
  ],
  ["put", "/api/packs/{packId}/cards/{cardId}", "Packs", "Update card"],
  ["get", "/api/packs/{packId}/art/{cardId}", "Packs", "Card art"],
  ["get", "/api/packs/{packId}/inbox", "Authoring", "List inbox"],
  ["post", "/api/packs/{packId}/inbox/upload", "Authoring", "Upload inbox"],
  [
    "post",
    "/api/packs/{packId}/hooks/fetch",
    "Authoring",
    "Fetch hook",
    "JobRecord",
  ],
  [
    "post",
    "/api/packs/{packId}/hooks/art-extract",
    "Authoring",
    "Art hook",
    "JobRecord",
  ],
  [
    "get",
    "/api/packs/{packId}/drafts",
    "Authoring",
    "List drafts",
    undefined,
    undefined,
    ["status", "q", ["limit", int0], ["offset", int0]],
  ],
  ["put", "/api/packs/{packId}/drafts/{cardId}", "Authoring", "Upsert draft"],
  [
    "post",
    "/api/packs/{packId}/drafts/batch-verify",
    "Authoring",
    "Batch verify",
    undefined,
    "CardIds",
  ],
  ["post", "/api/packs/{packId}/authoring/compile", "Authoring", "Compile"],
  ["post", "/api/packs/{packId}/authoring/emit", "Authoring", "Emit code"],
  [
    "post",
    "/api/packs/{packId}/authoring/llm-generate",
    "Authoring",
    "LLM generate",
    undefined,
    "LlmGenerate",
  ],
  [
    "get",
    "/api/packs/{packId}/authoring/agent-batches",
    "Authoring",
    "List batches",
  ],
  [
    "post",
    "/api/packs/{packId}/authoring/agent-batch/export",
    "Authoring",
    "Export batch",
  ],
  [
    "post",
    "/api/packs/{packId}/authoring/agent-batch/import",
    "Authoring",
    "Import batch",
  ],
  ["post", "/api/packs/{packId}/authoring/test-card", "Authoring", "Test card"],
  ["post", "/api/packs/{packId}/trust", "Authoring", "Set trust"],
  ["get", "/api/packs/{packId}/audit", "Authoring", "Audit pack"],
  ["post", "/api/packs/{packId}/audit", "Authoring", "Custom audit"],
  ["get", "/api/nakama/status", "Nakama", "Status", "NakamaStatusReport"],
  ["get", "/api/nakama/metrics", "Nakama", "Metrics"],
  ["get", "/api/nakama/packs/{packId}", "Nakama", "Client pack"],
  ["post", "/api/nakama/rooms/create", "Nakama", "Create room"],
  ["get", "/api/nakama/rooms/{code}", "Nakama", "Room status"],
  ["get", "/api/nakama/series/{code}", "Nakama", "Series status"],
  ["post", "/api/nakama/series/{code}/recover", "Nakama", "Recover series"],
  [
    "get",
    "/api/nakama/replays",
    "Nakama",
    "List replays",
    undefined,
    undefined,
    [
      "packId",
      "formatId",
      ["outcome", { type: "string", enum: ["win", "loss", "draw"] }],
      ["sinceMs", int0],
      ["untilMs", int0],
    ],
  ],
  ["post", "/api/nakama/replays/batch-delete", "Nakama", "Batch delete"],
  ["get", "/api/nakama/replays/{replayId}", "Nakama", "Get replay"],
  ["delete", "/api/nakama/replays/{replayId}", "Nakama", "Delete replay"],
  [
    "get",
    "/api/nakama/replays/{replayId}/frames",
    "Nakama",
    "Fetch replay frames",
    "ReplayTimelineChunk",
    undefined,
    [
      ["viewerKind", { type: "string", enum: ["spectator", "seat"] }],
      ["viewerSeat", int0],
      ["startStep", int0],
      ["maxFrames", intR(1, 200)],
      ["includeLegalActions", "boolean"],
      ["compactTopology", "boolean"],
      ["deltaEncode", "boolean"],
      ["maxResponseBytes", intR(1024, 2097152)],
    ],
  ],
  [
    "post",
    "/api/nakama/ops/prune-rooms",
    "Nakama",
    "Prune rooms",
    undefined,
    "PruneRooms",
  ],
  [
    "post",
    "/api/nakama/ops/prune-replays",
    "Nakama",
    "Prune replays",
    undefined,
    "PruneReplays",
  ],
];

let cachedSpec: Record<string, unknown> | undefined;
let cachedEtag: string | undefined;
const ref = (n: string) => ({ $ref: `#/components/schemas/${n}` });
const obj = (properties: Record<string, unknown>, required?: string[]) => ({
  type: "object",
  ...(required ? { required } : {}),
  properties,
});

export function getOpenApiSpec(): Record<string, unknown> {
  if (cachedSpec) return cachedSpec;
  const err = {
    description: "Error",
    content: { "application/json": { schema: ref("ApiErrorBody") } },
  };
  const paths: Record<string, Record<string, unknown>> = {};
  for (const [
    m,
    p,
    tag,
    summary,
    respRef,
    reqRef,
    querySpecs,
  ] of OPENAPI_ROUTE_SPECS) {
    const params: Array<Record<string, unknown>> = Array.from(
      p.matchAll(/\{(\w+)\}/g),
      (g) => ({
        name: g[1]!,
        in: "path",
        required: true,
        schema: { type: "string" },
      }),
    );
    if (querySpecs) {
      for (const spec of querySpecs) {
        const [qName, qSchema] =
          typeof spec === "string" ? [spec, "string"] : spec;
        params.push({
          name: qName,
          in: "query",
          schema: typeof qSchema === "string" ? { type: qSchema } : qSchema,
        });
      }
    }
    const ok =
      m === "post" &&
      (p === "/api/packs/mount" ||
        p.endsWith("/upload") ||
        p.endsWith("/export") ||
        p.endsWith("/create"))
        ? "201"
        : m === "post" && (p === "/api/doctor/run" || p.includes("/hooks/"))
          ? "202"
          : "200";
    (paths[p] ??= {})[m] = {
      tags: [tag],
      summary,
      ...(params.length ? { parameters: params } : {}),
      ...(reqRef
        ? {
            requestBody: {
              required: true,
              content: { "application/json": { schema: ref(reqRef) } },
            },
          }
        : {}),
      responses: {
        [ok]: {
          description: "OK",
          ...(respRef
            ? { content: { "application/json": { schema: ref(respRef) } } }
            : {}),
        },
        default: err,
      },
    };
  }
  const str = { type: "string" };
  const anyObj = { type: "object" };
  const fieldKinds: Record<string, Record<string, unknown>> = {
    s: str,
    b: { type: "boolean" },
    i0: int0,
    o: anyObj,
    as: { type: "array", items: str },
    ao: { type: "array", items: anyObj },
  };
  const specObj = (spec: string, req?: string) => {
    const props: Record<string, unknown> = {};
    for (const part of spec.split(",")) {
      const [k, t] = part.split(":");
      props[k!] = fieldKinds[t!] ?? anyObj;
    }
    return obj(props, req ? req.split(",") : undefined);
  };
  cachedSpec = {
    openapi: "3.1.0",
    info: { title: "Multi-TCG Pack Studio API", version: "1.0.0" },
    servers: [{ url: "/" }],
    paths,
    components: {
      schemas: {
        Obj: anyObj,
        HealthReport: specObj(
          "ok:b,service:s,timestamp:s,packsCount:i0,stagedPacksCount:i0,activeSseStreams:i0,oldestRunningJobAgeMs:i0,packMutex:o,truncatedJobs:i0,reapedOrphanJobs:i0,cacheCounts:o",
          "ok,service,timestamp",
        ),
        PublicStudioSettings: specObj(
          "mountedPackPaths:as,godotAssetDir:s,nakama:o,llm:o",
          "mountedPackPaths,godotAssetDir,nakama,llm",
        ),
        DoctorReport: specObj(
          "generatedAt:s,platformRoot:s,protocolVersion:s,sdkApiVersion:s,runtime:o,checks:ao,stagedPacks:ao,packs:ao",
          "generatedAt,platformRoot,protocolVersion,sdkApiVersion,checks,stagedPacks,packs",
        ),
        PackDetail: specObj(
          "summary:o,manifest:o,board:o,presetValidations:ao,sets:as,cardTypes:as,colors:as",
          "summary,manifest,board,presetValidations,sets,cardTypes,colors",
        ),
        NakamaStatusReport: specObj(
          "online:b,httpUrl:s,consoleUrl:s,checkedAt:s,service:s,protocolVersion:s,packCount:i0,packRefs:as,packs:ao,caches:o,metrics:o,error:s",
          "online,httpUrl,consoleUrl,checkedAt,packCount,packRefs,packs",
        ),
        ApiErrorBody: obj(
          {
            error: obj(
              { code: str, message: str, details: { type: "array" } },
              ["code", "message"],
            ),
          },
          ["error"],
        ),
        JobRecord: obj(
          {
            jobId: str,
            task: str,
            status: {
              type: "string",
              enum: ["running", "succeeded", "failed"],
            },
            exitCode: { type: ["integer", "null"] },
          },
          ["jobId", "task", "status"],
        ),
        MountPath: obj({ path: str }, ["path"]),
        CardIds: obj({ cardIds: { type: "array", items: str } }, ["cardIds"]),
        DoctorRun: obj(
          {
            task: {
              type: "string",
              enum: [...PLATFORM_TASK_NAMES, ...PACK_TASK_NAMES],
            },
            packId: str,
          },
          ["task"],
        ),
        LlmGenerate: obj(
          {
            cardIds: { type: "array", minItems: 1, maxItems: 50, items: str },
            dryRun: { type: "boolean" },
            instructions: str,
          },
          ["cardIds"],
        ),
        PruneRooms: obj({
          finishedTtlMs: int0,
          abandonedTtlMs: int0,
          maxDeletes: { type: "integer", minimum: 1, maximum: 100 },
          roomCursor: str,
          seriesCursor: str,
        }),
        PruneReplays: obj({
          maxAgeMs: int0,
          maxDeletes: { type: "integer", minimum: 1, maximum: 100 },
          cursor: str,
        }),
        ReplayTimelineChunk: obj(
          {
            totalFrames: int0,
            startStep: int0,
            nextStartStep: int0,
            truncated: { type: "boolean" },
            topology: anyObj,
            checkpoint: anyObj,
            frames: { type: "array", items: anyObj },
            deltaFrames: { type: "array", items: anyObj },
          },
          ["totalFrames", "startStep", "nextStartStep", "truncated", "frames"],
        ),
      },
    },
  };
  return cachedSpec;
}

export function getOpenApiEtag(): string {
  if (!cachedEtag) {
    const hash = crypto
      .createHash("sha256")
      .update(JSON.stringify(getOpenApiSpec()))
      .digest("hex")
      .slice(0, 16);
    cachedEtag = `W/"openapi-${hash}"`;
  }
  return cachedEtag;
}
