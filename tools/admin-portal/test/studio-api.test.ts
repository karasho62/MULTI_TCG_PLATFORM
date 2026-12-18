import { WorkspaceRegistry } from "../server/workspace-registry.js";
import {
  applyGeneratedProposalToStore,
  batchVerifyDrafts,
  compilePackCards,
  emitPackCode,
  exportAgentBatch,
  getDraftCardViews,
  getDraftCardViewsPaged,
  importAgentBatch,
  loadAuthoringStore,
  loadAuthoringStoreReadOnly,
  prepareAuditCommand,
  runPackAudit,
  upsertCardDraft,
} from "../server/authoring-service.js";
import {
  computeCardSourceDigest as computeFastDigest,
  evictPackCaches,
  filterPackCardLazyEntries,
  findPackCardMetadata,
  getPackCacheStats,
  getPackDetail,
  setMaxCardFileCacheBytesForTests,
  updatePackCard,
  computeDistFreshness,
  readPackManifest,
  validateDeckForPack,
} from "../server/pack-service.js";
import type { TestContext } from "node:test";
import {
  resolveInsideDir,
  resolveInsideDirForWrite,
  isPathWritableOrCreatable,
  JobManager,
  packLockKey,
  packMutex,
  StudioError,
  buildIsolatedHookEnv,
  formatSseFrame,
  runSubprocess,
  readBoundedResponseText,
  parseUpstreamJson,
  sanitizeErrorText,
  withReadOnlyPackGuard,
  withReadOnlyPackGuardAsync,
} from "../server/command-utils.js";
import {
  clearDoctorToolchainCacheForTests,
  getDoctorToolchainCacheSizesForTests,
  PACK_TASK_NAMES,
  PLATFORM_TASK_NAMES,
  runDoctorReport,
} from "../server/doctor-service.js";
import {
  generateCardRulesWithLlm,
  getLlmRuntimeStats,
  resetLlmCircuitBreakersForTests,
  resetLlmRuntimeStatsForTests,
} from "../server/llm-client.js";
import {
  callNakamaRpc,
  clearNakamaReadCache,
  getNakamaReplayFrames,
} from "../server/nakama-ops-service.js";
import { getOpenApiSpec, OPENAPI_ROUTE_SPECS } from "../server/openapi.js";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import zlib from "node:zlib";
import { computeCardSourceDigest } from "@tcg/platform-kernel";
import {
  createStudioApp,
  createStudioAuditLoggerFromEnv,
  type StudioAuditLogEvent,
  type StudioAppHandle,
} from "../server/index.js";
import type {
  AgentBatchExportResult,
  AgentBatchImportResult,
  AuthoringCardDraft,
  CompileResult,
  DoctorReport,
  DraftCardView,
  EmitPackCodeResult,
  InboxScanResult,
  LlmGenerateResult,
  NakamaBatchDeleteResult,
  NakamaPruneReplaysResult,
  NakamaPruneRoomsResult,
  NakamaStatusReport,
  PackAuditReport,
  PackDetail,
  PackSummary,
  PublicStudioSettings,
  StudioErrorCode,
} from "../server/studio-types.js";

function createFixturePack(
  packDir: string,
  options: {
    packId: string;
    protocolVersion?: string;
    minSdkVersion?: string;
    withStudioConfig?: boolean;
  },
): void {
  fs.mkdirSync(path.join(packDir, "cards"), { recursive: true });
  fs.mkdirSync(path.join(packDir, "src"), { recursive: true });

  const manifest = {
    schema: "tcg-pack-manifest-1",
    packId: options.packId,
    packVersion: "0.1.0",
    engineCompat: {
      protocolVersion: options.protocolVersion ?? "tcg-platform-v1",
      minSdkVersion: options.minSdkVersion ?? "1.0.0",
    },
    name: { en: `Fixture Pack ${options.packId}` },
    locales: ["en", "ja", "zh"],
    defaultLocale: "en",
    cardFiles: ["cards/set-a.json"],
    boardFile: "board.json",
    rulesEntry: "src/index.ts",
    assetNamespace: options.packId,
    formats: [
      {
        formatId: "std-1v1",
        name: { en: "Standard 1v1" },
        seatCount: 2,
        turnSchedule: "alternating_seat",
        roomKind: "single_table",
        deckRules: {
          sections: [
            {
              sectionId: "main",
              label: { en: "Main Deck" },
              minCards: 4,
              maxCards: 8,
              maxCopiesPerCard: 2,
              allowedCardTypes: ["unit", "spell"],
            },
          ],
          minColors: 1,
          maxColors: 2,
        },
        banlist: {},
        overrides: {},
      },
    ],
    presets: [
      {
        id: "starter-alpha",
        name: { en: "Starter Alpha" },
        colors: ["amber"],
        formatIds: ["std-1v1"],
        deck: {
          sections: {
            main: ["FX-001", "FX-001", "FX-002", "FX-002"],
          },
        },
      },
    ],
  };

  const board = {
    layoutMode: "1v1",
    cardZones: [
      {
        zoneId: "hand",
        label: { en: "Hand" },
        owner: "seat",
        visibility: "owner_only",
        kind: "fan",
        anchor: "hand",
      },
      {
        zoneId: "field",
        label: { en: "Field" },
        owner: "seat",
        visibility: "public",
        kind: "row",
        anchor: "front_row",
        maxSlots: 5,
      },
    ],
  };

  const cards = {
    cards: [
      {
        cardId: "FX-001",
        setId: "SET01",
        name: {
          en: "Clockwork Sentinel",
          ja: "時計仕掛けの番人",
          zh: "发条哨卫",
        },
        cardType: "unit",
        colors: ["amber"],
        cost: 2,
        level: 2,
        stats: { ap: 3, hp: 3 },
        traits: ["Construct"],
        keywords: ["Guard"],
        text: {
          en: "[Deploy] Gain 1 charge counter.",
          ja: "【配備時】チャージを1得る。",
          zh: "【登场】获得1个充能指示物。",
        },
      },
      {
        cardId: "FX-002",
        setId: "SET01",
        name: { en: "Arc Spark" },
        cardType: "spell",
        colors: ["amber"],
        cost: 1,
        level: 1,
        stats: {},
        traits: ["Arcane"],
        keywords: ["Burst"],
        text: {
          en: "[Main] Deal 2 damage to an enemy unit. [Burst] Draw 1 card.",
        },
      },
    ],
  };

  fs.writeFileSync(
    path.join(packDir, "manifest.json"),
    JSON.stringify(manifest, null, 2) + "\n",
  );
  fs.writeFileSync(
    path.join(packDir, "board.json"),
    JSON.stringify(board, null, 2) + "\n",
  );
  fs.writeFileSync(
    path.join(packDir, "cards", "set-a.json"),
    JSON.stringify(cards, null, 2) + "\n",
  );
  fs.writeFileSync(path.join(packDir, "src", "index.ts"), "export {};\n");

  if (options.withStudioConfig) {
    fs.writeFileSync(
      path.join(packDir, "studio.config.json"),
      JSON.stringify(
        {
          schema: "tcg-pack-studio-1",
          packId: options.packId,
          inboxDir: "inbox",
          authoringDir: "authoring",
          assetNamespace: options.packId,
          hooks: {
            fetch: {
              command: "node -e \"console.log('fetch-ok')\"",
              supportedSets: ["SET01", "SET02"],
              supportsWithArt: true,
              supportsCheckUpdates: true,
            },
          },
        },
        null,
        2,
      ) + "\n",
    );
  }
}

async function fetchJson<T>(
  baseUrl: string,
  route: string,
  init?: RequestInit,
): Promise<{ status: number; data: T }> {
  const res = await fetch(`${baseUrl}${route}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
  });
  const text = await res.text();
  const data = (text ? JSON.parse(text) : {}) as T;
  return { status: res.status, data };
}

test("rejects escaping dangling links and symlink write components", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "studio-path-"));
  try {
    assert.equal(
      resolveInsideDir(root, "..allowed"),
      path.join(root, "..allowed"),
    );
    fs.mkdirSync(path.join(root, "nested"));
    fs.symlinkSync("nested", path.join(root, "alias"));
    fs.symlinkSync("../missing", path.join(root, "escape"));
    fs.symlinkSync("escape", path.join(root, "chain"));
    assert.throws(() => resolveInsideDir(root, "chain", "file"), {
      code: "PATH_TRAVERSAL",
    });
    assert.throws(() => resolveInsideDirForWrite(root, "alias", "file"), {
      code: "PATH_TRAVERSAL",
    });
    assert.equal(
      resolveInsideDir(root, "alias", "file"),
      path.join(root, "alias", "file"),
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("bounds child output and settles cancelled jobs once", async () => {
  const cwd = process.cwd();
  const result = await runSubprocess(
    process.execPath,
    ["-e", "console.log('abcdef');console.error('uvwxyz')"],
    { cwd, maxOutputBytes: 3, timeoutMs: 5000 },
  );
  assert.equal(result.stdout, "abc\n[output truncated]");
  assert.equal(result.stderr, "uvw\n[output truncated]");
  assert.equal(result.timedOut, false);
  const jobs = new JobManager();
  const params = {
    cwd,
    task: "wait",
    label: "wait",
    executable: process.execPath,
    args: ["-e", "setTimeout(()=>{},30000)"],
  };
  const first = jobs.startJob(params);
  const second = jobs.startJob(params);
  const statuses: string[] = [];
  for (const job of [first, second])
    jobs.subscribe(job.jobId, (event) => {
      if (event.type === "done") statuses.push(event.status);
    });
  jobs.cancelJob(first.jobId);
  jobs.shutdown();
  assert.deepEqual(statuses, ["failed", "failed"]);
});

test("bounds response streams and maps malformed upstream JSON", async () => {
  await assert.rejects(readBoundedResponseText(new Response("abcdef"), 5), {
    statusCode: 502,
  });
  assert.throws(() => parseUpstreamJson("{", "LLM_INVALID_JSON"), {
    code: "LLM_INVALID_JSON",
    statusCode: 502,
  });
});

function isolatedPack(t: TestContext, hook = false) {
  const platformRoot = fs.mkdtempSync(path.join(os.tmpdir(), "studio-pack-"));
  t.after(() => fs.rmSync(platformRoot, { recursive: true, force: true }));
  const packId = "fixture-unit";
  const dir = path.join(platformRoot, "packs", packId);
  createFixturePack(dir, { packId });
  if (hook)
    fs.writeFileSync(
      path.join(dir, "studio.config.json"),
      JSON.stringify({
        schema: "tcg-pack-studio-1",
        packId,
        hooks: { compile: { command: "node compile.mjs" } },
      }),
    );
  const registry = new WorkspaceRegistry({
    platformRoot,
    externalPacksRoot: null,
    settingsFile: path.join(platformRoot, "settings.json"),
  });
  const pack = registry.getDiscoveredPack(packId);
  if (hook) registry.setPackTrust(pack, true);
  return {
    pack,
    registry,
    dir,
    file: path.join(dir, "authoring", "drafts.json"),
  };
}

test("audit commands keep npm flags separate from script arguments", () => {
  assert.deepEqual(prepareAuditCommand("npm run audit").args, [
    "run",
    "--silent",
    "audit",
    "--",
    "--json",
  ]);
  assert.deepEqual(
    prepareAuditCommand("npm run --silent audit -- --strict").args,
    ["run", "--silent", "audit", "--", "--strict", "--json"],
  );
  assert.deepEqual(
    prepareAuditCommand("C:\\bin\\npm.cmd run-script audit -- --json").args,
    ["run-script", "--silent", "audit", "--", "--json"],
  );
});

function isolatedAudit(t: TestContext, audit: string) {
  const { dir, registry } = isolatedPack(t);
  const packId = "fixture-unit";
  fs.writeFileSync(
    path.join(dir, "studio.config.json"),
    JSON.stringify({
      schema: "tcg-pack-studio-1",
      packId,
      commands: { audit },
    }),
  );
  const pack = registry.getDiscoveredPack(packId);
  registry.setPackTrust(pack, true);
  return {
    dir,
    run: () => runPackAudit(pack, { executeCustomCommand: true, registry }),
  };
}

test("npm audit scripts receive --json and return a parsed report", async (t) => {
  const { dir, run } = isolatedAudit(t, "npm run audit");
  fs.writeFileSync(
    path.join(dir, "package.json"),
    JSON.stringify({ scripts: { audit: "node audit-script.mjs" } }),
  );
  fs.writeFileSync(
    path.join(dir, "audit-script.mjs"),
    [
      'if (!process.argv.includes("--json")) process.exit(1);',
      "console.log(JSON.stringify({ receivedJsonFlag: true, totalCards: 2 }));",
    ].join("\n"),
  );
  const report = await run();
  assert.equal(report.source, "custom_command");
  assert.equal(report.customAudit?.ok, true, report.customAudit?.stderr);
  assert.equal(report.customAudit?.exitCode, 0);
  assert.deepEqual(report.customAudit?.parsed, {
    receivedJsonFlag: true,
    totalCards: 2,
  });
});

test("custom audits accept banners before multiline JSON and preserve invalid output", async (t) => {
  const { dir, run } = isolatedAudit(t, "node audit.mjs");
  const script = path.join(dir, "audit.mjs");
  fs.writeFileSync(
    script,
    'console.log("Starting audit"); console.log("[info] ready"); console.log(JSON.stringify({ totalCards: 2 }, null, 2));',
  );
  const report = await run();
  assert.equal(report.customAudit?.ok, true);
  assert.deepEqual(report.customAudit?.parsed, { totalCards: 2 });
  fs.writeFileSync(script, 'console.log("{}"); console.log("trailing noise");');
  const invalid = await run();
  assert.equal(invalid.customAudit?.parsed, undefined);
  assert.deepEqual(invalid.rawOutput, {
    exitCode: 0,
    stdout: "{}\ntrailing noise\n",
    stderr: "",
  });
});

test("serializes competing revisions and rejects malformed stores without writing", async (t) => {
  const { pack, file } = isolatedPack(t);
  const writes = await Promise.allSettled(
    ["FX-001", "FX-002"].map((id) =>
      upsertCardDraft(pack, id, { expectedRevision: 0, status: "draft" }),
    ),
  );
  assert.deepEqual(
    writes.map((w) => w.status),
    ["fulfilled", "rejected"],
  );
  assert.equal(loadAuthoringStore(pack).revision, 1);
  for (const raw of [
    "{",
    "[]",
    "null",
    JSON.stringify({ schema: "tcg-authoring-drafts-1", drafts: [] }),
    JSON.stringify({ schema: "tcg-authoring-drafts-1", drafts: null }),
  ]) {
    fs.writeFileSync(file, raw);
    await assert.rejects(upsertCardDraft(pack, "FX-001", {}), {
      code: "INVALID_AUTHORING_STORE",
    });
    assert.equal(fs.readFileSync(file, "utf8"), raw);
  }
});

test("fallback records every uncompiled clause and retains inspectable triggers", async (t) => {
  for (const [en, expected] of [
    [
      "Before [Start] One [End] Two\nAfter",
      ["Before", "[Start] One", "[End] Two", "After"],
    ],
    ["Plain prose", ["Plain prose"]],
    ["<Keyword> Action", ["<Keyword> Action"]],
  ] as const) {
    const { pack, registry } = isolatedPack(t);
    await updatePackCard(pack, "FX-001", { text: { en } });
    await compilePackCards(pack, registry, { cardIds: ["FX-001"] });
    const draft = loadAuthoringStore(pack).drafts["FX-001"]!;
    assert.equal(draft.status, "needs_review");
    assert.deepEqual(draft.unparsedClauses, expected);
    if (en.startsWith("Before"))
      assert.deepEqual(draft.declarativeSpec?.triggers, [
        { timing: "Start", rawText: "One" },
        { timing: "End", rawText: "Two" },
      ]);
  }
});

test("agent batch digest fallback protects drift through dismissal, locks and human edits", async (t) => {
  const { pack } = isolatedPack(t);
  const id = "FX-001";
  const initial = await upsertCardDraft(pack, id, {
    reviewNotes: "human",
    scriptSnippet: "manual",
    lockedFields: [],
  });
  const { batchId, markdownPath } = exportAgentBatch(pack, { cardIds: [id] });
  assert.match(fs.readFileSync(markdownPath, "utf8"), /"sourceDigest":/);
  await updatePackCard(pack, id, { text: { en: "Changed" } });
  const item = {
    cardId: id,
    scriptSnippet: "generated",
    notes: "automatic",
    status: "draft" as const,
    engineMode: "script" as const,
    unparsedClauses: [],
  };
  assert.deepEqual(
    (await importAgentBatch(pack, { batchId, items: [item] })).proposed,
    [id],
  );
  assert.equal(
    loadAuthoringStore(pack).drafts[id]?.pendingProposals?.[0]?.sourceDigest,
    initial.sourceDigest,
  );
  for (const change of [
    { dismissProposalIndex: 0 },
    { reviewNotes: "edited" },
    { lockedFields: ["scriptSnippet"] },
    { status: "draft" as const },
  ]) {
    assert.equal(
      (await upsertCardDraft(pack, id, change)).sourceDigest,
      initial.sourceDigest,
    );
    assert.equal(
      getDraftCardViews(pack).cards.find((v) => v.card.cardId === id)
        ?.staleDigest,
      true,
    );
  }
  assert.deepEqual((await importAgentBatch(pack, { batchId })).proposed, [id]);
  await upsertCardDraft(pack, id, { dismissProposalIndex: 0 });
  const current = getDraftCardViews(pack).cards.find(
    (v) => v.card.cardId === id,
  )!.currentDigest;
  await importAgentBatch(pack, { items: [{ ...item, sourceDigest: current }] });
  const accepted = await upsertCardDraft(pack, id, { acceptProposalIndex: 0 });
  assert.equal(accepted.reviewNotes, "edited");
  assert.equal(accepted.sourceDigest, current);
  assert.equal(accepted.engineMode, "script");
  assert.equal(accepted.scriptSnippet, "generated");
  assert.deepEqual(accepted.unparsedClauses, []);
  await importAgentBatch(pack, {
    items: [{ ...item, cardId: "FX-002", sourceDigest: "old" }],
  });
  const other = loadAuthoringStore(pack).drafts["FX-002"]!;
  assert.equal(other.status, "needs_review");
  assert.equal(other.sourceDigest, "old");
});

test("explicit emit and batch verification enforce review, clauses, provenance and rule presence", async (t) => {
  const { pack } = isolatedPack(t);
  const id = "FX-001",
    cardIds = [id];
  const verify = () => batchVerifyDrafts(pack, { cardIds });
  assert.equal((await verify()).revision, 0);
  await upsertCardDraft(pack, id, { declarativeSpec: {}, scriptSnippet: " " });
  assert.equal((await verify()).rejected.length, 1);
  for (const status of [
    "blocked",
    "unparsed",
    "needs_review",
    "verified",
  ] as const) {
    await upsertCardDraft(pack, id, {
      status,
      declarativeSpec: { ok: true },
      unparsedClauses: status === "verified" ? ["unknown"] : [],
    });
    await assert.rejects(
      emitPackCode(pack, { cardIds, includeDrafts: status !== "needs_review" }),
      { code: "NO_EMITTABLE_DRAFTS" },
    );
    assert.deepEqual(
      (await emitPackCode(pack, { cardIds, force: true })).emittedCardIds,
      cardIds,
    );
    if (status === "needs_review")
      assert.deepEqual(
        (await emitPackCode(pack, { cardIds, includeDrafts: true }))
          .emittedCardIds,
        cardIds,
      );
    if (status === "blocked" || status === "verified")
      assert.equal((await verify()).rejected.length, 1);
  }
  await upsertCardDraft(pack, id, { unparsedClauses: [], lockedFields: [] });
  await updatePackCard(pack, id, { text: { en: "New text" } });
  await assert.rejects(emitPackCode(pack, { cardIds }), {
    code: "NO_EMITTABLE_DRAFTS",
  });
  assert.equal((await verify()).rejected.length, 1);
  const before = loadAuthoringStore(pack).revision!;
  const result = await batchVerifyDrafts(pack, {
    cardIds: [id, "FX-002", "unknown"],
    acknowledgeSourceChange: true,
  });
  assert.deepEqual(result.verified, cardIds);
  assert.equal(result.rejected.length, 2);
  assert.equal(result.revision, before + 1);
  assert.deepEqual(
    loadAuthoringStore(pack).drafts[id]?.manualOverrides.lockedFields,
    ["status"],
  );
  assert.deepEqual((await emitPackCode(pack, {})).emittedCardIds, cardIds);
});

test("compile rolls back partial writes and serializes queued human changes", async (t) => {
  const { pack, registry, dir, file } = isolatedPack(t, true);
  const hook = path.join(dir, "compile.mjs");
  const prelude = 'import fs from "node:fs"; const p="authoring/drafts.json";';
  const run = () => compilePackCards(pack, registry, {});
  fs.mkdirSync(path.dirname(file));
  fs.writeFileSync(
    hook,
    prelude + 'fs.writeFileSync(p,"{");process.exitCode=7;',
  );
  assert.equal((await run()).exitCode, 7);
  assert.equal(fs.existsSync(file), false);
  await upsertCardDraft(pack, "FX-001", { status: "verified" });
  const original = fs.readFileSync(file);
  assert.equal((await run()).updatedCount, 0);
  assert.deepEqual(fs.readFileSync(file), original);
  fs.writeFileSync(hook, prelude + 'fs.writeFileSync(p,"{");');
  await assert.rejects(run(), { code: "INVALID_COMPILER_OUTPUT" });
  assert.deepEqual(fs.readFileSync(file), original);
  fs.writeFileSync(
    hook,
    prelude +
      'const store=JSON.parse(fs.readFileSync(p)); store.revision=999; store.drafts["FX-001"].status="draft";fs.writeFileSync(p,JSON.stringify(store));',
  );
  await Promise.all([
    run(),
    upsertCardDraft(pack, "FX-002", { reviewNotes: "queued" }),
  ]);
  const live = loadAuthoringStore(pack);
  assert.equal(live.revision, 3);
  assert.equal(live.drafts["FX-001"]?.pendingProposals?.[0]?.status, "draft");
  assert.equal(live.drafts["FX-002"]?.reviewNotes, "queued");
});

test("emitted headers escape comment terminators and line breaks", async (t) => {
  const { pack } = isolatedPack(t);
  const manifest = readPackManifest(pack);
  manifest.packVersion = "1.0*/\r\nunsafe";
  fs.writeFileSync(pack.manifestPath, JSON.stringify(manifest));
  await upsertCardDraft(pack, "FX-001", {
    status: "verified",
    scriptSnippet: "manual",
  });
  const result = await emitPackCode(pack);
  const header = fs.readFileSync(result.outputPath, "utf8").split("\n")[1];
  assert.ok(header?.includes("fixture-unit@1.0* / unsafe"));
});

test("nested source changes invalidate fresh distributions", (t) => {
  const { pack, dir } = isolatedPack(t);
  const manifest = readPackManifest(pack);
  assert.deepEqual(computeDistFreshness(pack, manifest), {
    hasDist: false,
    distFreshness: "missing",
  });
  fs.mkdirSync(path.join(dir, "dist"));
  for (const name of ["manifest.json", "rules.es5.js"])
    fs.writeFileSync(path.join(dir, "dist", name), "");
  assert.deepEqual(computeDistFreshness(pack, manifest), {
    hasDist: true,
    distFreshness: "stale",
  });
  for (const name of ["board.json", "catalog.json", "client-pack.json"])
    fs.writeFileSync(path.join(dir, "dist", name), "");
  assert.deepEqual(computeDistFreshness(pack, manifest), {
    hasDist: true,
    distFreshness: "fresh",
  });
  const nested = path.join(dir, "src", "rules", "effect.ts");
  fs.mkdirSync(path.dirname(nested));
  fs.writeFileSync(nested, "");
  const future = new Date(Date.now() + 5000);
  fs.utimesSync(nested, future, future);
  assert.deepEqual(computeDistFreshness(pack, manifest), {
    hasDist: true,
    distFreshness: "stale",
  });
});

describe("Multi-TCG Pack Studio API Integration Suite", () => {
  let tmpRoot: string;
  let platformRoot: string;
  let externalRoot: string;
  let mountedPackDir: string;
  let badCompatPackDir: string;
  let godotAssetDir: string;
  let app: StudioAppHandle;
  let baseUrl: string;

  before(async () => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "tcg-studio-test-"));
    platformRoot = path.join(tmpRoot, "platform");
    externalRoot = path.join(tmpRoot, "external-packs");
    mountedPackDir = path.join(tmpRoot, "custom-mounted-pack");
    badCompatPackDir = path.join(tmpRoot, "bad-compat-pack");
    godotAssetDir = path.join(tmpRoot, "godot-assets");

    fs.mkdirSync(path.join(platformRoot, "packs"), { recursive: true });
    fs.mkdirSync(externalRoot, { recursive: true });
    fs.mkdirSync(godotAssetDir, { recursive: true });

    // Built-in fixture pack
    createFixturePack(path.join(platformRoot, "packs", "fixture-core"), {
      packId: "fixture-core",
      withStudioConfig: true,
    });

    // External auto-discovered fixture pack
    createFixturePack(path.join(externalRoot, "fixture-ext"), {
      packId: "fixture-ext",
    });

    // Manually mounted fixture pack (mounted during tests)
    createFixturePack(mountedPackDir, {
      packId: "fixture-mounted",
    });

    // Incompatible engineCompat pack (mounted during doctor test)
    createFixturePack(badCompatPackDir, {
      packId: "fixture-incompatible",
      protocolVersion: "tcg-platform-v99",
      minSdkVersion: "9.0.0",
    });

    // Seed one local PNG card art file for FX-001 inside godotAssetDir
    const artDir = path.join(godotAssetDir, "fixture-core", "SET01");
    fs.mkdirSync(artDir, { recursive: true });
    fs.writeFileSync(
      path.join(artDir, "FX-001.png"),
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    );

    app = createStudioApp({
      platformRoot,
      externalPacksRoot: externalRoot,
      settingsFile: path.join(tmpRoot, ".studio.local.json"),
    });
    const started = await app.start(0, "127.0.0.1");
    baseUrl = started.url;

    await fetchJson(baseUrl, "/api/settings", {
      method: "PUT",
      body: JSON.stringify({ godotAssetDir }),
    });
  });

  test("rejects foreign hosts and incorrect ports before routing", async () => {
    for (const route of ["/", "/api/settings", "/api/jobs/x/stream"]) {
      for (const host of [
        "foreign.invalid:" + new URL(baseUrl).port,
        "localhost:1",
      ]) {
        const status = await new Promise<number | undefined>(
          (resolve, reject) => {
            http
              .get(baseUrl + route, { headers: { Host: host } }, (res) => {
                res.resume();
                resolve(res.statusCode);
              })
              .on("error", reject);
          },
        );
        assert.equal(status, 403);
      }
    }
  });
  test("keeps the Nakama key write-only and validates outbound settings", async () => {
    for (const serverKey of ["private-test-value", ""]) {
      const result = await fetchJson<PublicStudioSettings>(
        baseUrl,
        "/api/settings",
        { method: "PUT", body: JSON.stringify({ nakama: { serverKey } }) },
      );
      assert.equal(result.data.nakama.hasServerKey, true);
      assert.equal("serverKey" in result.data.nakama, false);
      assert.equal(
        app.registry.getSettings().nakama.serverKey,
        "private-test-value",
      );
    }
    assert.equal(fs.statSync(app.registry.settingsFile).mode & 0o777, 0o600);
    const settings = await fetchJson<PublicStudioSettings>(
      baseUrl,
      "/api/settings",
    );
    assert.equal("serverKey" in settings.data.nakama, false);
    for (const patch of [
      { llm: { apiKeyEnv: "PATH" } },
      { nakama: { httpUrl: "file:///tmp" } },
    ]) {
      assert.equal(
        (
          await fetchJson(baseUrl, "/api/settings", {
            method: "PUT",
            body: JSON.stringify(patch),
          })
        ).status,
        422,
      );
    }
  });
  after(async () => {
    await app.close();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  test("discovers built-in & external packs and mounts/unmounts custom external pack path", async () => {
    const initial = await fetchJson<{ packs: PackSummary[] }>(
      baseUrl,
      "/api/packs",
    );
    assert.equal(initial.status, 200);
    const ids = initial.data.packs.map((p) => p.packId).sort();
    assert.deepEqual(ids, ["fixture-core", "fixture-ext"]);

    const mounted = await fetchJson<PackDetail>(baseUrl, "/api/packs/mount", {
      method: "POST",
      body: JSON.stringify({ path: mountedPackDir }),
    });
    assert.equal(mounted.status, 201);
    assert.equal(mounted.data.summary.packId, "fixture-mounted");
    assert.equal(mounted.data.summary.source, "mounted");

    const afterMount = await fetchJson<{ packs: PackSummary[] }>(
      baseUrl,
      "/api/packs",
    );
    assert.ok(
      afterMount.data.packs.some((p) => p.packId === "fixture-mounted"),
    );

    const unmounted = await fetchJson<{
      removed: boolean;
      packs: PackSummary[];
    }>(baseUrl, "/api/packs/unmount", {
      method: "POST",
      body: JSON.stringify({ path: mountedPackDir }),
    });
    assert.equal(unmounted.status, 200);
    assert.equal(unmounted.data.removed, true);
    assert.ok(
      !unmounted.data.packs.some((p) => p.packId === "fixture-mounted"),
    );
  });

  test("edits manifest banlist/overrides, validates legal vs illegal presets, serves art with 404 fallback", async () => {
    const detailRes = await fetchJson<PackDetail>(
      baseUrl,
      "/api/packs/fixture-core",
    );
    assert.equal(detailRes.status, 200);
    assert.equal(detailRes.data.presetValidations.length, 1);
    assert.equal(detailRes.data.presetValidations[0]?.legal, true);

    // Custom illegal deck validation (too few cards)
    const illegalCheck = await fetchJson<{
      legal: boolean;
      errors: Array<{ code: string }>;
    }>(baseUrl, "/api/packs/fixture-core/validate-deck", {
      method: "POST",
      body: JSON.stringify({
        formatId: "std-1v1",
        deck: { sections: { main: ["FX-001"] } },
      }),
    });
    assert.equal(illegalCheck.status, 200);
    assert.equal(illegalCheck.data.legal, false);
    assert.equal(illegalCheck.data.errors[0]?.code, "SECTION_SIZE_INVALID");

    // Ban FX-002 in manifest -> starter-alpha preset becomes illegal!
    const formats = structuredClone(detailRes.data.manifest.formats);
    formats[0]!.banlist = { "FX-002": 0 };
    formats[0]!.overrides = { "FX-001": { cost: 3 } };

    const updated = await fetchJson<PackDetail>(
      baseUrl,
      "/api/packs/fixture-core/manifest",
      {
        method: "PUT",
        body: JSON.stringify({ formats }),
      },
    );
    assert.equal(updated.status, 200);
    assert.equal(updated.data.presetValidations[0]?.legal, false);
    assert.equal(
      updated.data.presetValidations[0]?.errors[0]?.code,
      "BANNED_CARD",
    );

    // Restore empty banlist so preset returns to legal
    formats[0]!.banlist = {};
    const restored = await fetchJson<PackDetail>(
      baseUrl,
      "/api/packs/fixture-core/manifest",
      {
        method: "PUT",
        body: JSON.stringify({ formats }),
      },
    );
    assert.equal(restored.data.presetValidations[0]?.legal, true);

    // Local art serving: FX-001 exists (200 image/png), FX-002 absent (404), traversal blocked (400)
    const artOk = await fetch(`${baseUrl}/api/packs/fixture-core/art/FX-001`);
    assert.equal(artOk.status, 200);
    assert.equal(artOk.headers.get("content-type"), "image/png");

    fs.symlinkSync(
      app.registry.settingsFile,
      path.join(godotAssetDir, "fixture-core", "FX-002.png"),
    );
    const artMissing = await fetch(
      `${baseUrl}/api/packs/fixture-core/art/FX-002`,
    );
    assert.equal(artMissing.status, 404);

    const artTraversal = await fetch(
      `${baseUrl}/api/packs/fixture-core/art/..%2F..%2Fmanifest.json`,
    );
    assert.equal(artTraversal.status, 400);
  });

  test("uploads and scans inbox files while rejecting traversal filenames", async () => {
    const sampleCards = JSON.stringify([
      { cardId: "FX-009", setId: "SET02", name: { en: "Pulse Drone" } },
      { cardId: "FX-010", setId: "SET02", name: { en: "Prism Wall" } },
    ]);

    const uploadRes = await fetchJson<{ scan: InboxScanResult }>(
      baseUrl,
      "/api/packs/fixture-core/inbox/upload",
      {
        method: "POST",
        body: JSON.stringify({
          filename: "set02-drop.json",
          contentText: sampleCards,
        }),
      },
    );
    assert.equal(uploadRes.status, 201);
    assert.equal(uploadRes.data.scan.files.length, 1);
    assert.equal(uploadRes.data.scan.files[0]?.detectedCardCount, 2);
    assert.deepEqual(uploadRes.data.scan.files[0]?.detectedSets, ["SET02"]);

    const scanRes = await fetchJson<InboxScanResult>(
      baseUrl,
      "/api/packs/fixture-core/inbox",
    );
    assert.equal(scanRes.status, 200);
    assert.equal(scanRes.data.files[0]?.name, "set02-drop.json");

    const badUpload = await fetchJson(
      baseUrl,
      "/api/packs/fixture-core/inbox/upload",
      {
        method: "POST",
        body: JSON.stringify({
          filename: "../escape.json",
          contentText: "{}",
        }),
      },
    );
    assert.equal(badUpload.status, 400);
  });

  test("enforces manualOverrides lock protection on re-compile, agent batch export/import, and stale digest detection", async () => {
    // 1. Initial deterministic compile populates both drafts
    const firstCompile = await fetchJson<CompileResult>(
      baseUrl,
      "/api/packs/fixture-core/authoring/compile",
      {
        method: "POST",
        body: JSON.stringify({}),
      },
    );
    assert.equal(firstCompile.status, 200);
    assert.equal(firstCompile.data.mode, "fallback");
    assert.equal(firstCompile.data.updatedCount, 2);
    assert.equal(firstCompile.data.proposedCount, 0);

    // 2. Human edits FX-001 -> auto-locks declarativeSpec & status
    const manualSpec = {
      customHandAuthored: true,
      timing: "Deploy",
      charge: 1,
    };
    const saved = await fetchJson<AuthoringCardDraft>(
      baseUrl,
      "/api/packs/fixture-core/drafts/FX-001",
      {
        method: "PUT",
        body: JSON.stringify({
          status: "verified",
          declarativeSpec: manualSpec,
          unparsedClauses: [],
          reviewNotes: "Human verified hand-authored spec",
        }),
      },
    );
    assert.equal(saved.status, 200);
    assert.ok(
      saved.data.manualOverrides.lockedFields.includes("declarativeSpec"),
    );
    assert.ok(saved.data.manualOverrides.lockedFields.includes("status"));

    // 3. Re-compile MUST NOT clobber locked FX-001; it queues a pendingProposal instead!
    const secondCompile = await fetchJson<CompileResult>(
      baseUrl,
      "/api/packs/fixture-core/authoring/compile",
      {
        method: "POST",
        body: JSON.stringify({ cardIds: ["FX-001", "FX-002"] }),
      },
    );
    assert.equal(secondCompile.status, 200);
    assert.equal(secondCompile.data.proposedCount, 1);
    assert.equal(secondCompile.data.updatedCount, 1);

    const draftsAfterCompile = await fetchJson<{ cards: DraftCardView[] }>(
      baseUrl,
      "/api/packs/fixture-core/drafts",
    );
    const fx001 = draftsAfterCompile.data.cards.find(
      (c) => c.card.cardId === "FX-001",
    );
    assert.deepEqual(fx001?.draft?.declarativeSpec, manualSpec);
    assert.equal(fx001?.draft?.status, "verified");
    assert.equal(fx001?.draft?.pendingProposals?.length, 1);
    assert.equal(fx001?.draft?.pendingProposals?.[0]?.source, "compiler");

    // 4. Agent Collaboration Batch Export -> verify both JSON and Markdown artifacts created
    const exported = await fetchJson<AgentBatchExportResult>(
      baseUrl,
      "/api/packs/fixture-core/authoring/agent-batch/export",
      {
        method: "POST",
        body: JSON.stringify({ cardIds: ["FX-001", "FX-002"] }),
      },
    );
    assert.equal(exported.status, 201);
    assert.equal(exported.data.cardCount, 2);
    assert.ok(fs.existsSync(exported.data.jsonPath));
    assert.ok(fs.existsSync(exported.data.markdownPath));

    // 5. Agent Batch Import -> unlocked FX-002 updates directly, locked FX-001 queues another pendingProposal!
    const imported = await fetchJson<AgentBatchImportResult>(
      baseUrl,
      "/api/packs/fixture-core/authoring/agent-batch/import",
      {
        method: "POST",
        body: JSON.stringify({
          items: [
            {
              cardId: "FX-001",
              declarativeSpec: { agentSuggested: true },
              notes: "Agent proposal for locked card",
            },
            {
              cardId: "FX-002",
              engineMode: "hybrid",
              declarativeSpec: { main: "damage:2", burst: "draw:1" },
              scriptSnippet: "// hybrid escape hatch",
              notes: "Agent authored hybrid spell",
            },
          ],
        }),
      },
    );
    assert.equal(imported.status, 200);
    assert.deepEqual(imported.data.applied, ["FX-002"]);
    assert.deepEqual(imported.data.proposed, ["FX-001"]);

    const afterImport = await fetchJson<{ cards: DraftCardView[] }>(
      baseUrl,
      "/api/packs/fixture-core/drafts",
    );
    const fx001After = afterImport.data.cards.find(
      (c) => c.card.cardId === "FX-001",
    );
    const fx002After = afterImport.data.cards.find(
      (c) => c.card.cardId === "FX-002",
    );
    assert.deepEqual(fx001After?.draft?.declarativeSpec, manualSpec);
    assert.equal(fx001After?.draft?.pendingProposals?.length, 2);
    assert.equal(fx002After?.draft?.engineMode, "hybrid");
    assert.equal(fx002After?.draft?.lastGeneratedBy, "agent");

    // 6. Editing card's printed text marks its draft as staleDigest until refreshed
    const cardEdit = await fetchJson(
      baseUrl,
      "/api/packs/fixture-core/cards/FX-002",
      {
        method: "PUT",
        body: JSON.stringify({
          text: {
            en: "[Main] Deal 3 damage to an enemy unit. [Burst] Draw 1 card.",
            ja: "【メイン】敵ユニット1体に3ダメージ。",
            zh: "【主阶段】对1个敌方单位造成3点伤害。",
          },
        }),
      },
    );
    assert.equal(cardEdit.status, 200);

    const auditRes = await fetchJson<PackAuditReport>(
      baseUrl,
      "/api/packs/fixture-core/audit",
    );
    assert.equal(auditRes.status, 200);
    assert.ok(auditRes.data.staleDigestCards.includes("FX-002"));
    assert.ok(auditRes.data.pendingProposalCards.includes("FX-001"));
  });

  test("handles LLM config error gracefully and parses OpenAI-compatible mock responses with lock protection", async () => {
    // 1. Point to an unset env var with no local key -> graceful 400 LLM_NOT_CONFIGURED
    await fetchJson(baseUrl, "/api/settings", {
      method: "PUT",
      body: JSON.stringify({
        llm: {
          provider: "openai-compatible",
          baseUrl: "http://127.0.0.1:1/v1",
          model: "mock-model",
          apiKeyEnv: "TCG_LLM_UNSET_TEST_KEY_999",
          clearLocalApiKey: true,
        },
      }),
    });

    const missingKey = await fetchJson<{ error: { code: string } }>(
      baseUrl,
      "/api/packs/fixture-core/authoring/llm-generate",
      {
        method: "POST",
        body: JSON.stringify({ cardIds: ["FX-002"] }),
      },
    );
    assert.equal(missingKey.status, 400);
    assert.equal(missingKey.data.error.code, "LLM_NOT_CONFIGURED");

    // 2. Spin up local mock OpenAI-compatible HTTP server
    let capturedAuth = "";
    let capturedBody: Record<string, unknown> = {};
    const mockLlm = http.createServer((req, res) => {
      capturedAuth = req.headers.authorization ?? "";
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        capturedBody = JSON.parse(
          Buffer.concat(chunks).toString("utf8"),
        ) as Record<string, unknown>;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    engineMode: "declarative",
                    declarativeSpec: {
                      effect: "deal_damage",
                      amount: 3,
                      burst: "draw_1",
                    },
                    unparsedClauses: [],
                    notes: "Mock LLM parsed successfully",
                  }),
                },
              },
            ],
          }),
        );
      });
    });

    await new Promise<void>((resolve) =>
      mockLlm.listen(0, "127.0.0.1", () => resolve()),
    );
    const llmAddr = mockLlm.address() as AddressInfo;

    try {
      await fetchJson(baseUrl, "/api/settings", {
        method: "PUT",
        body: JSON.stringify({
          llm: {
            provider: "openai-compatible",
            baseUrl: `http://127.0.0.1:${llmAddr.port}/v1`,
            model: "test-rules-model",
            apiKey: "sk-local-test-secret",
          },
        }),
      });

      const genRes = await fetchJson<LlmGenerateResult>(
        baseUrl,
        "/api/packs/fixture-core/authoring/llm-generate",
        {
          method: "POST",
          body: JSON.stringify({
            cardIds: ["FX-001", "FX-002"],
            dryRun: false,
          }),
        },
      );
      assert.equal(genRes.status, 200);
      assert.equal(capturedAuth, "Bearer sk-local-test-secret");
      assert.equal(capturedBody.model, "test-rules-model");
      assert.equal(genRes.data.outcomes.length, 2);
      // FX-001 is locked -> proposed; FX-002 is unlocked -> updated
      assert.equal(genRes.data.outcomes[0]?.action, "proposed");
      assert.equal(genRes.data.outcomes[1]?.action, "updated");
    } finally {
      await new Promise<void>((resolve) => mockLlm.close(() => resolve()));
    }
  });

  test("Upgrade Doctor reports environment checks and flags mismatched engineCompat pack", async () => {
    await fetchJson(baseUrl, "/api/packs/mount", {
      method: "POST",
      body: JSON.stringify({ path: badCompatPackDir }),
    });

    const docRes = await fetchJson<DoctorReport>(baseUrl, "/api/doctor");
    assert.equal(docRes.status, 200);
    assert.equal(docRes.data.protocolVersion, "tcg-platform-v1");
    assert.ok(docRes.data.checks.some((c) => c.id === "node"));
    assert.ok(docRes.data.checks.some((c) => c.id === "protocol"));
    assert.ok(docRes.data.checks.some((c) => c.id === "sdk"));

    const okPack = docRes.data.packs.find((p) => p.packId === "fixture-core");
    const badPack = docRes.data.packs.find(
      (p) => p.packId === "fixture-incompatible",
    );
    assert.equal(okPack?.compat.ok, true);
    assert.equal(badPack?.compat.ok, false);
    assert.equal(badPack?.compat.errors.length, 2);

    // Reject unknown runner tasks cleanly
    const badTask = await fetchJson<{ error: { code: string } }>(
      baseUrl,
      "/api/doctor/run",
      {
        method: "POST",
        body: JSON.stringify({ task: "rm -rf /" }),
      },
    );
    assert.equal(badTask.status, 400);
    assert.equal(badTask.data.error.code, "UNKNOWN_TASK");
  });

  test("Nakama Ops proxy enforces double-JSON RPC encoding against mock Nakama HTTP server", async () => {
    const receivedRpcBodies: Array<{ rpcId: string; rawBody: string }> = [];

    const mockNakama = http.createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        const rawBody = Buffer.concat(chunks).toString("utf8");

        if (url.pathname === "/v2/account/authenticate/device") {
          assert.equal(
            req.headers.authorization,
            "Basic " + Buffer.from("testkey:").toString("base64"),
          );
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ token: "mock-jwt-token" }));
          return;
        }

        if (url.pathname.startsWith("/v2/rpc/")) {
          assert.equal(req.headers.authorization, "Bearer mock-jwt-token");
          const rpcId = url.pathname.slice("/v2/rpc/".length);
          receivedRpcBodies.push({ rpcId, rawBody });

          // Strictly verify Nakama double-JSON encoding: JSON.parse(rawBody) MUST yield a JSON string!
          const firstParse = JSON.parse(rawBody) as unknown;
          assert.equal(
            typeof firstParse,
            "string",
            `RPC ${rpcId} body must be double-JSON encoded`,
          );
          const innerArgs = JSON.parse(firstParse as string) as Record<
            string,
            unknown
          >;

          let payloadValue: unknown = {};
          if (rpcId === "tcg_health") {
            payloadValue = {
              service: "multi-tcg-platform",
              protocolVersion: "tcg-platform-v1",
              packCount: 1,
              packs: ["fixture-core@0.1.0"],
            };
          } else if (rpcId === "tcg_list_packs") {
            payloadValue = {
              packs: [
                {
                  packId: "fixture-core",
                  packVersion: "0.1.0",
                  formats: [{ formatId: "std-1v1", seatCount: 2 }],
                },
              ],
            };
          } else if (rpcId === "tcg_get_pack") {
            payloadValue = {
              schema: "tcg-client-pack-1",
              manifest: { packId: innerArgs.packId, packVersion: "0.1.0" },
              catalog: { cards: { "FX-001": { cardId: "FX-001" } } },
            };
          } else if (rpcId === "tcg_room_create") {
            payloadValue = {
              roomCode: "ZX91QP",
              matchId: "match-123",
              packId: innerArgs.packId,
              formatId: innerArgs.formatId,
              roomMode: innerArgs.roomMode,
            };
          } else if (rpcId === "tcg_room_status") {
            payloadValue = {
              roomCode: innerArgs.roomCode,
              matchId: "match-123",
            };
          } else if (rpcId === "tcg_series_status") {
            payloadValue = {
              seriesCode: innerArgs.seriesCode,
              status: "running",
              scoreA: 1,
              scoreB: 0,
            };
          } else if (rpcId === "tcg_replay_list") {
            payloadValue = {
              replays: [{ replayId: "rep-001", packId: "fixture-core" }],
            };
          } else if (rpcId === "tcg_replay_get") {
            payloadValue = {
              replayId: innerArgs.replayId,
              actions: [{ seq: 1, kind: "end_turn" }],
            };
          }

          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              payload: JSON.stringify({ ok: true, value: payloadValue }),
            }),
          );
          return;
        }

        res.writeHead(404);
        res.end();
      });
    });

    await new Promise<void>((resolve) =>
      mockNakama.listen(0, "127.0.0.1", () => resolve()),
    );
    const nkAddr = mockNakama.address() as AddressInfo;

    try {
      await fetchJson(baseUrl, "/api/settings", {
        method: "PUT",
        body: JSON.stringify({
          nakama: {
            httpUrl: `http://127.0.0.1:${nkAddr.port}`,
            consoleUrl: "http://127.0.0.1:7351",
            serverKey: "testkey",
          },
        }),
      });

      const statusRes = await fetchJson<NakamaStatusReport>(
        baseUrl,
        "/api/nakama/status",
      );
      assert.equal(statusRes.status, 200);
      assert.equal(statusRes.data.online, true);
      assert.equal(statusRes.data.packCount, 1);

      const roomRes = await fetchJson<Record<string, unknown>>(
        baseUrl,
        "/api/nakama/rooms/create",
        {
          method: "POST",
          body: JSON.stringify({
            packId: "fixture-core",
            formatId: "std-1v1",
            roomMode: "bot",
          }),
        },
      );
      assert.equal(roomRes.status, 201);
      assert.equal(roomRes.data.roomCode, "ZX91QP");
      assert.equal(roomRes.data.roomMode, "bot");

      const lookupRoom = await fetchJson<Record<string, unknown>>(
        baseUrl,
        "/api/nakama/rooms/zx91qp",
      );
      assert.equal(lookupRoom.status, 200);
      assert.equal(lookupRoom.data.roomCode, "ZX91QP");

      const lookupSeries = await fetchJson<Record<string, unknown>>(
        baseUrl,
        "/api/nakama/series/SER777",
      );
      assert.equal(lookupSeries.status, 200);
      assert.equal(lookupSeries.data.seriesCode, "SER777");

      const replays = await fetchJson<{ replays: Array<{ replayId: string }> }>(
        baseUrl,
        "/api/nakama/replays",
      );
      assert.equal(replays.status, 200);
      assert.equal(replays.data.replays[0]?.replayId, "rep-001");

      const replayDetail = await fetchJson<{ replayId: string }>(
        baseUrl,
        "/api/nakama/replays/rep-001",
      );
      assert.equal(replayDetail.status, 200);
      assert.equal(replayDetail.data.replayId, "rep-001");

      const mountedPack = await fetchJson<{
        schema: string;
        manifest: { packId: string };
      }>(baseUrl, "/api/nakama/packs/fixture-core");
      assert.equal(mountedPack.status, 200);
      assert.equal(mountedPack.data.schema, "tcg-client-pack-1");
      assert.equal(mountedPack.data.manifest.packId, "fixture-core");

      assert.ok(receivedRpcBodies.length >= 8);
    } finally {
      await new Promise<void>((resolve) => mockNakama.close(() => resolve()));
    }

    // Verify graceful offline status once Nakama server is closed
    const offlineStatus = await fetchJson<NakamaStatusReport>(
      baseUrl,
      "/api/nakama/status",
    );
    assert.equal(offlineStatus.status, 200);
    assert.equal(offlineStatus.data.online, false);
  });

  test("Nakama auth token cache honors JWT exp with 15s skew and 45s fallback for opaque tokens", async () => {
    let authCalls = 0;
    const makeJwt = (expSec: number) => {
      const hdr = Buffer.from(JSON.stringify({ alg: "HS256" })).toString(
        "base64url",
      );
      const pay = Buffer.from(JSON.stringify({ exp: expSec })).toString(
        "base64url",
      );
      return `${hdr}.${pay}.sig`;
    };
    const tokens: string[] = [
      // 1. Long-lived JWT -> cached across two calls
      makeJwt(Math.floor(Date.now() / 1000) + 3600),
      // 2. Near-expiry JWT within 15s skew -> refreshes on next call
      makeJwt(Math.floor(Date.now() / 1000) + 5),
      // 3. Opaque non-JWT -> falls back to 45s TTL and caches across immediate calls
      "opaque-fallback-token",
    ];
    let activeToken = tokens[0]!;
    const mockNk = http.createServer((req, res) => {
      req.resume();
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (url.pathname === "/v2/account/authenticate/device") {
        authCalls++;
        activeToken = tokens.shift() ?? "opaque-fallback-token";
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ token: activeToken }));
        return;
      }
      if (url.pathname.startsWith("/v2/rpc/")) {
        assert.equal(req.headers.authorization, `Bearer ${activeToken}`);
        const rpcId = url.pathname.slice("/v2/rpc/".length);
        const value =
          rpcId === "tcg_health"
            ? {
                service: "multi-tcg-platform",
                protocolVersion: "tcg-platform-v1",
                packCount: 0,
                packs: [],
              }
            : { packs: [] };
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({ payload: JSON.stringify({ ok: true, value }) }),
        );
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) =>
      mockNk.listen(0, "127.0.0.1", resolve),
    );
    const port = (mockNk.address() as AddressInfo).port;
    try {
      await fetchJson(baseUrl, "/api/settings", {
        method: "PUT",
        body: JSON.stringify({
          nakama: {
            httpUrl: `http://127.0.0.1:${port}`,
            consoleUrl: "http://127.0.0.1:7351",
            serverKey: "jwt-test-key",
          },
        }),
      });

      // Call 1 & 2: long-lived JWT -> 1 auth call
      assert.equal(
        (await fetchJson<NakamaStatusReport>(baseUrl, "/api/nakama/status"))
          .data.online,
        true,
      );
      assert.equal(
        (await fetchJson<NakamaStatusReport>(baseUrl, "/api/nakama/status"))
          .data.online,
        true,
      );
      assert.equal(authCalls, 1);

      // Switch endpoint key to force second token (exp within 15s skew):
      // getNakamaStatus runs 2 RPCs (tcg_health + tcg_list_packs); tcg_health
      // gets token #2 (auth #2) and tcg_list_packs immediately refreshes to
      // opaque token #3 (auth #3) because token #2 is inside the 15s skew.
      await fetchJson(baseUrl, "/api/settings", {
        method: "PUT",
        body: JSON.stringify({
          nakama: { serverKey: "jwt-test-key-2" },
        }),
      });
      assert.equal(
        (await fetchJson<NakamaStatusReport>(baseUrl, "/api/nakama/status"))
          .data.online,
        true,
      );
      assert.equal(authCalls, 3);
      // Token #3 is opaque -> 45s fallback caches it on immediate next call
      assert.equal(
        (await fetchJson<NakamaStatusReport>(baseUrl, "/api/nakama/status"))
          .data.online,
        true,
      );
      assert.equal(authCalls, 3);
    } finally {
      await new Promise<void>((resolve) => mockNk.close(() => resolve()));
    }
  });

  test("protects locked non-verified status & engineMode and reconciles destructive compile hooks", async () => {
    // 1. Lock FX-002 with non-verified status 'blocked' and engineMode 'script' (declarativeSpec unlocked)
    const lockRes = await fetchJson<AuthoringCardDraft>(
      baseUrl,
      "/api/packs/fixture-core/drafts/FX-002",
      {
        method: "PUT",
        body: JSON.stringify({
          status: "blocked",
          engineMode: "script",
          scriptSnippet: "// hand-written script",
          lockedFields: ["status", "engineMode"],
        }),
      },
    );
    assert.equal(lockRes.status, 200);
    assert.equal(lockRes.data.status, "blocked");
    assert.equal(lockRes.data.engineMode, "script");

    // 2. Fallback compile attempts engineMode="declarative" -> must queue proposal & preserve status="blocked" & engineMode="script"
    const compileRes = await fetchJson<CompileResult>(
      baseUrl,
      "/api/packs/fixture-core/authoring/compile",
      {
        method: "POST",
        body: JSON.stringify({ cardIds: ["FX-002"] }),
      },
    );
    assert.equal(compileRes.status, 200);
    assert.equal(compileRes.data.proposedCount, 1);

    // 3. Agent import with unlocked declarativeSpec & matching engineMode="script" & omitted status MUST preserve status="blocked"
    const agentImport = await fetchJson<AgentBatchImportResult>(
      baseUrl,
      "/api/packs/fixture-core/authoring/agent-batch/import",
      {
        method: "POST",
        body: JSON.stringify({
          items: [
            {
              cardId: "FX-002",
              declarativeSpec: { updatedUnlockedSpec: true },
            },
          ],
        }),
      },
    );
    assert.equal(agentImport.status, 200);
    assert.deepEqual(agentImport.data.applied, ["FX-002"]);

    const draftsRes = await fetchJson<{ cards: DraftCardView[] }>(
      baseUrl,
      "/api/packs/fixture-core/drafts",
    );
    const fx002 = draftsRes.data.cards.find((c) => c.card.cardId === "FX-002");
    assert.equal(fx002?.draft?.status, "blocked");
    assert.equal(fx002?.draft?.engineMode, "script");
    assert.deepEqual(fx002?.draft?.declarativeSpec, {
      updatedUnlockedSpec: true,
    });

    // 4. Verify delegate digest matches @tcg/platform-kernel (idempotent with extra.sourceDigest)
    const digestFromKernel = computeCardSourceDigest({
      ...fx002!.card,
      extra: { ...(fx002!.card.extra ?? {}), sourceDigest: "ignored-digest" },
    });
    assert.equal(fx002?.currentDigest, digestFromKernel);

    // 5. Destructive compile hook that deletes locked drafts or strips lockedFields must be reconciled
    const hookPackDir = path.join(tmpRoot, "hook-reconcile-pack");
    createFixturePack(hookPackDir, { packId: "fixture-hook" });
    fs.writeFileSync(
      path.join(hookPackDir, "bad-compile.mjs"),
      [
        'import fs from "node:fs";',
        'const p = "authoring/drafts.json";',
        'const store = JSON.parse(fs.readFileSync(p, "utf8"));',
        'delete store.drafts["FX-001"];',
        'if (store.drafts["FX-002"]) {',
        '  store.drafts["FX-002"].manualOverrides = { lockedFields: [] };',
        '  store.drafts["FX-002"].engineMode = "declarative";',
        "}",
        "fs.writeFileSync(p, JSON.stringify(store, null, 2));",
      ].join("\n") + "\n",
    );
    fs.writeFileSync(
      path.join(hookPackDir, "studio.config.json"),
      JSON.stringify(
        {
          schema: "tcg-pack-studio-1",
          packId: "fixture-hook",
          commands: { audit: "node audit.mjs" },
          hooks: { compile: { command: "node bad-compile.mjs" } },
        },
        null,
        2,
      ) + "\n",
    );

    await fetchJson(baseUrl, "/api/packs/mount", {
      method: "POST",
      body: JSON.stringify({ path: hookPackDir }),
    });
    await fetchJson(baseUrl, "/api/packs/fixture-hook/drafts/FX-001", {
      method: "PUT",
      body: JSON.stringify({
        status: "needs_review",
        declarativeSpec: { keepMe: true },
        lockedFields: ["declarativeSpec", "status"],
      }),
    });
    await fetchJson(baseUrl, "/api/packs/fixture-hook/drafts/FX-002", {
      method: "PUT",
      body: JSON.stringify({
        status: "draft",
        engineMode: "script",
        lockedFields: ["engineMode"],
      }),
    });

    const root = "/api/packs/fixture-hook";
    const post = { method: "POST", body: "{}" };
    assert.equal(
      (await fetchJson(baseUrl, root + "/authoring/compile", post)).status,
      403,
    );
    assert.equal((await fetchJson(baseUrl, root + "/audit", post)).status, 403);
    assert.equal((await fetchJson(baseUrl, root + "/trust", post)).status, 200);
    fs.writeFileSync(
      path.join(hookPackDir, "audit.mjs"),
      "import fs from 'node:fs';fs.writeFileSync('ran','1');console.log('{}')",
    );
    const preview = await fetchJson<PackAuditReport>(baseUrl, root + "/audit");
    assert.equal(preview.data.hasCustomAuditCommand, true);
    assert.equal(fs.existsSync(path.join(hookPackDir, "ran")), false);
    const audit = await fetchJson<PackAuditReport>(
      baseUrl,
      root + "/audit",
      post,
    );
    assert.equal(audit.data.customAudit?.ok, true);
    fs.writeFileSync(
      path.join(hookPackDir, "audit.mjs"),
      "console.log(JSON.stringify({ok:true}));process.exitCode=8;",
    );
    const failed = await fetchJson<PackAuditReport>(
      baseUrl,
      root + "/audit",
      post,
    );
    assert.equal(failed.data.customAudit?.ok, false);
    assert.equal(failed.data.customAudit?.exitCode, 8);
    assert.deepEqual(failed.data.customAudit?.parsed, { ok: true });
    assert.ok(fs.existsSync(path.join(hookPackDir, "ran")));
    fs.appendFileSync(path.join(hookPackDir, "studio.config.json"), " ");
    assert.equal((await fetchJson(baseUrl, root + "/audit", post)).status, 403);
    assert.equal((await fetchJson(baseUrl, root + "/trust", post)).status, 200);
    // Compile ONLY FX-002 while bad hook deletes FX-001 and mutates FX-002
    const hookCompile = await fetchJson<CompileResult>(
      baseUrl,
      "/api/packs/fixture-hook/authoring/compile",
      {
        method: "POST",
        body: JSON.stringify({ cardIds: ["FX-002"] }),
      },
    );
    assert.equal(hookCompile.status, 200);
    assert.equal(hookCompile.data.mode, "hook");
    assert.equal(hookCompile.data.proposedCount, 1);

    const hookDrafts = await fetchJson<{ cards: DraftCardView[] }>(
      baseUrl,
      "/api/packs/fixture-hook/drafts",
    );
    const hookFx001 = hookDrafts.data.cards.find(
      (c) => c.card.cardId === "FX-001",
    );
    const hookFx002 = hookDrafts.data.cards.find(
      (c) => c.card.cardId === "FX-002",
    );
    assert.deepEqual(hookFx001?.draft?.declarativeSpec, { keepMe: true });
    assert.equal(hookFx002?.draft?.engineMode, "script");
    assert.ok(
      hookFx002?.draft?.manualOverrides.lockedFields.includes("engineMode"),
    );
    assert.equal(hookFx002?.draft?.pendingProposals?.length, 1);
    const draftsFile = path.join(hookPackDir, "authoring", "drafts.json");
    const original = fs.readFileSync(draftsFile);
    for (const exitCode of [9, 0]) {
      fs.writeFileSync(
        path.join(hookPackDir, "bad-compile.mjs"),
        `import fs from "node:fs";fs.writeFileSync("authoring/drafts.json","{");process.exitCode=${exitCode};`,
      );
      const response = await fetchJson<
        CompileResult & { error: { code: string } }
      >(baseUrl, root + "/authoring/compile", post);
      assert.equal(response.status, exitCode ? 200 : 502);
      if (exitCode) assert.equal(response.data.exitCode, exitCode);
      else assert.equal(response.data.error.code, "INVALID_COMPILER_OUTPUT");
      assert.deepEqual(fs.readFileSync(draftsFile), original);
    }
  });

  test("enforces localhost CSRF Origin and Content-Type checks while allowing '..' in query strings", async () => {
    // 1. Cross-origin POST rejected with 403
    const evilOrigin = await fetch(`${baseUrl}/api/settings`, {
      method: "PUT",
      headers: {
        Origin: "https://evil.example",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ godotAssetDir }),
    });
    assert.equal(evilOrigin.status, 403);
    const evilBody = (await evilOrigin.json()) as { error: { code: string } };
    assert.equal(evilBody.error.code, "CSRF_ORIGIN_REJECTED");

    // 2. Non-JSON Content-Type rejected with 415
    const wrongContentType = await fetch(`${baseUrl}/api/settings`, {
      method: "PUT",
      headers: {
        Origin: "http://127.0.0.1:5173",
        "Content-Type": "text/plain",
      },
      body: "{}",
    });
    assert.equal(wrongContentType.status, 415);
    const ctBody = (await wrongContentType.json()) as {
      error: { code: string };
    };
    assert.equal(ctBody.error.code, "UNSUPPORTED_MEDIA_TYPE");

    // 3. Loopback Origin + application/json succeeds
    const goodLoopback = await fetch(`${baseUrl}/api/settings`, {
      method: "PUT",
      headers: {
        Origin: "http://localhost:5173",
        "Content-Type": "application/json; charset=utf-8",
      },
      body: JSON.stringify({ godotAssetDir }),
    });
    assert.equal(goodLoopback.status, 200);

    // 4. '..' inside query parameter is NOT falsely rejected as path traversal
    const queryDots = await fetchJson<{ total: number }>(
      baseUrl,
      "/api/packs/fixture-core/cards?q=foo..bar",
    );
    assert.equal(queryDots.status, 200);
    assert.equal(queryDots.data.total, 0);
  });

  test("resolves STUDIO_LLM_* environment variables and sends Gemini key via header (not query string)", async () => {
    let seenUrl = "";
    let seenGoogKey = "";
    const mockGemini = http.createServer((req, res) => {
      seenUrl = req.url ?? "";
      seenGoogKey = String(req.headers["x-goog-api-key"] ?? "");
      req.resume();
      req.on("end", () => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        engineMode: "declarative",
                        declarativeSpec: { fromGemini: true },
                        unparsedClauses: [],
                      }),
                    },
                  ],
                },
              },
            ],
          }),
        );
      });
    });

    await new Promise<void>((resolve) =>
      mockGemini.listen(0, "127.0.0.1", () => resolve()),
    );
    const geminiAddr = mockGemini.address() as AddressInfo;

    const prevEnv = {
      STUDIO_LLM_PROVIDER: process.env.STUDIO_LLM_PROVIDER,
      STUDIO_LLM_BASE_URL: process.env.STUDIO_LLM_BASE_URL,
      STUDIO_LLM_MODEL: process.env.STUDIO_LLM_MODEL,
      STUDIO_LLM_API_KEY: process.env.STUDIO_LLM_API_KEY,
    };

    const envApp = createStudioApp({
      platformRoot,
      externalPacksRoot: externalRoot,
      settingsFile: path.join(tmpRoot, ".studio.env-test.json"),
    });
    const envStarted = await envApp.start(0, "127.0.0.1");

    try {
      process.env.STUDIO_LLM_PROVIDER = "gemini";
      process.env.STUDIO_LLM_BASE_URL = `http://127.0.0.1:${geminiAddr.port}/v1beta`;
      process.env.STUDIO_LLM_MODEL = "gemini-2.5-flash";
      process.env.STUDIO_LLM_API_KEY = "env-studio-gemini-key";

      const settingsRes = await fetchJson<PublicStudioSettings>(
        envStarted.url,
        "/api/settings",
      );
      assert.equal(settingsRes.status, 200);
      assert.equal(settingsRes.data.llm.provider, "gemini");
      assert.equal(settingsRes.data.llm.model, "gemini-2.5-flash");
      assert.equal(settingsRes.data.llm.hasEffectiveApiKey, true);

      const genRes = await fetchJson<LlmGenerateResult>(
        envStarted.url,
        "/api/packs/fixture-core/authoring/llm-generate",
        {
          method: "POST",
          body: JSON.stringify({ cardIds: ["FX-002"], dryRun: true }),
        },
      );
      assert.equal(genRes.status, 200);
      assert.equal(genRes.data.provider, "gemini");
      assert.equal(seenGoogKey, "env-studio-gemini-key");
      assert.ok(
        !seenUrl.includes("key="),
        `Gemini API key must not be passed in URL query string: ${seenUrl}`,
      );
    } finally {
      for (const [k, v] of Object.entries(prevEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      await envApp.close();
      await new Promise<void>((resolve) => mockGemini.close(() => resolve()));
    }
  });

  test("edits board.json with validation and emits pack code into authoring/generated-cards.ts", async () => {
    const invalidBoard = await fetchJson<{ error: { code: string } }>(
      baseUrl,
      "/api/packs/fixture-core/board",
      {
        method: "PUT",
        body: JSON.stringify({ layoutMode: "1v1", cardZones: [] }),
      },
    );
    assert.equal(invalidBoard.status, 422);
    assert.equal(invalidBoard.data.error.code, "VALIDATION_ERROR");

    const updatedBoard = await fetchJson<PackDetail>(
      baseUrl,
      "/api/packs/fixture-core/board",
      {
        method: "PUT",
        body: JSON.stringify({
          layoutMode: "1v1",
          cardZones: [
            {
              zoneId: "hand",
              label: { en: "Hand", ja: "手札" },
              owner: "seat",
              visibility: "owner_only",
              kind: "fan",
              anchor: "hand",
            },
            {
              zoneId: "field",
              label: { en: "Battlefield" },
              owner: "seat",
              visibility: "public",
              kind: "row",
              anchor: "front_row",
              maxSlots: 6,
            },
            {
              zoneId: "discard",
              label: { en: "Discard" },
              owner: "seat",
              visibility: "public",
              kind: "pile",
              anchor: "trash",
            },
          ],
        }),
      },
    );
    assert.equal(updatedBoard.status, 200);
    assert.equal(updatedBoard.data.board.cardZones.length, 3);
    assert.equal(updatedBoard.data.board.cardZones[2]?.zoneId, "discard");

    // Emit Pack Code -> writes strictly to authoring/generated-cards.ts, leaving src/index.ts untouched
    const srcBefore = fs.readFileSync(
      path.join(platformRoot, "packs", "fixture-core", "src", "index.ts"),
      "utf8",
    );
    const emitRes = await fetchJson<EmitPackCodeResult>(
      baseUrl,
      "/api/packs/fixture-core/authoring/emit",
      {
        method: "POST",
        body: JSON.stringify({}),
      },
    );
    assert.equal(emitRes.status, 200);
    assert.deepEqual(emitRes.data.emittedCardIds, ["FX-001"]);
    assert.ok(
      emitRes.data.outputPath.endsWith(
        path.join("authoring", "generated-cards.ts"),
      ),
    );
    assert.ok(fs.existsSync(emitRes.data.outputPath));
    const emittedFile = fs.readFileSync(emitRes.data.outputPath, "utf8");
    assert.ok(emittedFile.includes("GENERATED_CARD_SPECS"));
    assert.ok(emittedFile.includes("FX-001"));
    const srcAfter = fs.readFileSync(
      path.join(platformRoot, "packs", "fixture-core", "src", "index.ts"),
      "utf8",
    );
    assert.equal(srcAfter, srcBefore);
  });
  function request<T = { error: { code: string } }>(
    route: string,
    body: unknown,
    method = "POST",
  ) {
    return fetchJson<T>(baseUrl, route, { method, body: JSON.stringify(body) });
  }

  test("validates revisions, source acknowledgement, batch verification, force and write boundaries", async () => {
    const dir = path.join(platformRoot, "packs", "fixture-guards");
    createFixturePack(dir, {
      packId: "fixture-guards",
      withStudioConfig: true,
    });
    const configPath = path.join(dir, "studio.config.json");
    const config = JSON.parse(fs.readFileSync(configPath, "utf8"));
    config.hooks.fetch.supportsWithArt = false;
    config.hooks.fetch.supportsCheckUpdates = false;
    fs.writeFileSync(configPath, JSON.stringify(config));
    const root = "/api/packs/fixture-guards";
    assert.equal((await request(root + "/trust", {})).status, 200);
    for (const [url, body, code] of [
      ["/hooks/fetch", { sets: ["-bad"] }, "INVALID_SET_ID"],
      ["/hooks/fetch", { sets: ["OTHER"] }, "UNSUPPORTED_SET"],
      ["/hooks/fetch", { withArt: true }, "HOOK_OPTION_UNSUPPORTED"],
      ["/hooks/fetch", { checkUpdates: true }, "HOOK_OPTION_UNSUPPORTED"],
      ["/authoring/compile", { setId: ".." }, "INVALID_SET_ID"],
      ["/authoring/compile", { cardIds: ["FX-001", 42] }, "INVALID_CARD_ID"],
      ["/authoring/compile", { cardIds: ["--bad"] }, "INVALID_CARD_ID"],
      [
        "/inbox/upload",
        { filename: "escape.txt", contentText: "hello" },
        "PATH_TRAVERSAL",
      ],
    ] as const) {
      if (url === "/inbox/upload") {
        fs.mkdirSync(path.join(dir, "inbox"), { recursive: true });
        fs.symlinkSync("../outside.txt", path.join(dir, "inbox", "escape.txt"));
      }
      const result = await request(root + url, body);
      assert.equal(result.status, 400);
      assert.equal(result.data.error.code, code);
    }
    assert.equal(fs.existsSync(path.join(dir, "outside.txt")), false);
    const draft = root + "/drafts/FX-001",
      cardIds = ["FX-001"];
    const edit = { expectedRevision: 0, declarativeSpec: { ok: true } };
    assert.equal((await request(draft, edit, "PUT")).status, 200);
    const conflict = await request(draft, edit, "PUT");
    assert.equal(conflict.status, 409);
    assert.equal(conflict.data.error.code, "REVISION_CONFLICT");
    assert.equal(
      (
        await request(
          root + "/cards/FX-001",
          { text: { en: "Revised" } },
          "PUT",
        )
      ).status,
      200,
    );
    const verify = root + "/drafts/batch-verify",
      emit = root + "/authoring/emit";
    assert.equal(
      (await request<{ rejected: unknown[] }>(verify, { cardIds })).data
        .rejected.length,
      1,
    );
    assert.equal(
      (await request(emit, { cardIds, includeDrafts: true })).status,
      400,
    );
    assert.equal((await request(emit, { cardIds, force: true })).status, 200);
    assert.equal(
      (
        await request(
          draft,
          { acknowledgeSourceChange: true, expectedRevision: 1 },
          "PUT",
        )
      ).status,
      200,
    );
    assert.deepEqual((await request(verify, { cardIds })).data, {
      packId: "fixture-guards",
      verified: cardIds,
      rejected: [],
      revision: 3,
    });
    assert.equal((await request(emit, { cardIds })).status, 200);
    const file = path.join(dir, "authoring", "drafts.json");
    const future = '{"schema":"future"}';
    fs.writeFileSync(file, future);
    const response = await request(draft, {}, "PUT");
    assert.equal(response.status, 422);
    assert.equal(response.data.error.code, "UNSUPPORTED_AUTHORING_SCHEMA");
    assert.equal(fs.readFileSync(file, "utf8"), future);
  });

  test(
    "in-flight generation preserves live locks and unrelated edits and proposes outdated prompts",
    { timeout: 15000 },
    async () => {
      const packId = "fixture-race";
      createFixturePack(path.join(platformRoot, "packs", packId), { packId });
      const root = "/api/packs/" + packId;
      let respond!: (res: http.ServerResponse) => void;
      const waiting = new Promise<http.ServerResponse>((resolve) => {
        respond = resolve;
      });
      const mock = http.createServer((req, res) => {
        req.resume();
        respond(res);
      });
      await new Promise<void>((resolve) =>
        mock.listen(0, "127.0.0.1", resolve),
      );
      const reply = (res: http.ServerResponse, content: unknown) =>
        res.end(
          JSON.stringify({
            choices: [{ message: { content: JSON.stringify(content) } }],
          }),
        );
      try {
        const settings = await request(
          "/api/settings",
          {
            llm: {
              provider: "openai-compatible",
              baseUrl:
                "http://127.0.0.1:" +
                (mock.address() as AddressInfo).port +
                "/v1",
              model: "fixture",
              apiKey: "fixture-secret",
            },
          },
          "PUT",
        );
        assert.equal(settings.status, 200);
        const generate = (id: string) =>
          request<LlmGenerateResult>(root + "/authoring/llm-generate", {
            cardIds: [id],
          });
        const pending = generate("FX-001");
        const response = await waiting;
        assert.equal(
          (
            await request(
              root + "/drafts/FX-001",
              { declarativeSpec: { manual: true } },
              "PUT",
            )
          ).status,
          200,
        );
        assert.equal(
          (
            await request(
              root + "/drafts/FX-002",
              { reviewNotes: "unrelated" },
              "PUT",
            )
          ).status,
          200,
        );
        reply(response, { declarativeSpec: { generated: true } });
        assert.equal((await pending).data.outcomes[0]?.action, "proposed");
        const read = async () =>
          (
            await fetchJson<{ cards: DraftCardView[] }>(
              baseUrl,
              root + "/drafts",
            )
          ).data.cards;
        const cards = await read();
        const target = cards.find((c) => c.card.cardId === "FX-001")?.draft;
        assert.deepEqual(target?.declarativeSpec, { manual: true });
        assert.deepEqual(target?.manualOverrides.lockedFields, [
          "declarativeSpec",
        ]);
        assert.equal(target?.pendingProposals?.length, 1);
        const other = cards.find((c) => c.card.cardId === "FX-002")!;
        assert.equal(other.draft?.reviewNotes, "unrelated");
        const next = new Promise<http.ServerResponse>((resolve) => {
          respond = resolve;
        });
        const drift = generate("FX-002");
        const second = await next;
        assert.equal(
          (
            await request(
              root + "/cards/FX-002",
              { text: { en: "Changed during prompt" } },
              "PUT",
            )
          ).status,
          200,
        );
        reply(second, { declarativeSpec: { old: true } });
        assert.equal((await drift).data.outcomes[0]?.action, "proposed");
        const stale = (await read()).find((c) => c.card.cardId === "FX-002")!;
        assert.equal(stale.staleDigest, true);
        assert.equal(
          stale.draft?.pendingProposals?.[0]?.sourceDigest,
          other.currentDigest,
        );
        respond = (res) => reply(res, { declarativeSpec: null });
        const preview = await request<LlmGenerateResult>(
          root + "/authoring/llm-generate",
          { cardIds: ["FX-002"], dryRun: true },
        );
        assert.equal(preview.data.outcomes[0]?.action, "preview");
        assert.deepEqual(
          (await read()).find((c) => c.card.cardId === "FX-002"),
          stale,
        );
        assert.equal(
          (await generate("FX-002")).data.outcomes[0]?.action,
          "updated",
        );
        const incomplete = (await read()).find(
          (c) => c.card.cardId === "FX-002",
        )!.draft;
        assert.equal(incomplete?.status, "needs_review");
        assert.deepEqual(incomplete?.unparsedClauses, [
          "LLM returned neither declarativeSpec nor scriptSnippet",
        ]);
        assert.equal(incomplete?.reviewNotes, "unrelated");
      } finally {
        mock.closeAllConnections();
        mock.close();
      }
    },
  );

  test("Doctor reports invalid config and missing staged rules while pack listing isolates broken catalogs", async () => {
    const packId = "fixture-diagnostics";
    const dir = path.join(platformRoot, "packs", packId);
    createFixturePack(dir, { packId });
    fs.writeFileSync(path.join(dir, "studio.config.json"), "{");
    const staged = path.join(platformRoot, ".local-packs", packId);
    fs.mkdirSync(staged, { recursive: true });
    fs.copyFileSync(
      path.join(dir, "manifest.json"),
      path.join(staged, "manifest.json"),
    );
    const report = await fetchJson<DoctorReport>(baseUrl, "/api/doctor");
    const check = report.data.packs.find((p) => p.packId === packId);
    assert.ok(check?.studioConfigError);
    assert.equal(check.stagingStatus, "stale");
    assert.match(check.stagingDetails ?? "", /rules\.es5\.js/);
    fs.writeFileSync(path.join(dir, "cards", "set-a.json"), "{");
    const listing = await fetchJson<{ packs: PackSummary[] }>(
      baseUrl,
      "/api/packs",
    );
    assert.equal(listing.status, 200);
    assert.ok(listing.data.packs.find((p) => p.packId === packId)?.loadError);
    assert.ok(
      listing.data.packs.find((p) => p.packId === "fixture-core")?.cardCount,
    );
  });

  test("supports studio.config.json packs that omit optional hooks (compile/audit only or no hooks)", async () => {
    // 1. Pack with commands + hooks.compile only (omits hooks.fetch, hooks.artExtract, inboxDir, authoringDir)
    const compileOnlyDir = path.join(
      platformRoot,
      "packs",
      "fixture-opt-hooks",
    );
    createFixturePack(compileOnlyDir, { packId: "fixture-opt-hooks" });
    fs.writeFileSync(
      path.join(compileOnlyDir, "compile-noop.mjs"),
      'import fs from "node:fs"; fs.writeFileSync("compiled-flag.txt", "ok");\n',
    );
    fs.writeFileSync(
      path.join(compileOnlyDir, "audit-ok.mjs"),
      'console.log(JSON.stringify({ ok: true, mode: "compile-only" }));\n',
    );
    fs.writeFileSync(
      path.join(compileOnlyDir, "studio.config.json"),
      JSON.stringify(
        {
          schema: "tcg-pack-studio-1",
          packId: "fixture-opt-hooks",
          commands: {
            build: "node -e \"console.log('built')\"",
            test: "node -e \"console.log('tested')\"",
            typecheck: "node -e \"console.log('typed')\"",
            audit: "node audit-ok.mjs",
          },
          hooks: {
            compile: {
              command: "node compile-noop.mjs",
            },
          },
        },
        null,
        2,
      ) + "\n",
    );

    // 2. Pack with studio.config.json that omits hooks entirely
    const noHooksDir = path.join(platformRoot, "packs", "fixture-no-hooks");
    createFixturePack(noHooksDir, { packId: "fixture-no-hooks" });
    fs.writeFileSync(
      path.join(noHooksDir, "studio.config.json"),
      JSON.stringify(
        {
          schema: "tcg-pack-studio-1",
          packId: "fixture-no-hooks",
          commands: {
            build: "node -e \"console.log('built')\"",
          },
        },
        null,
        2,
      ) + "\n",
    );

    const listing = await fetchJson<{ packs: PackSummary[] }>(
      baseUrl,
      "/api/packs",
    );
    assert.equal(listing.status, 200);
    const optSummary = listing.data.packs.find(
      (p) => p.packId === "fixture-opt-hooks",
    );
    const noHooksSummary = listing.data.packs.find(
      (p) => p.packId === "fixture-no-hooks",
    );
    assert.ok(optSummary);
    assert.equal(optSummary.studioConfigError, undefined);
    assert.equal(optSummary.studioConfig?.hooks?.fetch, undefined);
    assert.equal(
      optSummary.studioConfig?.hooks?.compile?.command,
      "node compile-noop.mjs",
    );
    assert.ok(noHooksSummary);
    assert.equal(noHooksSummary.studioConfigError, undefined);
    assert.equal(noHooksSummary.studioConfig?.hooks, undefined);

    // Trust both packs
    assert.equal(
      (await request("/api/packs/fixture-opt-hooks/trust", {})).status,
      200,
    );
    assert.equal(
      (await request("/api/packs/fixture-no-hooks/trust", {})).status,
      200,
    );

    // Omitted fetch & artExtract hooks return clean 400 HOOK_UNCONFIGURED
    const missingFetch = await request(
      "/api/packs/fixture-opt-hooks/hooks/fetch",
      {},
    );
    assert.equal(missingFetch.status, 400);
    assert.equal(missingFetch.data.error.code, "HOOK_UNCONFIGURED");

    const missingArt = await request(
      "/api/packs/fixture-opt-hooks/hooks/art-extract",
      {},
    );
    assert.equal(missingArt.status, 400);
    assert.equal(missingArt.data.error.code, "HOOK_UNCONFIGURED");

    // Compile hook runs and does NOT create an empty drafts.json when hook doesn't touch drafts.json
    const compileRes = await request<CompileResult>(
      "/api/packs/fixture-opt-hooks/authoring/compile",
      {},
    );
    assert.equal(compileRes.status, 200);
    assert.equal(compileRes.data.mode, "hook");
    assert.equal(
      fs.existsSync(path.join(compileOnlyDir, "compiled-flag.txt")),
      true,
    );
    assert.equal(
      fs.existsSync(path.join(compileOnlyDir, "authoring", "drafts.json")),
      false,
    );

    // Custom audit works without fetch hook
    const auditRes = await request<PackAuditReport>(
      "/api/packs/fixture-opt-hooks/audit",
      {},
    );
    assert.equal(auditRes.status, 200);
    assert.equal(auditRes.data.source, "custom_command");
    assert.equal(auditRes.data.customAudit?.ok, true);

    // Pack without hooks falls back cleanly to deterministic compiler, and pack:audit fails cleanly
    const fallbackCompile = await request<CompileResult>(
      "/api/packs/fixture-no-hooks/authoring/compile",
      {},
    );
    assert.equal(fallbackCompile.status, 200);
    assert.equal(fallbackCompile.data.mode, "fallback");
    assert.equal(fallbackCompile.data.updatedCount, 2);

    const missingAuditTask = await request("/api/doctor/run", {
      task: "pack:audit",
      packId: "fixture-no-hooks",
    });
    assert.equal(missingAuditTask.status, 400);
    assert.equal(
      missingAuditTask.data.error.code,
      "AUDIT_COMMAND_UNCONFIGURED",
    );
  });

  test("handles 1,350-card catalog pagination, preset validation, validate-deck guards, and relative mount paths", async () => {
    const bigPackDir = path.join(tmpRoot, "big-synthetic-pack");
    createFixturePack(bigPackDir, { packId: "fixture-large" });

    const bigCards = Array.from({ length: 1350 }, (_, idx) => {
      const n = String(idx + 1).padStart(4, "0");
      return {
        cardId: `LG-${n}`,
        setId: idx < 700 ? "SET01" : "SET02",
        name: { en: `Synthetic Unit ${n}` },
        cardType: idx % 3 === 0 ? "spell" : "unit",
        colors: [idx % 2 === 0 ? "amber" : "cobalt"],
        cost: (idx % 5) + 1,
        level: (idx % 4) + 1,
        stats: { ap: 2, hp: 2 },
        traits: ["Construct"],
        keywords: idx % 4 === 0 ? ["Guard"] : [],
        text: { en: `[Main] Synthetic effect ${n}.` },
      };
    });
    fs.writeFileSync(
      path.join(bigPackDir, "cards", "set-a.json"),
      JSON.stringify({ cards: bigCards }, null, 2) + "\n",
    );

    const manifestPath = path.join(bigPackDir, "manifest.json");
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as {
      formats: Array<Record<string, unknown>>;
      presets: Array<Record<string, unknown>>;
    };
    manifest.formats.push({
      ...manifest.formats[0]!,
      formatId: "alt-1v1",
      name: { en: "Alt 1v1" },
      overrides: { "LG-0001": { cost: 4 } },
    });
    manifest.presets = Array.from({ length: 6 }, (_, i) => ({
      id: `preset-${i + 1}`,
      name: { en: `Preset ${i + 1}` },
      colors: ["amber"],
      formatIds: ["std-1v1", "alt-1v1"],
      deck: {
        sections: {
          main: ["LG-0001", "LG-0001", "LG-0002", "LG-0002"],
        },
      },
    }));
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n");

    // Mount via relative path from platformRoot
    const relPath = path.relative(platformRoot, bigPackDir);
    const mounted = await fetchJson<PackDetail>(baseUrl, "/api/packs/mount", {
      method: "POST",
      body: JSON.stringify({ path: relPath }),
    });
    assert.equal(mounted.status, 201);
    assert.equal(mounted.data.summary.cardCount, 1350);
    assert.equal(mounted.data.presetValidations.length, 12);
    assert.ok(mounted.data.presetValidations.every((pv) => pv.legal));

    // Paged /cards endpoint
    const paged = await fetchJson<{
      total: number;
      offset: number;
      limit: number;
      cards: Array<{ card: { cardId: string; setId: string } }>;
    }>(
      baseUrl,
      "/api/packs/fixture-large/cards?setId=SET02&offset=100&limit=50",
    );
    assert.equal(paged.status, 200);
    assert.equal(paged.data.total, 650);
    assert.equal(paged.data.offset, 100);
    assert.equal(paged.data.limit, 50);
    assert.equal(paged.data.cards.length, 50);
    assert.equal(paged.data.cards[0]?.card.cardId, "LG-0801");

    // validate-deck rejects missing or non-object deck with 422
    const badDeck = await request("/api/packs/fixture-large/validate-deck", {
      formatId: "std-1v1",
      deck: null,
    });
    assert.equal(badDeck.status, 422);
    assert.equal(badDeck.data.error.code, "VALIDATION_ERROR");

    // Unmount using the same relative path
    const unmounted = await fetchJson<{ removed: boolean }>(
      baseUrl,
      "/api/packs/unmount",
      {
        method: "POST",
        body: JSON.stringify({ path: relPath }),
      },
    );
    assert.equal(unmounted.status, 200);
    assert.equal(unmounted.data.removed, true);
  });

  test("coalesces concurrent Nakama device authentications into a single request", async () => {
    let authCalls = 0;
    const mockNk = http.createServer((req, res) => {
      req.resume();
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (url.pathname === "/v2/account/authenticate/device") {
        authCalls++;
        setTimeout(() => {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ token: "coalesced-opaque-token" }));
        }, 20);
        return;
      }
      if (url.pathname.startsWith("/v2/rpc/")) {
        assert.equal(
          req.headers.authorization,
          "Bearer coalesced-opaque-token",
        );
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            payload: JSON.stringify({ ok: true, value: { replays: [] } }),
          }),
        );
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) =>
      mockNk.listen(0, "127.0.0.1", resolve),
    );
    const port = (mockNk.address() as AddressInfo).port;
    try {
      await request(
        "/api/settings",
        {
          nakama: {
            httpUrl: `http://127.0.0.1:${port}`,
            consoleUrl: "http://127.0.0.1:7351",
            serverKey: "coalesce-key",
          },
        },
        "PUT",
      );

      const responses = await Promise.all([
        fetchJson(baseUrl, "/api/nakama/replays"),
        fetchJson(baseUrl, "/api/nakama/replays"),
        fetchJson(baseUrl, "/api/nakama/replays"),
        fetchJson(baseUrl, "/api/nakama/replays"),
      ]);
      for (const r of responses) assert.equal(r.status, 200);
      assert.equal(authCalls, 1);
    } finally {
      await new Promise<void>((resolve) => mockNk.close(() => resolve()));
    }
  });

  test("native SHA-256 digest matches kernel 100%, slim /drafts omits duplicate map, and unedited batch import skips unparsed cards", async () => {
    // 1. Exact SHA-256 parity across edge-case synthetic cards
    for (const card of [
      {
        cardId: "SYN-1",
        setId: "S1",
        name: { en: "Synthetic One", ja: "合成壱", zh: "合成一" },
        cardType: "unit",
        colors: ["amber", "cobalt"],
        cost: 0,
        stats: { ap: 2, hp: 3 },
        traits: ["Construct", "Alpha"],
        keywords: ["Guard"],
        text: {
          en: "[Deploy] Draw 1.",
          ja: "【配備】1枚引く。",
          zh: "【部署】抽1张。",
        },
        extra: {
          sourceDigest: "ignored",
          tags: ["a", "b"],
          nested: { z: 1, a: 2 },
        },
      },
      {
        cardId: "SYN-2",
        setId: "S2",
        name: { en: "Minimal Spell" },
        cardType: "spell",
        colors: [],
        stats: {},
        traits: [],
        keywords: [],
      },
    ]) {
      assert.equal(computeFastDigest(card), computeCardSourceDigest(card));
    }

    // 2. GET /drafts omits duplicate store.drafts by default, includes it with ?includeStoreDrafts=1
    const slimDrafts = await fetchJson<{
      store: { revision: number; drafts?: unknown };
      cards: DraftCardView[];
    }>(baseUrl, "/api/packs/fixture-core/drafts");
    assert.equal(slimDrafts.status, 200);
    assert.equal("drafts" in slimDrafts.data.store, false);
    assert.ok(typeof slimDrafts.data.store.revision === "number");
    assert.ok(slimDrafts.data.cards.some((c) => c.draft !== null));

    const fullDrafts = await fetchJson<{
      store: { revision: number; drafts?: Record<string, unknown> };
      cards: DraftCardView[];
    }>(baseUrl, "/api/packs/fixture-core/drafts?includeStoreDrafts=1");
    assert.equal(fullDrafts.status, 200);
    assert.ok(
      fullDrafts.data.store.drafts &&
        typeof fullDrafts.data.store.drafts === "object",
    );

    // 3. Bare { batchId } import of unedited export bundle skips unparsed cards + Markdown includes JA/ZH names + emit skip reasons + idempotent close()
    const wave2Dir = path.join(platformRoot, "packs", "fixture-wave2");
    createFixturePack(wave2Dir, { packId: "fixture-wave2" });

    const exported = await fetchJson<AgentBatchExportResult>(
      baseUrl,
      "/api/packs/fixture-wave2/authoring/agent-batch/export",
      {
        method: "POST",
        body: JSON.stringify({ cardIds: ["FX-001", "FX-002"] }),
      },
    );
    assert.equal(exported.status, 201);
    const mdText = fs.readFileSync(exported.data.markdownPath, "utf8");
    assert.match(mdText, /\*\*Name \(JA\)\*\*: 時計仕掛けの番人/);
    assert.match(mdText, /\*\*Name \(ZH\)\*\*: 发条哨卫/);

    const bareImport = await fetchJson<AgentBatchImportResult>(
      baseUrl,
      "/api/packs/fixture-wave2/authoring/agent-batch/import",
      {
        method: "POST",
        body: JSON.stringify({ batchId: exported.data.batchId }),
      },
    );
    assert.equal(bareImport.status, 200);
    assert.deepEqual(bareImport.data.applied, []);
    assert.deepEqual(bareImport.data.proposed, []);
    assert.equal(bareImport.data.skipped.length, 2);

    // 4. Informative NO_EMITTABLE_DRAFTS diagnostics for verified card with unparsedClauses
    await fetchJson(baseUrl, "/api/packs/fixture-wave2/drafts/FX-001", {
      method: "PUT",
      body: JSON.stringify({
        status: "verified",
        declarativeSpec: { ok: true },
        unparsedClauses: ["Needs manual check"],
      }),
    });
    const emitBlocked = await request<{
      error: { code: string; message: string };
    }>("/api/packs/fixture-wave2/authoring/emit", {
      cardIds: ["FX-001"],
    });
    assert.equal(emitBlocked.status, 400);
    assert.equal(emitBlocked.data.error.code, "NO_EMITTABLE_DRAFTS");
    assert.match(emitBlocked.data.error.message, /unparsedClauses/);

    // 5. StudioAppHandle.close() is safe before start() and idempotent
    const unstartedApp = createStudioApp({
      platformRoot,
      externalPacksRoot: null,
      settingsFile: path.join(tmpRoot, ".studio.unstarted.json"),
    });
    await unstartedApp.close();
    await unstartedApp.close();

    // 6. Malformed formats/presets do not corrupt manifest.json on disk, Nakama create validates roomMode/seatCount, and validateConfig flags escaping dirs / unsafe commands pre-trust
    const manifestPath = path.join(wave2Dir, "manifest.json");
    const manifestBefore = fs.readFileSync(manifestPath, "utf8");

    const badPresetRes = await fetchJson<{ error: { code: string } }>(
      baseUrl,
      "/api/packs/fixture-wave2/manifest",
      {
        method: "PUT",
        body: JSON.stringify({
          presets: [
            {
              id: "broken-preset",
              name: { en: "Broken Preset" },
              formatIds: null,
              deck: null,
            },
          ],
        }),
      },
    );
    assert.equal(badPresetRes.status, 422);
    assert.equal(badPresetRes.data.error.code, "VALIDATION_ERROR");

    const badFormatRes = await fetchJson<{ error: { code: string } }>(
      baseUrl,
      "/api/packs/fixture-wave2/manifest",
      {
        method: "PUT",
        body: JSON.stringify({
          formats: [
            {
              formatId: "broken-format",
              overrides: "not-an-object",
              banlist: "bad",
            },
          ],
        }),
      },
    );
    assert.equal(badFormatRes.status, 422);
    assert.equal(badFormatRes.data.error.code, "VALIDATION_ERROR");
    assert.equal(fs.readFileSync(manifestPath, "utf8"), manifestBefore);

    const detailStillOk = await fetchJson<PackDetail>(
      baseUrl,
      "/api/packs/fixture-wave2",
    );
    assert.equal(detailStillOk.status, 200);

    const badModeRes = await request<{ error: { code: string } }>(
      "/api/nakama/rooms/create",
      {
        packId: "fixture-wave2",
        formatId: "fixture-1v1",
        roomMode: "invalid-mode",
      },
    );
    assert.equal(badModeRes.status, 422);
    assert.equal(badModeRes.data.error.code, "VALIDATION_ERROR");

    const badSeatsRes = await request<{ error: { code: string } }>(
      "/api/nakama/rooms/create",
      {
        packId: "fixture-wave2",
        formatId: "fixture-1v1",
        roomMode: "hotseat",
        seatCount: -5,
      },
    );
    assert.equal(badSeatsRes.status, 422);
    assert.equal(badSeatsRes.data.error.code, "VALIDATION_ERROR");

    const unsafeCfgDir = path.join(platformRoot, "packs", "fixture-unsafe-cfg");
    createFixturePack(unsafeCfgDir, { packId: "fixture-unsafe-cfg" });
    fs.writeFileSync(
      path.join(unsafeCfgDir, "studio.config.json"),
      JSON.stringify({
        schema: "tcg-pack-studio-1",
        packId: "fixture-unsafe-cfg",
        inboxDir: "../../etc",
        commands: { test: "echo ok; uname" },
      }),
    );
    const unsafeListRes = await fetchJson<{
      packs: Array<{ packId: string; studioConfigError?: string }>;
    }>(baseUrl, "/api/packs");
    assert.equal(unsafeListRes.status, 200);
    const unsafeSummary = unsafeListRes.data.packs.find(
      (p) => p.packId === "fixture-unsafe-cfg",
    );
    assert.ok(unsafeSummary?.studioConfigError);
    const unsafeTrustRes = await request<{ error: { code: string } }>(
      "/api/packs/fixture-unsafe-cfg/trust",
      {},
    );
    assert.equal(unsafeTrustRes.status, 422);
    assert.equal(unsafeTrustRes.data.error.code, "INVALID_STUDIO_CONFIG");
  });

  test("handles Wave 3 edge cases: unmounted errors, engineCompat/validate-deck guards, empty pagination, and GODOT_BIN discovery", async () => {
    const missingPackRes = await fetchJson<{ error: { code: string } }>(
      baseUrl,
      "/api/packs/no-such-pack",
    );
    assert.equal(missingPackRes.status, 404);
    assert.equal(missingPackRes.data.error.code, "PACK_NOT_FOUND");

    const missingMountRes = await fetchJson<{ error: { code: string } }>(
      baseUrl,
      "/api/packs/mount",
      {
        method: "POST",
        body: JSON.stringify({ path: path.join(tmpRoot, "does-not-exist") }),
      },
    );
    assert.equal(missingMountRes.status, 400);
    assert.equal(missingMountRes.data.error.code, "MANIFEST_NOT_FOUND");

    const unmountedRes = await fetchJson<{ removed: boolean }>(
      baseUrl,
      "/api/packs/unmount",
      {
        method: "POST",
        body: JSON.stringify({ path: path.join(tmpRoot, "never-mounted") }),
      },
    );
    assert.equal(unmountedRes.status, 200);
    assert.equal(unmountedRes.data.removed, false);

    // engineCompat validation prevents bricking manifest.json on disk
    const manifestPath = path.join(
      platformRoot,
      "packs",
      "fixture-core",
      "manifest.json",
    );
    const manifestBefore = fs.readFileSync(manifestPath, "utf8");
    const badCompatRes = await fetchJson<{ error: { code: string } }>(
      baseUrl,
      "/api/packs/fixture-core/manifest",
      {
        method: "PUT",
        body: JSON.stringify({
          engineCompat: { protocolVersion: 1, minSdkVersion: "1.0.0" },
        }),
      },
    );
    assert.equal(badCompatRes.status, 422);
    assert.equal(badCompatRes.data.error.code, "VALIDATION_ERROR");
    assert.equal(fs.readFileSync(manifestPath, "utf8"), manifestBefore);

    // validate-deck rejects malformed deck.sections cleanly
    const badDeckSections = await fetchJson<{ error: { code: string } }>(
      baseUrl,
      "/api/packs/fixture-core/validate-deck",
      {
        method: "POST",
        body: JSON.stringify({
          formatId: "fixture-1v1",
          deck: { sections: null },
        }),
      },
    );
    assert.equal(badDeckSections.status, 422);
    assert.equal(badDeckSections.data.error.code, "VALIDATION_ERROR");

    const badDeckArray = await fetchJson<{ error: { code: string } }>(
      baseUrl,
      "/api/packs/fixture-core/validate-deck",
      {
        method: "POST",
        body: JSON.stringify({
          formatId: "fixture-1v1",
          deck: { sections: { main: [42] } },
        }),
      },
    );
    assert.equal(badDeckArray.status, 422);
    assert.equal(badDeckArray.data.error.code, "VALIDATION_ERROR");

    // Empty search and out-of-range pagination return clean empty slices
    const emptySearch = await fetchJson<{ total: number; cards: unknown[] }>(
      baseUrl,
      "/api/packs/fixture-core/cards?q=no-such-card-xyz&offset=0&limit=25",
    );
    assert.equal(emptySearch.status, 200);
    assert.equal(emptySearch.data.total, 0);
    assert.deepEqual(emptySearch.data.cards, []);

    const oobPage = await fetchJson<{
      total: number;
      offset: number;
      limit: number;
      cards: unknown[];
    }>(baseUrl, "/api/packs/fixture-core/cards?offset=9999&limit=50");
    assert.equal(oobPage.status, 200);
    assert.ok(oobPage.data.total >= 2);
    assert.equal(oobPage.data.offset, 9999);
    assert.equal(oobPage.data.limit, 0);
    assert.deepEqual(oobPage.data.cards, []);

    // GODOT_BIN discovery honors compatible 4.3.x executables deterministically
    const mockGodotBin = path.join(tmpRoot, "mock-godot43.sh");
    fs.writeFileSync(
      mockGodotBin,
      "#!/usr/bin/env sh\necho '4.3.99.custom'\n",
      { mode: 0o755 },
    );
    const prevGodotBin = process.env.GODOT_BIN;
    process.env.GODOT_BIN = mockGodotBin;
    try {
      const docRes = await fetchJson<DoctorReport>(baseUrl, "/api/doctor");
      assert.equal(docRes.status, 200);
      const godotCheck = docRes.data.checks.find((c) => c.id === "godot");
      assert.equal(godotCheck?.status, "ok");
      assert.equal(godotCheck?.value, "4.3.99.custom");
      assert.equal(godotCheck?.details, mockGodotBin);
    } finally {
      if (prevGodotBin === undefined) delete process.env.GODOT_BIN;
      else process.env.GODOT_BIN = prevGodotBin;
    }
  });

  test("validates Wave 4 authoring batch-verify cardIds and agent-batch import items shapes", async () => {
    const missingIds = await fetchJson<{ error: { code: string } }>(
      baseUrl,
      "/api/packs/fixture-core/drafts/batch-verify",
      {
        method: "POST",
        body: JSON.stringify({}),
      },
    );
    assert.equal(missingIds.status, 400);
    assert.equal(missingIds.data.error.code, "INVALID_CARD_ID");

    const nonArrayIds = await fetchJson<{ error: { code: string } }>(
      baseUrl,
      "/api/packs/fixture-core/drafts/batch-verify",
      {
        method: "POST",
        body: JSON.stringify({ cardIds: ["FX-001", 42] }),
      },
    );
    assert.equal(nonArrayIds.status, 400);
    assert.equal(nonArrayIds.data.error.code, "INVALID_CARD_ID");

    const badImportItems = await fetchJson<{ error: { code: string } }>(
      baseUrl,
      "/api/packs/fixture-core/authoring/agent-batch/import",
      {
        method: "POST",
        body: JSON.stringify({ items: "not-an-array" }),
      },
    );
    assert.equal(badImportItems.status, 422);
    assert.equal(badImportItems.data.error.code, "VALIDATION_ERROR");
  });

  test("Wave 5 error recovery: job cancel 404/idempotency and Nakama offline degradation", async () => {
    const missingCancel = await fetchJson<{ error: { code: string } }>(
      baseUrl,
      "/api/jobs/no-such-job-id/cancel",
      { method: "POST" },
    );
    assert.equal(missingCancel.status, 404);
    assert.equal(missingCancel.data.error.code, "JOB_NOT_FOUND");

    // Start a cancelable pack job via studio.config.json and confirm idempotent cancellation recovery
    const slowPackDir = path.join(platformRoot, "packs", "fixture-slow-job");
    createFixturePack(slowPackDir, { packId: "fixture-slow-job" });
    fs.writeFileSync(
      path.join(slowPackDir, "studio.config.json"),
      JSON.stringify({
        schema: "tcg-pack-studio-1",
        packId: "fixture-slow-job",
        commands: {
          test: "node -e setTimeout(Date,5000)",
        },
      }),
    );
    const trustRes = await fetchJson(
      baseUrl,
      "/api/packs/fixture-slow-job/trust",
      { method: "POST", body: JSON.stringify({ trusted: true }) },
    );
    assert.equal(trustRes.status, 200);

    const startJob = await fetchJson<{ jobId: string; status: string }>(
      baseUrl,
      "/api/doctor/run",
      {
        method: "POST",
        body: JSON.stringify({ task: "pack:test", packId: "fixture-slow-job" }),
      },
    );
    assert.equal(startJob.status, 202);

    const cancel1 = await fetchJson<{ jobId: string; status: string }>(
      baseUrl,
      `/api/jobs/${encodeURIComponent(startJob.data.jobId)}/cancel`,
      { method: "POST" },
    );
    assert.equal(cancel1.status, 200);
    assert.equal(cancel1.data.jobId, startJob.data.jobId);

    const cancel2 = await fetchJson<{ jobId: string; status: string }>(
      baseUrl,
      `/api/jobs/${encodeURIComponent(startJob.data.jobId)}/cancel`,
      { method: "POST" },
    );
    assert.equal(cancel2.status, 200);

    // Offline Nakama endpoint degrades cleanly to 200 { online: false } and 502 NAKAMA_UNREACHABLE
    const unreachableUrl = "http://127.0.0.1:1";
    const settingsRes = await fetchJson(baseUrl, "/api/settings", {
      method: "PUT",
      body: JSON.stringify({
        nakama: { httpUrl: unreachableUrl },
      }),
    });
    assert.equal(settingsRes.status, 200);

    const offlineStatus = await fetchJson<{
      online: boolean;
      error?: string;
    }>(baseUrl, "/api/nakama/status");
    assert.equal(offlineStatus.status, 200);
    assert.equal(offlineStatus.data.online, false);
    assert.ok(offlineStatus.data.error);

    const offlineCreate = await fetchJson<{ error: { code: string } }>(
      baseUrl,
      "/api/nakama/rooms/create",
      {
        method: "POST",
        body: JSON.stringify({
          packId: "fixture-core",
          formatId: "fixture-1v1",
          roomMode: "hotseat",
        }),
      },
    );
    assert.equal(offlineCreate.status, 502);
    assert.equal(offlineCreate.data.error.code, "NAKAMA_UNREACHABLE");
  });

  test("Wave 6 hardening: command timeout/abort, JobManager truncation footers, and bounded stream errors", async () => {
    const cwd = process.cwd();

    // 1. Pre-aborted signal short-circuits without spawning
    const preAborted = new AbortController();
    preAborted.abort();
    const preRes = await runSubprocess(
      process.execPath,
      ["-e", "process.exit(0)"],
      {
        cwd,
        signal: preAborted.signal,
      },
    );
    assert.equal(preRes.exitCode, 130);
    assert.equal(preRes.timedOut, false);
    assert.match(preRes.stderr, /\[process aborted\]/);

    // 2. In-flight AbortSignal terminates child cleanly
    const inFlightAc = new AbortController();
    setTimeout(() => inFlightAc.abort(), 40);
    const abortRes = await runSubprocess(
      process.execPath,
      ["-e", "setTimeout(() => {}, 10000)"],
      { cwd, signal: inFlightAc.signal, timeoutMs: 5000 },
    );
    assert.equal(abortRes.exitCode, 130);
    assert.equal(abortRes.timedOut, false);
    assert.match(abortRes.stderr, /\[process aborted\]/);

    // 3. Subprocess timeout maps to exitCode 124 and timedOut=true
    const timeoutRes = await runSubprocess(
      process.execPath,
      ["-e", "setTimeout(() => {}, 10000)"],
      { cwd, timeoutMs: 50 },
    );
    assert.equal(timeoutRes.timedOut, true);
    assert.equal(timeoutRes.exitCode, 124);
    assert.match(timeoutRes.stderr, /\[process timed out\]/);

    // 4. JobManager records truncation marker and preserves [exit 0] footer after truncation
    const jobs = new JobManager();
    const job = jobs.startJob({
      cwd,
      task: "big-output",
      label: "big-output",
      executable: process.execPath,
      args: ["-e", "process.stdout.write('A'.repeat(260000))"],
      timeoutMs: 5000,
    });
    const events: string[] = [];
    await new Promise<void>((resolve) => {
      jobs.subscribe(job.jobId, (ev) => {
        if (ev.type === "chunk") events.push(ev.chunk);
        if (ev.type === "done") resolve();
      });
    });
    const finalJob = jobs.getJob(job.jobId);
    assert.equal(finalJob?.status, "succeeded");
    assert.equal(finalJob?.exitCode, 0);
    assert.match(finalJob?.output ?? "", /\[output truncated\]/);
    assert.match(finalJob?.output ?? "", /\[exit 0\]/);
    assert.ok(events.some((c) => c.includes("[output truncated]")));
    assert.ok(events.some((c) => c.includes("[exit 0]")));

    // 5. readBoundedResponseText distinguishes TimeoutError (504) vs AbortError (408)
    const timeoutStream = new ReadableStream({
      pull() {
        return Promise.reject(new DOMException("timed out", "TimeoutError"));
      },
    });
    await assert.rejects(
      readBoundedResponseText(new Response(timeoutStream), 1024),
      { statusCode: 504, code: "UPSTREAM_TIMEOUT" },
    );
    const abortStream = new ReadableStream({
      pull() {
        return Promise.reject(new DOMException("aborted", "AbortError"));
      },
    });
    await assert.rejects(
      readBoundedResponseText(new Response(abortStream), 1024),
      { statusCode: 408, code: "REQUEST_ABORTED" },
    );
  });

  test("Wave 6 hardening: strict JSON/body/path/query validation, corrupt file 422s, and card cache invalidation", async () => {
    // 1. Half-encoded path traversal and NUL bytes rejected with 400 PATH_TRAVERSAL
    // Pass explicit { hostname, port, path } to http.get so URL normalization does not strip %2e. before sending.
    const parsedBase = new URL(baseUrl);
    for (const badPath of [
      "/api/packs/fixture-core/art/%2e.",
      "/api/packs/fixture-core/art/.%2e",
      "/api/packs/fixture-core/art/card%00id",
    ]) {
      const res = await new Promise<{ status: number; code: string }>(
        (resolve, reject) => {
          http
            .get(
              {
                hostname: parsedBase.hostname,
                port: Number(parsedBase.port),
                path: badPath,
              },
              (incoming) => {
                const chunks: Buffer[] = [];
                incoming.on("data", (c: Buffer) => chunks.push(c));
                incoming.on("end", () => {
                  const text = Buffer.concat(chunks).toString("utf8");
                  const parsed = JSON.parse(text) as {
                    error?: { code?: string };
                  };
                  resolve({
                    status: incoming.statusCode ?? 0,
                    code: parsed.error?.code ?? text,
                  });
                });
              },
            )
            .on("error", reject);
        },
      );
      assert.equal(res.status, 400);
      assert.equal(res.code, "PATH_TRAVERSAL");
    }

    // 2. Strict pagination & drafts query parameter validation
    for (const badQuery of [
      "/api/packs/fixture-core/cards?offset=10abc",
      "/api/packs/fixture-core/cards?offset=-1",
      "/api/packs/fixture-core/cards?limit=nope",
      "/api/packs/fixture-core/drafts?includeStoreDrafts=maybe",
    ]) {
      const res = await fetchJson<{ error: { code: string } }>(
        baseUrl,
        badQuery,
      );
      assert.equal(res.status, 422);
      assert.equal(res.data.error.code, "VALIDATION_ERROR");
    }

    // 3. Strict PUT /drafts/:cardId validation without mutating drafts.json
    const draftsPath = path.join(
      platformRoot,
      "packs",
      "fixture-core",
      "authoring",
      "drafts.json",
    );
    const draftsBefore = fs.readFileSync(draftsPath, "utf8");
    for (const badDraft of [
      { status: "bogus" },
      { engineMode: "bogus" },
      { declarativeSpec: "not-an-object" },
      { declarativeSpec: [1, 2] },
      { scriptSnippet: 42 },
      { unparsedClauses: "not-an-array" },
      { expectedRevision: -1 },
      { acceptProposalIndex: 1.5 },
      { acceptProposalIndex: 0, dismissProposalIndex: 0 },
    ]) {
      const res = await fetchJson<{ error: { code: string } }>(
        baseUrl,
        "/api/packs/fixture-core/drafts/FX-001",
        { method: "PUT", body: JSON.stringify(badDraft) },
      );
      assert.equal(res.status, 422);
      assert.equal(res.data.error.code, "VALIDATION_ERROR");
    }
    assert.equal(fs.readFileSync(draftsPath, "utf8"), draftsBefore);

    // 4. Strict authoring endpoint validation (batch export/import, llm-generate, test-card)
    const badExport = await request(
      "/api/packs/fixture-core/authoring/agent-batch/export",
      { statusFilter: "bogus" },
    );
    assert.equal(badExport.status, 422);
    assert.equal(badExport.data.error.code, "VALIDATION_ERROR");

    const badImportShape = await request(
      "/api/packs/fixture-core/authoring/agent-batch/import",
      { items: [{ cardId: "FX-001", status: "bogus" }] },
    );
    assert.equal(badImportShape.status, 422);
    assert.equal(badImportShape.data.error.code, "VALIDATION_ERROR");

    const badLlmIds = await request(
      "/api/packs/fixture-core/authoring/llm-generate",
      { cardIds: ["FX-001", 42] },
    );
    assert.equal(badLlmIds.status, 400);
    assert.equal(badLlmIds.data.error.code, "INVALID_CARD_ID");

    const badTestCard = await request(
      "/api/packs/fixture-core/authoring/test-card",
      { cardId: "--eval" },
    );
    assert.equal(badTestCard.status, 400);
    assert.equal(badTestCard.data.error.code, "INVALID_CARD_ID");

    // 5. Settings validation & mount path deduplication
    for (const badSettings of [
      { nakama: "bad" },
      { llm: { provider: "unknown-llm" } },
      { llm: { model: "   " } },
      { godotAssetDir: 123 },
    ]) {
      const res = await request("/api/settings", badSettings, "PUT");
      assert.equal(res.status, 422);
      assert.equal(res.data.error.code, "VALIDATION_ERROR");
    }

    const dupMountDir = path.join(tmpRoot, "dup-mount-pack");
    createFixturePack(dupMountDir, { packId: "fixture-dup-mount" });
    const absMount = await request<PackDetail>("/api/packs/mount", {
      path: dupMountDir,
    });
    assert.equal(absMount.status, 201);
    const relMount = await request<PackDetail>("/api/packs/mount", {
      path: path.relative(platformRoot, dupMountDir),
    });
    assert.equal(relMount.status, 201);
    assert.equal(
      app.registry
        .getSettings()
        .mountedPackPaths.filter((p) => p.includes("dup-mount-pack")).length,
      1,
    );
    await request("/api/packs/unmount", { path: dupMountDir });

    // 6. Manifest validation rejects unsafe assetNamespace & invalid deck section bounds
    const unsafeNs = await request(
      "/api/packs/fixture-core/manifest",
      { assetNamespace: "../escape" },
      "PUT",
    );
    assert.equal(unsafeNs.status, 422);
    assert.equal(unsafeNs.data.error.code, "VALIDATION_ERROR");

    // 7. Corrupt JSON in board.json / cards/*.json yields 422 (not 500) and card cache invalidates on atomic replace
    const cachePackDir = path.join(platformRoot, "packs", "fixture-cache-w6");
    createFixturePack(cachePackDir, { packId: "fixture-cache-w6" });
    const cardsFile = path.join(cachePackDir, "cards", "set-a.json");
    const boardFile = path.join(cachePackDir, "board.json");

    // Warm card cache
    const warmRes = await fetchJson<{
      cards: Array<{ card: { cardId: string; name: { en: string } } }>;
    }>(baseUrl, "/api/packs/fixture-cache-w6/cards");
    assert.equal(warmRes.status, 200);
    assert.equal(warmRes.data.cards[0]?.card.name.en, "Clockwork Sentinel");

    // Atomic file replacement with identical byte length & updated inode invalidates cache
    const origContent = fs.readFileSync(cardsFile, "utf8");
    const replacedContent = origContent.replace(
      "Clockwork Sentinel",
      "Clockwork Defender",
    );
    assert.equal(
      Buffer.byteLength(replacedContent),
      Buffer.byteLength(origContent),
    );
    const tmpReplace = `${cardsFile}.swap`;
    fs.writeFileSync(tmpReplace, replacedContent);
    fs.renameSync(tmpReplace, cardsFile);

    const refreshedRes = await fetchJson<{
      cards: Array<{ card: { cardId: string; name: { en: string } } }>;
    }>(baseUrl, "/api/packs/fixture-cache-w6/cards");
    assert.equal(refreshedRes.status, 200);
    assert.equal(
      refreshedRes.data.cards[0]?.card.name.en,
      "Clockwork Defender",
    );

    // Corrupt card file -> 422 INVALID_CARD_FILE
    fs.writeFileSync(cardsFile, "{corrupt");
    const corruptCards = await fetchJson<{ error: { code: string } }>(
      baseUrl,
      "/api/packs/fixture-cache-w6/cards",
    );
    assert.equal(corruptCards.status, 422);
    assert.equal(corruptCards.data.error.code, "INVALID_CARD_FILE");

    // Corrupt board file -> 422 INVALID_BOARD
    fs.writeFileSync(boardFile, "{corrupt");
    const corruptBoard = await fetchJson<{ error: { code: string } }>(
      baseUrl,
      "/api/packs/fixture-cache-w6",
    );
    assert.equal(corruptBoard.status, 422);
    assert.equal(corruptBoard.data.error.code, "INVALID_BOARD");
  });

  test("Wave 6 hardening: error secret redaction, LLM abort, and Nakama 401 cache invalidation", async () => {
    // 1. sanitizeErrorText redacts known secrets, Bearer/Basic auth, and control chars
    const cleaned = sanitizeErrorText(
      "Upstream failed\x07 Bearer tok_abc123 api_key=my-secret-xyz",
      ["my-secret-xyz"],
    );
    assert.equal(cleaned.includes("tok_abc123"), false);
    assert.equal(cleaned.includes("my-secret-xyz"), false);
    assert.equal(cleaned.includes("\x07"), false);

    // 2. LLM client redacts API key from upstream error & honors AbortSignal
    const llmSecret = "sk-synthetic-redact-999";
    const mockLlm = http.createServer((req, res) => {
      req.resume();
      if (req.url?.includes("slow")) {
        setTimeout(() => {
          if (!res.destroyed) {
            res.writeHead(200);
            res.end("{}");
          }
        }, 5000);
        return;
      }
      res.writeHead(401, { "Content-Type": "text/plain" });
      res.end(`Rejected key ${llmSecret} and Bearer ${llmSecret}`);
    });
    await new Promise<void>((r) => mockLlm.listen(0, "127.0.0.1", r));
    const llmPort = (mockLlm.address() as AddressInfo).port;
    try {
      const pack = app.registry.getDiscoveredPack("fixture-core");
      const manifest = readPackManifest(pack);
      await assert.rejects(
        generateCardRulesWithLlm({
          config: {
            provider: "openai-compatible",
            baseUrl: `http://127.0.0.1:${llmPort}/v1`,
            model: "mock-model",
            apiKey: llmSecret,
          },
          manifest,
          board: { layoutMode: "1v1", cardZones: [] },
          card: {
            cardId: "FX-001",
            setId: "SET01",
            name: { en: "Clockwork Sentinel" },
            cardType: "unit",
            colors: ["amber"],
            stats: {},
            traits: [],
            keywords: [],
          },
        }),
        (err: unknown) => {
          assert.ok(err instanceof Error);
          assert.equal(err.message.includes(llmSecret), false);
          assert.match(err.message, /\[REDACTED\]/);
          return true;
        },
      );

      const ac = new AbortController();
      setTimeout(() => ac.abort(), 30);
      await assert.rejects(
        generateCardRulesWithLlm({
          config: {
            provider: "openai-compatible",
            baseUrl: `http://127.0.0.1:${llmPort}/slow`,
            model: "mock-model",
            apiKey: llmSecret,
          },
          manifest,
          board: { layoutMode: "1v1", cardZones: [] },
          card: {
            cardId: "FX-001",
            setId: "SET01",
            name: { en: "Clockwork Sentinel" },
            cardType: "unit",
            colors: ["amber"],
            stats: {},
            traits: [],
            keywords: [],
          },
          signal: ac.signal,
        }),
        { statusCode: 408, code: "LLM_ABORTED" },
      );
    } finally {
      mockLlm.closeAllConnections();
      await new Promise<void>((r) => mockLlm.close(() => r()));
    }

    // 3. Nakama RPC clears rejected token immediately during 401 refresh & redacts serverKey/token
    let authCount = 0;
    let rejectStaleToken = false;
    let firstTokenRejected = false;
    const nkKey = "nk-synthetic-secret-777";
    const mockNk = http.createServer((req, res) => {
      req.resume();
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (url.pathname === "/v2/account/authenticate/device") {
        authCount++;
        const tok = authCount === 1 ? "tok-stale-1" : "tok-fresh-2";
        setTimeout(
          () => {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ token: tok }));
          },
          authCount === 2 ? 40 : 0,
        );
        return;
      }
      if (url.pathname === "/v2/rpc/tcg_fail_redact") {
        res.writeHead(500, { "Content-Type": "text/plain" });
        res.end(`Boom with key ${nkKey} and Bearer tok-fresh-2`);
        return;
      }
      if (
        rejectStaleToken &&
        req.headers.authorization === "Bearer tok-stale-1"
      ) {
        firstTokenRejected = true;
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ message: "expired" }));
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          payload: JSON.stringify({ ok: true, value: { ok: true } }),
        }),
      );
    });
    await new Promise<void>((r) => mockNk.listen(0, "127.0.0.1", r));
    const nkPort = (mockNk.address() as AddressInfo).port;
    try {
      const cfg = {
        httpUrl: `http://127.0.0.1:${nkPort}/`,
        consoleUrl: "http://127.0.0.1:7351",
        serverKey: nkKey,
      };
      // Warm cache with tok-stale-1
      const first = await callNakamaRpc<{ ok: boolean }>(cfg, "tcg_health");
      assert.equal(first.ok, true);
      assert.equal(authCount, 1);

      // Now server starts rejecting tok-stale-1 with 401; firing two calls concurrently
      // must coalesce into a single refresh (authCount === 2) and never reuse tok-stale-1
      rejectStaleToken = true;
      const [r1, r2] = await Promise.all([
        callNakamaRpc<{ ok: boolean }>(cfg, "tcg_health"),
        new Promise<{ ok: boolean }>((resolve, reject) =>
          setTimeout(() => {
            callNakamaRpc<{ ok: boolean }>(cfg, "tcg_health").then(
              resolve,
              reject,
            );
          }, 15),
        ),
      ]);
      assert.equal(firstTokenRejected, true);
      assert.equal(r1.ok, true);
      assert.equal(r2.ok, true);
      assert.equal(authCount, 2);

      // Error text from Nakama RPC redacts serverKey & token
      await assert.rejects(
        callNakamaRpc(cfg, "tcg_fail_redact"),
        (err: unknown) => {
          assert.ok(err instanceof Error);
          assert.equal(err.message.includes(nkKey), false);
          assert.equal(err.message.includes("tok-fresh-2"), false);
          assert.match(err.message, /\[REDACTED\]/);
          return true;
        },
      );
    } finally {
      mockNk.closeAllConnections();
      await new Promise<void>((r) => mockNk.close(() => r()));
    }
  });

  test("Wave 7 (#312, #120, #278 Group A/B): authoring correctness, cache invalidation, paginated /drafts, and SSE ?offset=/Last-Event-ID resume", async () => {
    const w7Dir = path.join(tmpRoot, "w7-authoring-pack");
    createFixturePack(w7Dir, { packId: "fixture-w7" });

    // Configure hooks and a targeted test command without any *.test.ts files on disk.
    const hookScript = path.join(w7Dir, "hooks.mjs");
    fs.writeFileSync(
      hookScript,
      [
        'import fs from "node:fs";',
        "const mode = process.argv[2];",
        'if (mode === "unlink-drafts") {',
        '  try { fs.unlinkSync("authoring/drafts.json"); } catch {}',
        '  process.stdout.write("compile-hook-ran\\n");',
        "  process.exit(0);",
        "}",
        'if (mode === "targeted-test") {',
        '  fs.writeFileSync("targeted-test-ok.txt", "ok\\n");',
        '  process.stdout.write("targeted-test-passed\\n");',
        "  process.exit(0);",
        "}",
        'if (mode === "stream-fetch") {',
        '  process.stdout.write("chunk-alpha-01\\n");',
        "  setTimeout(() => {",
        '    process.stdout.write("chunk-beta-02\\n");',
        "    setTimeout(() => {",
        '      process.stdout.write("chunk-gamma-03\\n");',
        "      process.exit(0);",
        "    }, 120);",
        "  }, 120);",
        "}",
      ].join("\n"),
    );
    fs.writeFileSync(
      path.join(w7Dir, "studio.config.json"),
      JSON.stringify(
        {
          schema: "tcg-pack-studio-1",
          packId: "fixture-w7",
          commands: {
            test: "node hooks.mjs targeted-test",
          },
          hooks: {
            fetch: {
              command: "node hooks.mjs stream-fetch",
              outputMode: "stream",
            },
            compile: {
              command: "node hooks.mjs unlink-drafts",
              outputMode: "stream",
            },
          },
        },
        null,
        2,
      ),
    );

    const mountRes = await fetchJson<{ packId: string }>(
      baseUrl,
      "/api/packs/mount",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: w7Dir }),
      },
    );
    assert.equal(mountRes.status, 201);
    const pack = app.registry.getDiscoveredPack("fixture-w7");
    assert.ok(pack);

    try {
      // 1. PUT /drafts/:cardId returns revision, currentDigest, staleDigest
      const saveRes = await fetchJson<{
        cardId: string;
        status: string;
        revision: number;
        currentDigest: string;
        staleDigest: boolean;
        sourceDigest: string;
      }>(baseUrl, "/api/packs/fixture-w7/drafts/FX-001", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          status: "verified",
          declarativeSpec: { triggers: [] },
          scriptSnippet: "export const FX_001 = {};",
        }),
      });
      assert.equal(saveRes.status, 200);
      assert.equal(saveRes.data.cardId, "FX-001");
      assert.equal(typeof saveRes.data.revision, "number");
      assert.ok(saveRes.data.revision >= 1);
      assert.equal(saveRes.data.staleDigest, false);
      assert.equal(saveRes.data.currentDigest, saveRes.data.sourceDigest);

      // 2. #312 item 1: batchVerifyDrafts normalizes missing manualOverrides on disk
      const draftsPath = path.join(w7Dir, "authoring", "drafts.json");
      const rawStore = JSON.parse(fs.readFileSync(draftsPath, "utf8")) as {
        schema: string;
        packId: string;
        updatedAt: string;
        revision: number;
        drafts: Record<string, Record<string, unknown>>;
      };
      const existingDraft = rawStore.drafts["FX-001"]!;
      const noManualOverrides = { ...existingDraft };
      delete noManualOverrides.manualOverrides;
      noManualOverrides.status = "draft";
      rawStore.drafts["FX-001"] = noManualOverrides;
      fs.writeFileSync(draftsPath, JSON.stringify(rawStore, null, 2));
      const future = new Date(Date.now() + 2000);
      fs.utimesSync(draftsPath, future, future);

      const bvResult = await batchVerifyDrafts(pack, {
        cardIds: ["FX-001"],
      });
      assert.deepEqual(bvResult.verified, ["FX-001"]);
      assert.deepEqual(bvResult.rejected, []);
      const reloadedStore = JSON.parse(fs.readFileSync(draftsPath, "utf8")) as {
        drafts: Record<
          string,
          { manualOverrides?: { lockedFields?: string[] }; status?: string }
        >;
      };
      assert.equal(reloadedStore.drafts["FX-001"]?.status, "verified");
      assert.deepEqual(
        reloadedStore.drafts["FX-001"]?.manualOverrides?.lockedFields,
        ["status"],
      );

      // 3. #312 item 2: importAgentBatch rejects non-array raw.items with 422
      const batchesDir = path.join(w7Dir, "authoring", "agent-batches");
      fs.mkdirSync(batchesDir, { recursive: true });
      fs.writeFileSync(
        path.join(batchesDir, "bad-items.json"),
        JSON.stringify({
          schema: "tcg-agent-batch-1",
          batchId: "bad-items",
          items: { notAnArray: true },
        }),
      );
      await assert.rejects(
        importAgentBatch(pack, { batchId: "bad-items" }),
        (err: unknown) => {
          assert.ok(
            err instanceof Error && "statusCode" in err && "code" in err,
          );
          assert.equal((err as { statusCode: number }).statusCode, 422);
          assert.equal((err as { code: string }).code, "INVALID_BATCH_PAYLOAD");
          return true;
        },
      );

      // 4. #312 item 4: runTargetedCardTest checks commands.test BEFORE discoverPackTestFiles
      const untrustedTestRes = await fetchJson<{ error: { code: string } }>(
        baseUrl,
        "/api/packs/fixture-w7/authoring/test-card",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ cardId: "FX-001" }),
        },
      );
      assert.equal(untrustedTestRes.status, 403);

      const trustRes = await fetchJson<{
        packId: string;
        trust: { trusted: boolean };
      }>(baseUrl, "/api/packs/fixture-w7/trust", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ trusted: true }),
      });
      assert.equal(trustRes.status, 200);
      assert.equal(trustRes.data.trust.trusted, true);

      const targetedRes = await fetchJson<{
        status: string;
        exitCode: number | null;
        stdout: string;
      }>(baseUrl, "/api/packs/fixture-w7/authoring/test-card", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cardId: "FX-001" }),
      });
      assert.equal(targetedRes.status, 200);
      assert.equal(targetedRes.data.exitCode, 0);
      assert.match(targetedRes.data.stdout, /targeted-test-passed/);
      assert.equal(
        fs.existsSync(path.join(w7Dir, "targeted-test-ok.txt")),
        true,
      );

      // 5. #312 item 3: compilePackCards restores drafts.json if hook deletes it
      const compileRes = await compilePackCards(pack, app.registry, {});
      assert.equal(compileRes.exitCode, 0);
      assert.equal(fs.existsSync(draftsPath), true);
      const afterCompileStore = JSON.parse(
        fs.readFileSync(draftsPath, "utf8"),
      ) as {
        drafts: Record<string, { status?: string }>;
      };
      assert.equal(afterCompileStore.drafts["FX-001"]?.status, "verified");

      // 6. Paginated & filtered GET /api/packs/:packId/drafts + validation + cache patch
      for (const badQs of [
        "status=unknown",
        "flag=unknown",
        "offset=-1",
        "limit=abc",
        "includeStoreDrafts=maybe",
      ]) {
        const badRes = await fetchJson<{ error: { code: string } }>(
          baseUrl,
          `/api/packs/fixture-w7/drafts?${badQs}`,
        );
        assert.equal(badRes.status, 422, `Expected 422 for ?${badQs}`);
        assert.equal(badRes.data.error.code, "VALIDATION_ERROR");
      }

      const fullDrafts = await fetchJson<{
        total: number;
        filteredTotal: number;
        offset?: number;
        limit?: number;
        cards: Array<{ card: { cardId: string }; staleDigest: boolean }>;
      }>(baseUrl, "/api/packs/fixture-w7/drafts");
      assert.equal(fullDrafts.status, 200);
      assert.equal(fullDrafts.data.offset, undefined);
      assert.equal(fullDrafts.data.limit, undefined);
      assert.equal(fullDrafts.data.total, fullDrafts.data.cards.length);
      assert.equal(fullDrafts.data.filteredTotal, fullDrafts.data.total);
      assert.ok(fullDrafts.data.total >= 2);

      const pagedDrafts = await fetchJson<{
        total: number;
        filteredTotal: number;
        offset: number;
        limit: number;
        cards: Array<{ card: { cardId: string }; staleDigest: boolean }>;
      }>(
        baseUrl,
        "/api/packs/fixture-w7/drafts?status=verified&offset=0&limit=1",
      );
      assert.equal(pagedDrafts.status, 200);
      assert.equal(pagedDrafts.data.offset, 0);
      assert.equal(pagedDrafts.data.limit, 1);
      assert.equal(pagedDrafts.data.filteredTotal, 1);
      assert.equal(pagedDrafts.data.cards[0]?.card.cardId, "FX-001");

      // updatePackCard patches in-memory CachedCardFile + CatalogIndex immediately
      const putCardRes = await fetchJson<{
        card: { cardId: string; text: { en: string } };
        sourceDigest: string;
      }>(baseUrl, "/api/packs/fixture-w7/cards/FX-001", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text: { en: "Wave 7 indexed card text marker" },
        }),
      });
      assert.equal(putCardRes.status, 200);
      assert.equal(
        putCardRes.data.card.text.en,
        "Wave 7 indexed card text marker",
      );

      const searchCards = await fetchJson<{
        cards: Array<{ card: { cardId: string } }>;
      }>(baseUrl, "/api/packs/fixture-w7/cards?q=indexed+card+text+marker");
      assert.equal(searchCards.status, 200);
      assert.deepEqual(
        searchCards.data.cards.map((c) => c.card.cardId),
        ["FX-001"],
      );

      const staleDrafts = await fetchJson<{
        filteredTotal: number;
        cards: Array<{ card: { cardId: string }; staleDigest: boolean }>;
      }>(baseUrl, "/api/packs/fixture-w7/drafts?flag=stale");
      assert.equal(staleDrafts.status, 200);
      assert.equal(staleDrafts.data.filteredTotal, 1);
      assert.equal(staleDrafts.data.cards[0]?.card.cardId, "FX-001");
      assert.equal(staleDrafts.data.cards[0]?.staleDigest, true);

      // 7. SSE ?offset= & Last-Event-ID resume on running fetch hook
      const invalidOffsetSse = await fetchJson<{ error: { code: string } }>(
        baseUrl,
        "/api/jobs/nonexistent/stream",
      );
      assert.equal(invalidOffsetSse.status, 404);

      const startJob = await fetchJson<{ jobId: string }>(
        baseUrl,
        "/api/packs/fixture-w7/hooks/fetch",
        { method: "POST" },
      );
      assert.equal(startJob.status, 202);
      const jobId = startJob.data.jobId;

      const badOffsetRes = await fetchJson<{ error: { code: string } }>(
        baseUrl,
        `/api/jobs/${jobId}/stream?offset=bad`,
      );
      assert.equal(badOffsetRes.status, 422);
      assert.equal(badOffsetRes.data.error.code, "VALIDATION_ERROR");

      // Read first SSE event only, then close connection cleanly
      const readFirstSseFrame = (
        streamPath: string,
        headers?: Record<string, string>,
      ) =>
        new Promise<{
          status: number;
          raw: string;
        }>((resolve, reject) => {
          const parsed = new URL(baseUrl);
          const req = http.get(
            {
              hostname: parsed.hostname,
              port: parsed.port,
              path: streamPath,
              headers,
            },
            (res) => {
              let buf = "";
              res.on("data", (chunk: Buffer) => {
                buf += chunk.toString("utf8");
                if (buf.includes("\n\n")) {
                  req.destroy();
                  resolve({ status: res.statusCode ?? 0, raw: buf });
                }
              });
              res.on("end", () =>
                resolve({ status: res.statusCode ?? 0, raw: buf }),
              );
              res.on("error", () =>
                resolve({ status: res.statusCode ?? 0, raw: buf }),
              );
            },
          );
          req.on("error", reject);
        });

      const readAllSseFrames = (
        streamPath: string,
        headers?: Record<string, string>,
      ) =>
        new Promise<{ status: number; raw: string }>((resolve, reject) => {
          const parsed = new URL(baseUrl);
          const req = http.get(
            {
              hostname: parsed.hostname,
              port: parsed.port,
              path: streamPath,
              headers,
            },
            (res) => {
              let buf = "";
              res.on("data", (chunk: Buffer) => {
                buf += chunk.toString("utf8");
              });
              res.on("end", () =>
                resolve({ status: res.statusCode ?? 0, raw: buf }),
              );
            },
          );
          req.on("error", reject);
        });

      const waitUntilHasOutput = async () => {
        for (let i = 0; i < 80; i++) {
          const st = await fetchJson<{ output: string; status: string }>(
            baseUrl,
            `/api/jobs/${jobId}`,
          );
          if (st.data.output.includes("chunk-alpha-01")) return st.data.output;
          await new Promise((r) => setTimeout(r, 25));
        }
        return "";
      };

      const initialOut = await waitUntilHasOutput();
      assert.ok(initialOut.includes("chunk-alpha-01"));

      const firstProbe = await readFirstSseFrame(`/api/jobs/${jobId}/stream`);
      assert.equal(firstProbe.status, 200);
      assert.match(firstProbe.raw, /^id: \d+\nevent: snapshot\n/);

      const snapshotMatch = firstProbe.raw.match(/data: (.+)\n/);
      assert.ok(snapshotMatch);
      const snapPayload = JSON.parse(snapshotMatch[1]!) as {
        offset: number;
        resumed: boolean;
        output: string;
      };
      assert.equal(snapPayload.resumed, false);
      assert.ok(snapPayload.offset > 0);

      // Resume using ?offset= and Last-Event-ID
      const resumedQuery = await readAllSseFrames(
        `/api/jobs/${jobId}/stream?offset=${snapPayload.offset}`,
      );
      assert.equal(resumedQuery.status, 200);
      const resumedHeader = await readAllSseFrames(
        `/api/jobs/${jobId}/stream`,
        { "Last-Event-ID": String(snapPayload.offset) },
      );
      assert.equal(resumedHeader.status, 200);

      const parseSsePayload = (raw: string) => {
        const frames = raw
          .split("\n\n")
          .map((f) => f.trim())
          .filter(Boolean);
        let assembled = "";
        let lastOffset = -1;
        let sawResumedTrue = false;
        let sawDone = false;
        for (const frame of frames) {
          const eventLine = frame
            .split("\n")
            .find((l) => l.startsWith("event: "));
          const dataLine = frame
            .split("\n")
            .find((l) => l.startsWith("data: "));
          if (!eventLine || !dataLine) continue;
          const ev = eventLine.slice("event: ".length);
          const data = JSON.parse(dataLine.slice("data: ".length)) as {
            output?: string;
            chunk?: string;
            offset?: number;
            resumed?: boolean;
          };
          if (ev === "snapshot") {
            sawResumedTrue = data.resumed === true;
            assembled += data.output ?? "";
            lastOffset = data.offset ?? -1;
          } else if (ev === "chunk") {
            assembled += data.chunk ?? "";
            assert.ok((data.offset ?? 0) >= lastOffset);
            lastOffset = data.offset ?? lastOffset;
          } else if (ev === "done") {
            sawDone = true;
          }
        }
        return { assembled, sawResumedTrue, sawDone };
      };

      const finalJob = await fetchJson<{ output: string; status: string }>(
        baseUrl,
        `/api/jobs/${jobId}`,
      );
      assert.equal(finalJob.data.status, "succeeded");
      const qParsed = parseSsePayload(resumedQuery.raw);
      const hParsed = parseSsePayload(resumedHeader.raw);
      assert.equal(qParsed.sawResumedTrue, true);
      assert.equal(qParsed.sawDone, true);
      assert.equal(
        snapPayload.output + qParsed.assembled,
        finalJob.data.output,
      );
      assert.equal(hParsed.sawResumedTrue, true);
      assert.equal(hParsed.sawDone, true);
      assert.equal(
        snapPayload.output + hParsed.assembled,
        finalJob.data.output,
      );
    } finally {
      await fetchJson(baseUrl, "/api/packs/fixture-w7/mount", {
        method: "DELETE",
      });
    }
  });

  test("Wave 7 (#278 Group C/D/E): raw encoded traversal, mount validation, JobManager caps, deck validation, and LLM/Nakama error sanitization", async () => {
    // 1. Raw HTTP %2e. path traversal & malformed %zz URL rejection
    const rawGet = (rawPath: string) =>
      new Promise<{ status: number; body: string }>((resolve, reject) => {
        const parsed = new URL(baseUrl);
        const req = http.request(
          {
            hostname: parsed.hostname,
            port: parsed.port,
            method: "GET",
            path: rawPath,
            headers: { Host: parsed.host },
          },
          (res) => {
            let buf = "";
            res.on("data", (d: Buffer) => {
              buf += d.toString("utf8");
            });
            res.on("end", () =>
              resolve({ status: res.statusCode ?? 0, body: buf }),
            );
          },
        );
        req.on("error", reject);
        req.end();
      });

    const travRes = await rawGet(
      "/api/packs/fixture-core/art/%2e.%2fmanifest.json",
    );
    assert.ok(travRes.status >= 400 && travRes.status < 500);
    assert.equal(travRes.body.includes('"packId"'), false);

    const badPctRes = await rawGet("/api/packs/fixture-core%zz");
    assert.equal(badPctRes.status, 400);
    assert.match(badPctRes.body, /INVALID_PATH_ENCODING/);

    // 2. Mount rejects missing directory / missing manifest
    const mountMissing = await fetchJson<{ error: { code: string } }>(
      baseUrl,
      "/api/packs/mount",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: path.join(tmpRoot, "missing-dir") }),
      },
    );
    assert.equal(mountMissing.status, 400);

    // 3. JobManager unknown cancel
    const jm = new JobManager();
    assert.equal(jm.cancelJob("unknown-job-id"), null);

    // 4. validate-deck edge cases
    const badFormatDeck = await fetchJson<{ error: { code: string } }>(
      baseUrl,
      "/api/packs/fixture-core/validate-deck",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          formatId: "nonexistent-format",
          deck: { sections: { main: [] } },
        }),
      },
    );
    assert.ok(badFormatDeck.status === 404 || badFormatDeck.status === 422);

    const nonObjectDeck = await fetchJson<{ error: { code: string } }>(
      baseUrl,
      "/api/packs/fixture-core/validate-deck",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          formatId: "standard",
          deck: "not-an-object",
        }),
      },
    );
    assert.equal(nonObjectDeck.status, 422);

    // 5. LLM & Nakama error sanitization on upstream 500/502 with secret leak
    const secretToken = "sk-w7-secret-redact-9999";
    const errServer = http.createServer((_req, res) => {
      res.writeHead(502, { "Content-Type": "text/plain" });
      res.end(`upstream failed with token ${secretToken} and key=nk-key-w7`);
    });
    await new Promise<void>((r) => errServer.listen(0, "127.0.0.1", () => r()));
    try {
      const addr = errServer.address() as AddressInfo;
      const coreManifest = JSON.parse(
        fs.readFileSync(
          path.join(platformRoot, "packs", "fixture-core", "manifest.json"),
          "utf8",
        ),
      );
      await assert.rejects(
        generateCardRulesWithLlm({
          config: {
            provider: "openai-compatible",
            baseUrl: `http://127.0.0.1:${addr.port}/v1`,
            model: "gpt-test",
            apiKey: secretToken,
          },
          manifest: coreManifest,
          board: { layoutMode: "1v1", cardZones: [] },
          card: {
            cardId: "FX-001",
            setId: "FX",
            name: { en: "FX 001" },
            cardType: "unit",
            colors: ["red"],
            cost: 1,
            stats: { attack: 2, defense: 2 },
            traits: [],
            keywords: [],
            text: { en: "Draw 1" },
          },
        }),
        (err: unknown) => {
          assert.ok(err instanceof Error);
          assert.equal(err.message.includes(secretToken), false);
          assert.match(err.message, /\[REDACTED\]/);
          return true;
        },
      );

      await assert.rejects(
        callNakamaRpc(
          {
            httpUrl: `http://127.0.0.1:${addr.port}`,
            consoleUrl: `http://127.0.0.1:${addr.port}`,
            serverKey: "nk-key-w7",
          },
          "tcg_health",
        ),
        (err: unknown) => {
          assert.ok(err instanceof Error);
          assert.equal(err.message.includes("nk-key-w7"), false);
          assert.match(err.message, /\[REDACTED\]/);
          return true;
        },
      );
    } finally {
      errServer.closeAllConnections();
      await new Promise<void>((r) => errServer.close(() => r()));
    }
  });

  test("Wave 8 JobManager & SSE: MAX_CONCURRENT_JOBS=4 (429), 32KB+218KB rolling tail, monotonic offsets, and StringDecoder UTF-8 close flush", async (t) => {
    // 1. MAX_CONCURRENT_JOBS = 4 limit & recovery after job completion
    const jm = new JobManager();
    t.after(() => jm.shutdown());
    const sleepArgs = ["-e", "setTimeout(() => {}, 5000)"];
    const activeIds: string[] = [];
    for (let i = 0; i < 4; i++) {
      const rec = jm.startJob({
        cwd: process.cwd(),
        task: "hold",
        label: `hold-${i}`,
        executable: process.execPath,
        args: sleepArgs,
        timeoutMs: 10_000,
      });
      activeIds.push(rec.jobId);
    }
    assert.throws(
      () =>
        jm.startJob({
          cwd: process.cwd(),
          task: "hold",
          label: "hold-5",
          executable: process.execPath,
          args: sleepArgs,
          timeoutMs: 10_000,
        }),
      (err: unknown) =>
        err instanceof StudioError &&
        err.statusCode === 429 &&
        err.code === "JOB_CONCURRENCY_LIMIT",
    );
    jm.cancelJob(activeIds[0]!);
    const fifth = jm.startJob({
      cwd: process.cwd(),
      task: "quick",
      label: "quick-5",
      executable: process.execPath,
      args: ["-e", "process.exit(0)"],
      timeoutMs: 5_000,
    });
    assert.ok(fifth.jobId.startsWith("job_"));
    for (const id of activeIds.slice(1)) jm.cancelJob(id);

    // 2. 32 KB head + 218 KB rolling tail + monotonic offsets + StringDecoder UTF-8 flush
    const utf8Job = jm.startJob({
      cwd: process.cwd(),
      task: "utf8-flush",
      label: "utf8-flush",
      executable: process.execPath,
      args: [
        "-e",
        // Split 4-byte UTF-8 card glyph across chunks, then leave incomplete 2-byte prefix at EOF
        "process.stdout.write(Buffer.from([0xf0, 0x9f])); setTimeout(() => { process.stdout.write(Buffer.from([0x83, 0x8f])); process.stderr.write(Buffer.from([0xe6, 0xbc])); process.exit(0); }, 15);",
      ],
      timeoutMs: 5_000,
    });
    await new Promise<void>((resolve) => {
      jm.subscribe(utf8Job.jobId, (ev) => {
        if (ev.type === "done") resolve();
      });
    });
    const utf8Final = jm.getJob(utf8Job.jobId)!;
    assert.equal(utf8Final.status, "succeeded");
    assert.ok(utf8Final.output.includes("🃏"));
    assert.ok(utf8Final.output.includes("\uFFFD\n[exit 0]\n"));

    // 3. HTTP-level MAX_CONCURRENT_JOBS = 4 -> 429 JOB_CONCURRENCY_LIMIT & rolling tail SSE resume
    const hookDir = path.join(tmpRoot, "pack-w8-sse");
    createFixturePack(hookDir, { packId: "fixture-w8-sse" });
    const slowScript = path.join(hookDir, "slow-hook.mjs");
    fs.writeFileSync(
      slowScript,
      "setTimeout(() => { process.stdout.write('done'); }, 8000);\n",
    );
    const bigScript = path.join(hookDir, "big-hook.mjs");
    // Emit identifiable 32KB head, evicted middle, and 218KB rolling tail
    fs.writeFileSync(
      bigScript,
      [
        "const head = 'HEAD_START_' + 'H'.repeat(32768);",
        "const mid = 'EVICTED_MID_' + 'M'.repeat(40000);",
        "const tail = 'TAIL_MARKER_' + 'T'.repeat(210000) + '_TAIL_END';",
        "process.stdout.write(head + mid + tail);",
      ].join("\n"),
    );
    fs.writeFileSync(
      path.join(hookDir, "studio.config.json"),
      JSON.stringify({
        schema: "tcg-pack-studio-1",
        packId: "fixture-w8-sse",
        hooks: {
          fetch: { command: `node ${JSON.stringify(slowScript)}` },
          artExtract: { command: `node ${JSON.stringify(bigScript)}` },
        },
      }),
    );

    await fetchJson(baseUrl, "/api/packs/mount", {
      method: "POST",
      body: JSON.stringify({ path: hookDir }),
    });
    await fetchJson(baseUrl, "/api/packs/fixture-w8-sse/trust", {
      method: "POST",
      body: JSON.stringify({ trusted: true }),
    });
    const spawnedIds: string[] = [];
    try {
      for (let i = 0; i < 4; i++) {
        const res = await fetchJson<{ jobId: string }>(
          baseUrl,
          "/api/packs/fixture-w8-sse/hooks/fetch",
          { method: "POST" },
        );
        assert.equal(res.status, 202);
        spawnedIds.push(res.data.jobId);
      }
      const fifthHttp = await fetchJson<{ error: { code: string } }>(
        baseUrl,
        "/api/packs/fixture-w8-sse/hooks/fetch",
        { method: "POST" },
      );
      assert.equal(fifthHttp.status, 429);
      assert.equal(fifthHttp.data.error.code, "JOB_CONCURRENCY_LIMIT");

      // While fetch is running, PUT card/draft returns 409 REVISION_CONFLICT
      const blockedCard = await fetchJson<{ error: { code: string } }>(
        baseUrl,
        "/api/packs/fixture-w8-sse/cards/FX-001",
        {
          method: "PUT",
          body: JSON.stringify({ cost: 2 }),
        },
      );
      assert.equal(blockedCard.status, 409);
      assert.equal(blockedCard.data.error.code, "REVISION_CONFLICT");

      const blockedDraft = await fetchJson<{ error: { code: string } }>(
        baseUrl,
        "/api/packs/fixture-w8-sse/drafts/FX-001",
        {
          method: "PUT",
          body: JSON.stringify({ reviewNotes: "blocked during fetch" }),
        },
      );
      assert.equal(blockedDraft.status, 409);
      assert.equal(blockedDraft.data.error.code, "REVISION_CONFLICT");

      for (const id of spawnedIds) {
        await fetchJson(baseUrl, `/api/jobs/${id}/cancel`, { method: "POST" });
      }
      spawnedIds.length = 0;

      // Run rolling-tail job via art-extract hook and verify SSE resume within tail vs evicted middle
      const bigStart = await fetchJson<{ jobId: string }>(
        baseUrl,
        "/api/packs/fixture-w8-sse/hooks/art-extract",
        { method: "POST" },
      );
      assert.equal(bigStart.status, 202);
      const bigId = bigStart.data.jobId;
      let completedJob:
        | {
            status: string;
            output: string;
            outputOffset?: number;
            tailStartOffset?: number;
          }
        | undefined;
      for (let i = 0; i < 100; i++) {
        const poll = await fetchJson<{
          status: string;
          output: string;
          outputOffset?: number;
          tailStartOffset?: number;
        }>(baseUrl, `/api/jobs/${bigId}`);
        if (poll.data.status !== "running") {
          completedJob = poll.data;
          break;
        }
        await new Promise((r) => setTimeout(r, 25));
      }
      assert.ok(completedJob);
      assert.equal(completedJob.status, "succeeded");
      assert.ok(completedJob.output.includes("HEAD_START_"));
      assert.ok(completedJob.output.includes("\n[output truncated]\n"));
      assert.ok(completedJob.output.includes("TAIL_MARKER_"));
      assert.ok(completedJob.output.includes("_TAIL_END"));
      assert.equal(completedJob.output.includes("EVICTED_MID_"), false);
      assert.ok((completedJob.outputOffset ?? 0) > 280_000);
      assert.equal(
        completedJob.tailStartOffset,
        (completedJob.outputOffset ?? 0) - 218_000,
      );

      const readSseText = (streamPath: string) =>
        new Promise<string>((resolve, reject) => {
          const parsed = new URL(baseUrl);
          const req = http.get(
            {
              hostname: parsed.hostname,
              port: parsed.port,
              path: streamPath,
            },
            (res) => {
              let raw = "";
              res.on("data", (d: Buffer) => {
                raw += d.toString("utf8");
              });
              res.on("end", () => resolve(raw));
            },
          );
          req.on("error", reject);
        });
      const parseSnapshot = (raw: string) => {
        const m = raw.match(/event: snapshot\ndata: (.+)\n/);
        assert.ok(m);
        return JSON.parse(m[1]!) as {
          offset: number;
          resumed: boolean;
          output: string;
        };
      };

      // Resume inside retained rolling tail -> resumed: true with exact unread suffix
      const insideTailOffset = completedJob.outputOffset! - 64;
      const tailSnap = parseSnapshot(
        await readSseText(
          `/api/jobs/${bigId}/stream?offset=${insideTailOffset}`,
        ),
      );
      assert.equal(tailSnap.resumed, true);
      assert.equal(tailSnap.offset, completedJob.outputOffset);
      assert.equal(tailSnap.output.length, 64);
      assert.equal(
        tailSnap.output,
        completedJob.output.slice(completedJob.output.length - 64),
      );

      // Resume before tailStartOffset -> resumed: false with full retained snapshot
      const staleOffset = Math.max(1, completedJob.tailStartOffset! - 100);
      const staleSnap = parseSnapshot(
        await readSseText(`/api/jobs/${bigId}/stream?offset=${staleOffset}`),
      );
      assert.equal(staleSnap.resumed, false);
      assert.equal(staleSnap.offset, completedJob.outputOffset);
      assert.equal(staleSnap.output, completedJob.output);

      // Resume at head offset -> resumed: true with empty output
      const headSnap = parseSnapshot(
        await readSseText(
          `/api/jobs/${bigId}/stream?offset=${completedJob.outputOffset!}`,
        ),
      );
      assert.equal(headSnap.resumed, true);
      assert.equal(headSnap.output, "");
    } finally {
      for (const id of spawnedIds) {
        await fetchJson(baseUrl, `/api/jobs/${id}/cancel`, { method: "POST" });
      }
      await fetchJson(baseUrl, "/api/packs/fixture-w8-sse/mount", {
        method: "DELETE",
      });
    }
  });

  test("Wave 8 HTTP hardening: streaming GET /art & static files (lstatSync/Content-Length/ETag), 1MB vs 25MB caps, llm-generate bounds, and non-499 remap", async (t) => {
    // 1. Streaming GET /art with Content-Length & ETag + symlink rejection
    const artBytes = fs.readFileSync(
      path.join(godotAssetDir, "fixture-core", "SET01", "FX-001.png"),
    );
    const artRes = await new Promise<{
      status: number;
      headers: http.IncomingHttpHeaders;
      body: Buffer;
    }>((resolve, reject) => {
      http
        .get(`${baseUrl}/api/packs/fixture-core/art/FX-001`, (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (d: Buffer) => chunks.push(d));
          res.on("end", () =>
            resolve({
              status: res.statusCode ?? 0,
              headers: res.headers,
              body: Buffer.concat(chunks),
            }),
          );
        })
        .on("error", reject);
    });
    assert.equal(artRes.status, 200);
    assert.equal(artRes.headers["content-type"], "image/png");
    assert.equal(artRes.headers["content-length"], String(artBytes.length));
    assert.match(String(artRes.headers.etag ?? ""), /^"[0-9a-z]+-[0-9a-z]+"$/);
    assert.deepEqual(artRes.body, artBytes);

    const artSymlink = path.join(
      godotAssetDir,
      "fixture-core",
      "SET01",
      "FX-002.png",
    );
    try {
      fs.symlinkSync(
        path.join(godotAssetDir, "fixture-core", "SET01", "FX-001.png"),
        artSymlink,
      );
      const symArtRes = await fetchJson<{ error: { code: string } }>(
        baseUrl,
        "/api/packs/fixture-core/art/FX-002",
      );
      assert.equal(symArtRes.status, 404);
      assert.equal(symArtRes.data.error.code, "ART_NOT_FOUND");
    } finally {
      fs.rmSync(artSymlink, { force: true });
    }

    // 2. Static file serving with lstatSync non-symlink guard, Content-Length, ETag & SPA fallback
    const staticDist = path.join(tmpRoot, "w8-web-dist");
    fs.mkdirSync(path.join(staticDist, "assets"), { recursive: true });
    const indexHtml = "<!doctype html><html><body>Studio</body></html>";
    const assetJs = "console.log('wave8');";
    const secretFile = path.join(tmpRoot, "outside-secret.txt");
    fs.writeFileSync(path.join(staticDist, "index.html"), indexHtml);
    fs.writeFileSync(path.join(staticDist, "assets", "app.js"), assetJs);
    fs.writeFileSync(secretFile, "DO_NOT_SERVE");
    fs.symlinkSync(secretFile, path.join(staticDist, "assets", "escape.js"));

    const staticApp = createStudioApp({
      platformRoot,
      externalPacksRoot: externalRoot,
      settingsFile: path.join(tmpRoot, ".studio.static.json"),
      webDistDir: staticDist,
    });
    const staticStarted = await staticApp.start(0, "127.0.0.1");
    t.after(async () => {
      await staticApp.close();
    });

    const getRaw = (targetUrl: string) =>
      new Promise<{
        status: number;
        headers: http.IncomingHttpHeaders;
        text: string;
      }>((resolve, reject) => {
        http
          .get(targetUrl, (res) => {
            let text = "";
            res.on("data", (d: Buffer) => {
              text += d.toString("utf8");
            });
            res.on("end", () =>
              resolve({
                status: res.statusCode ?? 0,
                headers: res.headers,
                text,
              }),
            );
          })
          .on("error", reject);
      });

    const jsRes = await getRaw(`${staticStarted.url}/assets/app.js`);
    assert.equal(jsRes.status, 200);
    assert.equal(jsRes.text, assetJs);
    assert.equal(
      jsRes.headers["content-length"],
      String(Buffer.byteLength(assetJs)),
    );
    assert.match(String(jsRes.headers.etag ?? ""), /^"[0-9a-z]+-[0-9a-z]+"$/);

    // Escaping symlink falls back or returns 404 without leaking outside-secret.txt
    const escapeRes = await getRaw(`${staticStarted.url}/assets/escape.js`);
    assert.equal(escapeRes.text.includes("DO_NOT_SERVE"), false);
    assert.ok(escapeRes.status === 404 || escapeRes.status === 200);

    // SPA history fallback serves index.html with Content-Length & ETag
    const spaRes = await getRaw(`${staticStarted.url}/packs/fixture-core`);
    assert.equal(spaRes.status, 200);
    assert.equal(spaRes.text, indexHtml);
    assert.equal(
      spaRes.headers["content-length"],
      String(Buffer.byteLength(indexHtml)),
    );

    // 3. 1 MB default JSON body limit vs 25 MB upload cap
    const over1Mb = JSON.stringify({
      reviewNotes: "x".repeat(1024 * 1024 + 128),
    });
    const overDefault = await fetchJson<{
      error: { code: string; message: string };
    }>(baseUrl, "/api/packs/fixture-core/drafts/FX-001", {
      method: "PUT",
      body: over1Mb,
    });
    assert.equal(overDefault.status, 413);
    assert.equal(overDefault.data.error.code, "PAYLOAD_TOO_LARGE");
    assert.match(overDefault.data.error.message, /1 MB/);

    const upload1_5Mb = JSON.stringify({
      filename: "wave8-large-inbox.txt",
      contentText: "A".repeat(Math.floor(1.5 * 1024 * 1024)),
    });
    const uploadOk = await fetchJson<{ scan: InboxScanResult }>(
      baseUrl,
      "/api/packs/fixture-core/inbox/upload",
      {
        method: "POST",
        body: upload1_5Mb,
      },
    );
    assert.equal(uploadOk.status, 201);
    assert.ok(
      uploadOk.data.scan.files.some((f) => f.name === "wave8-large-inbox.txt"),
    );

    const over25Mb = JSON.stringify({
      filename: "wave8-too-large.txt",
      contentText: "B".repeat(25 * 1024 * 1024 + 512),
    });
    const overUpload = await fetchJson<{
      error: { code: string; message: string };
    }>(baseUrl, "/api/packs/fixture-core/inbox/upload", {
      method: "POST",
      body: over25Mb,
    });
    assert.equal(overUpload.status, 413);
    assert.equal(overUpload.data.error.code, "PAYLOAD_TOO_LARGE");
    assert.match(overUpload.data.error.message, /25 MB/);

    // 4. llm-generate request bounds (1..50 cardIds, <= 4000 instructions)
    const emptyCards = await fetchJson<{ error: { code: string } }>(
      baseUrl,
      "/api/packs/fixture-core/authoring/llm-generate",
      {
        method: "POST",
        body: JSON.stringify({ cardIds: [] }),
      },
    );
    assert.equal(emptyCards.status, 422);
    assert.equal(emptyCards.data.error.code, "VALIDATION_ERROR");

    const tooManyCards = await fetchJson<{ error: { code: string } }>(
      baseUrl,
      "/api/packs/fixture-core/authoring/llm-generate",
      {
        method: "POST",
        body: JSON.stringify({
          cardIds: Array.from({ length: 51 }, (_, i) => `C-${i}`),
        }),
      },
    );
    assert.equal(tooManyCards.status, 422);
    assert.equal(tooManyCards.data.error.code, "VALIDATION_ERROR");

    const longInstructions = await fetchJson<{ error: { code: string } }>(
      baseUrl,
      "/api/packs/fixture-core/authoring/llm-generate",
      {
        method: "POST",
        body: JSON.stringify({
          cardIds: ["FX-001"],
          instructions: "z".repeat(4001),
        }),
      },
    );
    assert.equal(longInstructions.status, 422);
    assert.equal(longInstructions.data.error.code, "VALIDATION_ERROR");
  });

  test("Wave 8 authoring & catalog caches: loadAuthoringStoreReadOnly, 32-bucket B3b cache, in-place CatalogIndexEntry patch, packMutex read safety, and 79-code StudioErrorCode", async (t) => {
    const { pack, registry, dir } = isolatedPack(t);

    // 1. Seed > 500 cards & drafts to exercise the 32-bucket B3b cache path
    const manyCards = Array.from({ length: 520 }, (_, i) => ({
      cardId: `BK-${String(i).padStart(4, "0")}`,
      setId: "SET01",
      name: { en: `Bucket Card ${i}` },
      cardType: i % 2 === 0 ? "unit" : "spell",
      colors: [i % 2 === 0 ? "amber" : "cobalt"],
      cost: (i % 5) + 1,
      stats: { attack: 2, defense: 2 },
      traits: ["Clockwork"],
      keywords: [],
      text: { en: `Ability ${i}` },
    }));
    fs.writeFileSync(
      path.join(dir, "cards", "set-a.json"),
      JSON.stringify(manyCards),
    );
    fs.mkdirSync(path.join(dir, "authoring"), { recursive: true });
    const initialDrafts: Record<string, AuthoringCardDraft> = {};
    for (const c of manyCards) {
      initialDrafts[c.cardId] = {
        cardId: c.cardId,
        setId: c.setId,
        sourceDigest: computeFastDigest(c),
        status: "draft",
        engineMode: "declarative",
        declarativeSpec: { trigger: "onPlay" },
        scriptSnippet: "",
        unparsedClauses: [],
        manualOverrides: { lockedFields: [] },
        pendingProposals: [],
      };
    }
    fs.writeFileSync(
      path.join(dir, "authoring", "drafts.json"),
      JSON.stringify({
        schema: "tcg-authoring-drafts-1",
        packId: pack.packId,
        updatedAt: new Date().toISOString(),
        revision: 1,
        drafts: initialDrafts,
      }),
    );

    // loadAuthoringStoreReadOnly shares cached reference; loadAuthoringStore returns isolated drafts map
    const ro1 = loadAuthoringStoreReadOnly(pack);
    const ro2 = loadAuthoringStoreReadOnly(pack);
    assert.equal(ro1, ro2);
    const rw = loadAuthoringStore(pack);
    assert.notEqual(rw.drafts, ro1.drafts);

    // Failed importAgentBatch must NOT mutate cached read-only store in memory
    await assert.rejects(
      importAgentBatch(pack, {
        items: [
          {
            cardId: "BK-0001",
            status: "needs_review",
            notes: "should roll back",
          },
          {
            cardId: "BK-0002",
            status: "invalid-status" as AuthoringCardDraft["status"],
          },
        ],
      }),
      { statusCode: 422, code: "VALIDATION_ERROR" },
    );
    assert.equal(
      loadAuthoringStoreReadOnly(pack).drafts["BK-0001"]?.status,
      "draft",
    );

    // Multiple upserts populate & reuse 32-bucket cache cleanly across reloads
    await upsertCardDraft(pack, "BK-0010", {
      reviewNotes: "bucket-pass-1",
    });
    assert.equal(loadAuthoringStoreReadOnly(pack).revision, 2);
    await upsertCardDraft(pack, "BK-0010", {
      reviewNotes: "bucket-pass-2",
    });
    assert.equal(loadAuthoringStoreReadOnly(pack).revision, 3);
    await upsertCardDraft(pack, "BK-0519", {
      status: "verified",
      reviewNotes: "bucket-tail",
    });
    assert.equal(loadAuthoringStoreReadOnly(pack).revision, 4);
    const diskStore = JSON.parse(
      fs.readFileSync(path.join(dir, "authoring", "drafts.json"), "utf8"),
    ) as { revision: number; drafts: Record<string, AuthoringCardDraft> };
    assert.equal(diskStore.revision, 4);
    assert.equal(Object.keys(diskStore.drafts).length, 520);
    assert.equal(diskStore.drafts["BK-0010"]?.reviewNotes, "bucket-pass-2");
    assert.equal(diskStore.drafts["BK-0519"]?.status, "verified");

    // 2. In-place CatalogIndexEntry patch on updatePackCard updates search, facets & catalog
    const manifest = readPackManifest(pack);
    const detailBefore = getPackDetail(pack, registry);
    assert.equal(detailBefore.colors.includes("emerald"), false);
    assert.equal(detailBefore.cardTypes.includes("artifact"), false);
    assert.equal(filterPackCardLazyEntries(pack, { q: "hypernova" }).length, 0);
    const deckBefore = validateDeckForPack(pack, "std-1v1", {
      sections: { main: ["BK-0042", "BK-0042", "BK-0001", "BK-0001"] },
    });
    assert.equal(deckBefore.legal, true);

    await updatePackCard(pack, "BK-0042", {
      name: { en: "Hypernova Sentinel" },
      cardType: "artifact",
      colors: ["emerald"],
      cost: 9,
    });

    const foundUpdated = findPackCardMetadata(pack, manifest, "BK-0042");
    assert.equal(foundUpdated?.name.en, "Hypernova Sentinel");
    assert.equal(foundUpdated?.cardType, "artifact");
    assert.deepEqual(foundUpdated?.colors, ["emerald"]);
    assert.equal(foundUpdated?.cost, 9);

    const searchHits = filterPackCardLazyEntries(pack, {
      q: "hypernova",
      cardType: "artifact",
      color: "emerald",
    });
    assert.equal(searchHits.length, 1);
    assert.equal(searchHits[0]?.card.cardId, "BK-0042");

    const deckAfter = validateDeckForPack(pack, "std-1v1", {
      sections: { main: ["BK-0042", "BK-0042", "BK-0001", "BK-0001"] },
    });
    assert.equal(deckAfter.legal, false);

    const detailAfter = getPackDetail(pack, registry);
    assert.equal(detailAfter.colors.includes("emerald"), true);
    assert.equal(detailAfter.cardTypes.includes("artifact"), true);

    // 3. packMutex serialization + concurrent read consistency
    await Promise.all([
      upsertCardDraft(pack, "BK-0100", { reviewNotes: "concurrent-a" }),
      upsertCardDraft(pack, "BK-0101", { reviewNotes: "concurrent-b" }),
      Promise.resolve().then(() => getDraftCardViewsPaged(pack, { limit: 10 })),
      Promise.resolve().then(() => getPackDetail(pack, registry)),
    ]);
    const afterConcurrent = loadAuthoringStoreReadOnly(pack);
    assert.equal(afterConcurrent.revision, 6);
    assert.equal(
      afterConcurrent.drafts["BK-0100"]?.reviewNotes,
      "concurrent-a",
    );
    assert.equal(
      afterConcurrent.drafts["BK-0101"]?.reviewNotes,
      "concurrent-b",
    );

    // 4. StudioErrorCode union completeness (>= 75 codes; current union has 80)
    const typesSource = fs.readFileSync(
      path.resolve(
        path.dirname(new URL(import.meta.url).pathname),
        "../server/studio-types.ts",
      ),
      "utf8",
    );
    const unionMatch = typesSource.match(
      /export type StudioErrorCode =\n([\s\S]*?);/,
    );
    assert.ok(unionMatch);
    const codes: string[] = unionMatch[1]!.match(/"([A-Z0-9_]+)"/g) ?? [];
    assert.ok(codes.length >= 75);
    const requiredCodes: StudioErrorCode[] = [
      "ART_NOT_FOUND",
      "JOB_CONCURRENCY_LIMIT",
      "LLM_ABORTED",
      "PAYLOAD_TOO_LARGE",
      "READ_ONLY_PACK",
      "REQUEST_ABORTED",
      "REVISION_CONFLICT",
      "VALIDATION_ERROR",
    ];
    for (const code of requiredCodes) {
      assert.ok(codes.includes(`"${code}"`), `Missing StudioErrorCode ${code}`);
    }
  });

  test("Wave 9 containerized Studio: STUDIO_BIND_HOST, STUDIO_ALLOWED_HOSTS/ORIGINS, STUDIO_* registry overrides, and STUDIO_NAKAMA_FROM_ENV", async (t) => {
    const rawHttpRequest = (
      targetUrl: string,
      options: {
        method?: string;
        path?: string;
        headers?: Record<string, string | string[]>;
        body?: string;
      } = {},
    ) =>
      new Promise<{ status: number; data: Record<string, unknown> }>(
        (resolve, reject) => {
          const parsed = new URL(targetUrl);
          const req = http.request(
            {
              hostname: parsed.hostname,
              port: Number(parsed.port),
              method: options.method ?? "GET",
              path: options.path ?? "/api/health",
              headers: options.headers,
            },
            (res) => {
              let raw = "";
              res.on("data", (d: Buffer) => {
                raw += d.toString("utf8");
              });
              res.on("end", () => {
                resolve({
                  status: res.statusCode ?? 0,
                  data: (raw ? JSON.parse(raw) : {}) as Record<string, unknown>,
                });
              });
            },
          );
          req.on("error", reject);
          if (options.body !== undefined) req.write(options.body);
          req.end();
        },
      );

    // 1. Invalid allowlist config fails closed at startup without echoing raw env
    for (const badHosts of ["*", "bad host", "https://example.com"]) {
      assert.throws(
        () =>
          createStudioApp({
            platformRoot,
            externalPacksRoot: externalRoot,
            settingsFile: path.join(tmpRoot, ".studio.bad-hosts.json"),
            allowedHosts: [badHosts],
          }),
        { statusCode: 500, code: "INVALID_STUDIO_CONFIG" },
      );
    }
    for (const badOrigins of [
      "*",
      "not-a-url",
      "https://example.com/subpath",
      "ftp://example.com",
    ]) {
      assert.throws(
        () =>
          createStudioApp({
            platformRoot,
            externalPacksRoot: externalRoot,
            settingsFile: path.join(tmpRoot, ".studio.bad-origins.json"),
            allowedOrigins: [badOrigins],
          }),
        { statusCode: 500, code: "INVALID_STUDIO_CONFIG" },
      );
    }

    // 2. STUDIO_ALLOWED_HOSTS, STUDIO_ALLOWED_ORIGINS & STUDIO_BIND_HOST
    const envKeys = [
      "STUDIO_BIND_HOST",
      "STUDIO_ALLOWED_HOSTS",
      "STUDIO_ALLOWED_ORIGINS",
      "STUDIO_SETTINGS_FILE",
      "STUDIO_PLATFORM_ROOT",
      "STUDIO_EXTERNAL_PACKS_ROOT",
      "STUDIO_GODOT_ASSET_DIR",
      "STUDIO_NAKAMA_FROM_ENV",
      "NAKAMA_HTTP_URL",
      "NAKAMA_CONSOLE_URL",
      "NAKAMA_SERVER_KEY",
    ] as const;
    const prevEnv: Record<string, string | undefined> = {};
    for (const key of envKeys) prevEnv[key] = process.env[key];
    t.after(() => {
      for (const key of envKeys) {
        if (prevEnv[key] === undefined) delete process.env[key];
        else process.env[key] = prevEnv[key];
      }
    });

    const envPlatformRoot = path.join(tmpRoot, "env-platform");
    const envExternalRoot = path.join(tmpRoot, "env-external");
    const envSettingsFile = path.join(tmpRoot, "env-data", "studio.json");
    const envAssetDir = path.join(tmpRoot, "env-assets");
    fs.mkdirSync(path.join(envPlatformRoot, "packs"), { recursive: true });
    fs.mkdirSync(envExternalRoot, { recursive: true });
    createFixturePack(path.join(envPlatformRoot, "packs", "env-builtin"), {
      packId: "env-builtin",
    });
    createFixturePack(path.join(envExternalRoot, "env-ext"), {
      packId: "env-ext",
    });

    // Seed stale persisted Nakama config to verify STUDIO_NAKAMA_FROM_ENV overrides it
    fs.mkdirSync(path.dirname(envSettingsFile), { recursive: true });
    fs.writeFileSync(
      envSettingsFile,
      JSON.stringify({
        nakama: {
          httpUrl: "http://127.0.0.1:9",
          consoleUrl: "http://127.0.0.1:9",
          serverKey: "stale-persisted-key",
        },
      }),
    );

    // Mock Nakama server for env-wired status check
    const mockNk = http.createServer((req, res) => {
      req.resume();
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (url.pathname === "/v2/account/authenticate/device") {
        assert.equal(
          req.headers.authorization,
          `Basic ${Buffer.from("env-nas-key-123:").toString("base64")}`,
        );
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ token: "tok-env-ok" }));
        return;
      }
      if (url.pathname === "/v2/rpc/tcg_health") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            payload: JSON.stringify({
              ok: true,
              value: {
                service: "tcg-nakama",
                protocolVersion: "tcg-platform-v1",
                packCount: 1,
                packs: ["env-builtin@0.1.0"],
              },
            }),
          }),
        );
        return;
      }
      if (url.pathname === "/v2/rpc/tcg_metrics") {
        res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("# TYPE tcg_up gauge\ntcg_up 1\n");
        return;
      }
      if (url.pathname === "/v2/rpc/tcg_list_packs") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            payload: JSON.stringify({
              ok: true,
              value: { packs: [] },
            }),
          }),
        );
        return;
      }
      res.writeHead(404);
      res.end("{}");
    });
    await new Promise<void>((r) => mockNk.listen(0, "127.0.0.1", r));
    t.after(async () => {
      mockNk.closeAllConnections();
      await new Promise<void>((r) => mockNk.close(() => r()));
    });
    const nkPort = (mockNk.address() as AddressInfo).port;

    process.env.STUDIO_BIND_HOST = "127.0.0.1";
    process.env.STUDIO_ALLOWED_HOSTS =
      " , Example.COM , pinned80.example:80 , pinned8443.example:8443 , [::1] , ";
    process.env.STUDIO_ALLOWED_ORIGINS =
      " , https://Example.COM/ , http://127.0.0.1.example:4173 , ";
    process.env.STUDIO_SETTINGS_FILE = envSettingsFile;
    process.env.STUDIO_PLATFORM_ROOT = envPlatformRoot;
    process.env.STUDIO_EXTERNAL_PACKS_ROOT = envExternalRoot;
    process.env.STUDIO_GODOT_ASSET_DIR = envAssetDir;
    process.env.STUDIO_NAKAMA_FROM_ENV = "1";
    process.env.NAKAMA_HTTP_URL = `http://127.0.0.1:${nkPort}`;
    process.env.NAKAMA_CONSOLE_URL = "http://127.0.0.1:7351";
    process.env.NAKAMA_SERVER_KEY = "env-nas-key-123";

    const envApp = createStudioApp();
    const envStarted = await envApp.start(0);
    t.after(async () => {
      await envApp.close();
    });
    assert.equal(envStarted.host, "127.0.0.1");
    assert.equal(envApp.registry.platformRoot, path.resolve(envPlatformRoot));
    assert.equal(envApp.registry.settingsFile, path.resolve(envSettingsFile));

    // STUDIO_EXTERNAL_PACKS_ROOT="none" disables external scanning while "" keeps default
    process.env.STUDIO_EXTERNAL_PACKS_ROOT = "none";
    const noExtReg = new WorkspaceRegistry();
    assert.equal(noExtReg.externalPacksRoot, null);
    process.env.STUDIO_EXTERNAL_PACKS_ROOT = "";
    const defaultExtReg = new WorkspaceRegistry();
    assert.notEqual(defaultExtReg.externalPacksRoot, null);

    // Allowed Hosts matrix
    for (const okHost of [
      "example.com",
      "EXAMPLE.COM:9999",
      "pinned80.example",
      "pinned80.example:80",
      "pinned8443.example:8443",
      `[::1]:${envStarted.port}`,
      `[::1]`,
    ]) {
      const r = await rawHttpRequest(envStarted.url, {
        headers: { Host: okHost },
      });
      assert.equal(r.status, 200, `Expected Host '${okHost}' to be accepted`);
    }
    for (const badHost of [
      "unlisted.example.com",
      "pinned8443.example:9000",
      "localhost:1",
    ]) {
      const r = await rawHttpRequest(envStarted.url, {
        headers: { Host: badHost },
      });
      assert.equal(r.status, 403, `Expected Host '${badHost}' to be rejected`);
      assert.equal(
        (r.data.error as { code?: string } | undefined)?.code,
        "INVALID_HOST",
      );
    }

    // Allowed Origins matrix (including normalized trailing slash & case)
    const okOriginRes = await rawHttpRequest(envStarted.url, {
      method: "PUT",
      path: "/api/settings",
      headers: {
        Host: "example.com",
        Origin: "https://example.com",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({}),
    });
    assert.equal(okOriginRes.status, 200);
    assert.equal(
      (okOriginRes.data as { godotAssetDir?: string }).godotAssetDir,
      path.resolve(envAssetDir),
    );
    assert.equal(
      (
        okOriginRes.data as {
          nakama?: { hasServerKey?: boolean; serverKey?: string };
        }
      ).nakama?.hasServerKey,
      true,
    );
    assert.equal(
      "serverKey" in
        ((okOriginRes.data as { nakama?: Record<string, unknown> }).nakama ??
          {}),
      false,
    );

    for (const badOrigin of ["https://evil.example", "null"]) {
      const r = await rawHttpRequest(envStarted.url, {
        method: "PUT",
        path: "/api/settings",
        headers: {
          Host: "example.com",
          Origin: badOrigin,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({}),
      });
      assert.equal(r.status, 403);
      assert.equal(
        (r.data.error as { code?: string } | undefined)?.code,
        "CSRF_ORIGIN_REJECTED",
      );
    }

    // Verify STUDIO_NAKAMA_FROM_ENV hits the env Nakama server instead of stale persisted 127.0.0.1:9
    const nkStatus = await rawHttpRequest(envStarted.url, {
      path: "/api/nakama/status",
      headers: { Host: "example.com" },
    });
    assert.equal(nkStatus.status, 200);
    assert.equal(nkStatus.data.online, true);
    assert.equal("serverKey" in nkStatus.data, false);
  });

  test("Wave 9 READ_ONLY_PACK & container DoctorReport.runtime: EROFS/EACCES mapping, chmod 0555 enforcement, and slim runtime degradation", async (t) => {
    // 1. Direct guard checks for EROFS / EACCES / EPERM vs unrelated ENOENT
    for (const code of ["EROFS", "EACCES", "EPERM"] as const) {
      assert.throws(
        () =>
          withReadOnlyPackGuard("ro-unit", () => {
            const err = new Error("read-only") as NodeJS.ErrnoException;
            err.code = code;
            throw err;
          }),
        { statusCode: 403, code: "READ_ONLY_PACK" },
      );
      await assert.rejects(
        withReadOnlyPackGuardAsync("ro-unit", async () => {
          const err = new Error("read-only") as NodeJS.ErrnoException;
          err.code = code;
          throw err;
        }),
        { statusCode: 403, code: "READ_ONLY_PACK" },
      );
    }
    assert.throws(
      () =>
        withReadOnlyPackGuard("ro-unit", () => {
          const err = new Error("missing") as NodeJS.ErrnoException;
          err.code = "ENOENT";
          throw err;
        }),
      { code: "ENOENT" },
    );

    // 2. Container-mode DoctorReport.runtime when platformRoot lacks package.json
    const containerRoot = path.join(tmpRoot, "container-platform");
    fs.mkdirSync(path.join(containerRoot, "packs"), { recursive: true });
    createFixturePack(path.join(containerRoot, "packs", "container-demo"), {
      packId: "container-demo",
      withStudioConfig: true,
    });
    const containerApp = createStudioApp({
      platformRoot: containerRoot,
      externalPacksRoot: null,
      settingsFile: path.join(tmpRoot, "container-settings.json"),
    });
    const containerStarted = await containerApp.start(0, "127.0.0.1");
    t.after(async () => {
      await containerApp.close();
    });

    const containerDoc = await fetchJson<DoctorReport>(
      containerStarted.url,
      "/api/doctor",
    );
    assert.equal(containerDoc.status, 200);
    assert.equal(containerDoc.data.runtime?.mode, "container");
    assert.equal(containerDoc.data.runtime?.hasPackageJson, false);
    assert.equal(containerDoc.data.runtime?.writableSettings, true);
    const npmItem = containerDoc.data.checks.find((c) => c.id === "npm");
    assert.ok(npmItem);
    assert.notEqual(npmItem.status, "error");
    const dockerItem = containerDoc.data.checks.find((c) => c.id === "docker");
    if (dockerItem && dockerItem.value === "Skipped (container mode)") {
      assert.equal(dockerItem.status, "ok");
    }
    const godotItem = containerDoc.data.checks.find((c) => c.id === "godot");
    if (godotItem && godotItem.value === "Skipped (container mode)") {
      assert.equal(godotItem.status, "ok");
    }

    const blockedTask = await fetchJson<{ error: { code: string } }>(
      containerStarted.url,
      "/api/doctor/run",
      {
        method: "POST",
        body: JSON.stringify({ task: "ci:fast" }),
      },
    );
    assert.equal(blockedTask.status, 409);
    assert.equal(blockedTask.data.error.code, "HOOK_UNCONFIGURED");

    // 3. HTTP READ_ONLY_PACK integration test (skip chmod DAC check only when running as root UID 0)
    if (process.geteuid?.() !== 0) {
      const roPackDir = path.join(tmpRoot, "ro-mounted-pack");
      createFixturePack(roPackDir, {
        packId: "fixture-ro",
        withStudioConfig: true,
      });
      fs.mkdirSync(path.join(roPackDir, "authoring"), { recursive: true });
      fs.mkdirSync(path.join(roPackDir, "inbox"), { recursive: true });
      fs.writeFileSync(
        path.join(roPackDir, "authoring", "drafts.json"),
        JSON.stringify({
          schema: "tcg-authoring-drafts-1",
          packId: "fixture-ro",
          updatedAt: new Date().toISOString(),
          revision: 1,
          drafts: {
            "FX-001": {
              cardId: "FX-001",
              setId: "SET01",
              sourceDigest: "seed",
              status: "verified",
              engineMode: "declarative",
              declarativeSpec: { trigger: "onPlay" },
              scriptSnippet: "",
              unparsedClauses: [],
              manualOverrides: { lockedFields: [] },
              pendingProposals: [],
            },
          },
        }),
      );

      const mountRo = await fetchJson<{ summary: PackSummary }>(
        baseUrl,
        "/api/packs/mount",
        {
          method: "POST",
          body: JSON.stringify({ path: roPackDir }),
        },
      );
      assert.equal(mountRo.status, 201);
      await fetchJson(baseUrl, "/api/packs/fixture-ro/trust", {
        method: "POST",
        body: JSON.stringify({ trusted: true }),
      });

      const roDirs = [
        path.join(roPackDir, "cards"),
        path.join(roPackDir, "authoring"),
        path.join(roPackDir, "inbox"),
        path.join(roPackDir, "src"),
        roPackDir,
      ];
      t.after(async () => {
        for (const d of [...roDirs].reverse()) {
          if (fs.existsSync(d)) fs.chmodSync(d, 0o755);
        }
        await fetchJson(baseUrl, "/api/packs/fixture-ro/mount", {
          method: "DELETE",
        });
      });

      for (const d of roDirs) fs.chmodSync(d, 0o555);
      for (const f of [
        path.join(roPackDir, "manifest.json"),
        path.join(roPackDir, "board.json"),
        path.join(roPackDir, "cards", "set-a.json"),
        path.join(roPackDir, "authoring", "drafts.json"),
      ]) {
        fs.chmodSync(f, 0o444);
      }

      const packsList = await fetchJson<{ packs: PackSummary[] }>(
        baseUrl,
        "/api/packs",
      );
      const roSummary = packsList.data.packs.find(
        (p) => p.packId === "fixture-ro",
      );
      assert.equal(roSummary?.writable, false);

      const docReport = await fetchJson<DoctorReport>(baseUrl, "/api/doctor");
      assert.ok((docReport.data.runtime?.readOnlyPacksCount ?? 0) >= 1);
      assert.equal(
        docReport.data.packs.find((p) => p.packId === "fixture-ro")?.writable,
        false,
      );

      // Read-only routes remain functional
      const deckCheck = await fetchJson<{ legal: boolean }>(
        baseUrl,
        "/api/packs/fixture-ro/validate-deck",
        {
          method: "POST",
          body: JSON.stringify({
            formatId: "std-1v1",
            deck: {
              sections: { main: ["FX-001", "FX-001", "FX-002", "FX-002"] },
            },
          }),
        },
      );
      assert.equal(deckCheck.status, 200);
      assert.equal(deckCheck.data.legal, true);

      const auditRes = await fetchJson<{ packId: string }>(
        baseUrl,
        "/api/packs/fixture-ro/audit",
      );
      assert.equal(auditRes.status, 200);

      // Mutating routes fail cleanly with 403 READ_ONLY_PACK
      const mutatingChecks: Array<{
        method: string;
        route: string;
        body: Record<string, unknown>;
      }> = [
        {
          method: "PUT",
          route: "/api/packs/fixture-ro/manifest",
          body: { packVersion: "0.2.0" },
        },
        {
          method: "PUT",
          route: "/api/packs/fixture-ro/board",
          body: {
            layoutMode: "1v1",
            cardZones: [
              {
                zoneId: "hand",
                label: { en: "Hand" },
                owner: "seat",
                visibility: "owner_only",
                kind: "fan",
                anchor: "hand",
              },
            ],
          },
        },
        {
          method: "PUT",
          route: "/api/packs/fixture-ro/cards/FX-001",
          body: { cost: 3 },
        },
        {
          method: "PUT",
          route: "/api/packs/fixture-ro/drafts/FX-001",
          body: { reviewNotes: "ro-blocked" },
        },
        {
          method: "POST",
          route: "/api/packs/fixture-ro/inbox/upload",
          body: { filename: "ro.txt", contentText: "hello" },
        },
        {
          method: "POST",
          route: "/api/packs/fixture-ro/authoring/compile",
          body: {},
        },
        {
          method: "POST",
          route: "/api/packs/fixture-ro/authoring/emit",
          body: { force: true },
        },
        {
          method: "POST",
          route: "/api/packs/fixture-ro/authoring/agent-batch/export",
          body: {},
        },
        {
          method: "POST",
          route: "/api/packs/fixture-ro/authoring/llm-generate",
          body: { cardIds: ["FX-001"], dryRun: false },
        },
        {
          method: "POST",
          route: "/api/packs/fixture-ro/hooks/fetch",
          body: {},
        },
        {
          method: "POST",
          route: "/api/doctor/run",
          body: { task: "pack:build", packId: "fixture-ro" },
        },
      ];
      for (const check of mutatingChecks) {
        const res = await fetchJson<{ error: { code: string } }>(
          baseUrl,
          check.route,
          {
            method: check.method,
            body: JSON.stringify(check.body),
          },
        );
        assert.equal(
          res.status,
          403,
          `Expected 403 for ${check.method} ${check.route}, got ${res.status}`,
        );
        assert.equal(res.data.error.code, "READ_ONLY_PACK");
      }

      // Restore 0o755 / 0o644 on files before t.after
      for (const f of [
        path.join(roPackDir, "manifest.json"),
        path.join(roPackDir, "board.json"),
        path.join(roPackDir, "cards", "set-a.json"),
        path.join(roPackDir, "authoring", "drafts.json"),
      ]) {
        fs.chmodSync(f, 0o644);
      }
    }
  });

  test("Wave 10 HTTP gzip, 304 Not Modified ETag, IPv6/port/origin & path hardening", async (t) => {
    const gzPackDir = path.join(tmpRoot, "w10-gz-pack");
    const manyCards = Array.from({ length: 80 }, (_, idx) => ({
      cardId: `GZ-${String(idx + 1).padStart(3, "0")}`,
      setId: "SET01",
      cardType: "unit",
      colors: ["red"],
      cost: 2,
      name: { en: `Compression Unit ${idx + 1}` },
      text: { en: `Effect text payload padding number ${idx + 1} for gzip.` },
      stats: { attack: 2000, hp: 2000 },
      traits: ["Wave10"],
      keywords: ["Rush"],
      extra: {},
    }));
    fs.mkdirSync(path.join(gzPackDir, "cards"), { recursive: true });
    fs.writeFileSync(
      path.join(gzPackDir, "manifest.json"),
      JSON.stringify(
        {
          schema: "tcg-pack-manifest-1",
          packId: "fixture-gz",
          packVersion: "0.1.0",
          engineCompat: {
            protocolVersion: "tcg-platform-v1",
            minSdkVersion: "1.0.0",
          },
          name: { en: "Compression Fixture" },
          description: { en: "Compression fixture pack" },
          locales: ["en"],
          defaultLocale: "en",
          cardFiles: ["cards/set-a.json"],
          boardFile: "board.json",
          rulesEntry: "src/index.ts",
          formats: [
            {
              formatId: "std-1v1",
              name: { en: "Std" },
              seatCount: 2,
              turnSchedule: "alternating_seat",
              roomKind: "single_table",
              params: { startingShields: 4 },
              deckRules: {
                sections: [
                  {
                    sectionId: "main",
                    label: { en: "Main" },
                    minCards: 1,
                    maxCards: 60,
                    maxCopiesPerCard: 4,
                  },
                ],
                banlist: [],
              },
              presets: [],
            },
          ],
          presets: [],
        },
        null,
        2,
      ),
    );
    fs.writeFileSync(
      path.join(gzPackDir, "board.json"),
      JSON.stringify({
        layoutMode: "1v1",
        cardZones: [
          {
            zoneId: "hand",
            label: { en: "Hand" },
            owner: "seat",
            visibility: "owner_only",
            kind: "fan",
            anchor: "hand",
          },
        ],
      }),
    );
    fs.writeFileSync(
      path.join(gzPackDir, "cards", "set-a.json"),
      JSON.stringify(manyCards),
    );

    const mountGz = await fetchJson(baseUrl, "/api/packs/mount", {
      method: "POST",
      body: JSON.stringify({ path: gzPackDir }),
    });
    assert.equal(mountGz.status, 201);
    t.after(async () => {
      await fetchJson(baseUrl, "/api/packs/unmount", {
        method: "POST",
        body: JSON.stringify({ path: gzPackDir }),
      });
    });

    const rawBinGet = (
      targetUrl: string,
      headers: Record<string, string> = {},
    ) =>
      new Promise<{
        status: number;
        headers: http.IncomingHttpHeaders;
        body: Buffer;
      }>((resolve, reject) => {
        http
          .get(targetUrl, { headers }, (res) => {
            const chunks: Buffer[] = [];
            res.on("data", (d: Buffer) => chunks.push(d));
            res.on("end", () =>
              resolve({
                status: res.statusCode ?? 0,
                headers: res.headers,
                body: Buffer.concat(chunks),
              }),
            );
          })
          .on("error", reject);
      });

    // 1. JSON gzip (>= 4 KB) + uncompressed tiny /api/health
    const cardsGzRes = await rawBinGet(
      `${baseUrl}/api/packs/fixture-gz/cards`,
      { "Accept-Encoding": "gzip" },
    );
    assert.equal(cardsGzRes.status, 200);
    assert.equal(cardsGzRes.headers["content-encoding"], "gzip");
    assert.match(String(cardsGzRes.headers.vary ?? ""), /Accept-Encoding/i);
    assert.ok(cardsGzRes.headers.etag);
    const decodedCards = JSON.parse(
      zlib.gunzipSync(cardsGzRes.body).toString("utf8"),
    ) as { total: number };
    assert.equal(decodedCards.total, 80);

    const healthTiny = await rawBinGet(`${baseUrl}/api/health`, {
      "Accept-Encoding": "gzip",
    });
    assert.equal(healthTiny.status, 200);
    assert.equal(healthTiny.headers["content-encoding"], undefined);

    // 2. Conditional 304 on /cards and /drafts + ETag bump on mutation
    const cards304 = await rawBinGet(`${baseUrl}/api/packs/fixture-gz/cards`, {
      "Accept-Encoding": "gzip",
      "If-None-Match": String(cardsGzRes.headers.etag),
    });
    assert.equal(cards304.status, 304);
    assert.equal(cards304.body.length, 0);

    const drafts200 = await rawBinGet(
      `${baseUrl}/api/packs/fixture-gz/drafts?limit=10`,
      { "Accept-Encoding": "gzip" },
    );
    assert.equal(drafts200.status, 200);
    const draftsEtag1 = String(drafts200.headers.etag ?? "");
    assert.ok(draftsEtag1.startsWith('W/"drafts-'));
    const drafts304 = await rawBinGet(
      `${baseUrl}/api/packs/fixture-gz/drafts?limit=10`,
      { "If-None-Match": draftsEtag1 },
    );
    assert.equal(drafts304.status, 304);

    await fetchJson(baseUrl, "/api/packs/fixture-gz/drafts/GZ-001", {
      method: "PUT",
      body: JSON.stringify({ reviewNotes: "etag-refresh" }),
    });
    const draftsAfterMut = await rawBinGet(
      `${baseUrl}/api/packs/fixture-gz/drafts?limit=10`,
      { "If-None-Match": draftsEtag1 },
    );
    assert.equal(draftsAfterMut.status, 200);
    assert.notEqual(String(draftsAfterMut.headers.etag), draftsEtag1);

    // 3. Static gzip (>= 4 KB) + 304 + NUL guard + GET /art 304
    const staticDir = path.join(tmpRoot, "w10-static-dist");
    fs.mkdirSync(staticDir, { recursive: true });
    const largeJs = `/* w10 */\n` + "console.log('gzip');\n".repeat(300);
    fs.writeFileSync(path.join(staticDir, "index.html"), "<html></html>");
    fs.writeFileSync(path.join(staticDir, "bundle.js"), largeJs);
    const staticApp = createStudioApp({
      platformRoot,
      externalPacksRoot: externalRoot,
      settingsFile: path.join(tmpRoot, ".studio.w10-static.json"),
      webDistDir: staticDir,
      allowedHosts: ["::1", "example.com"],
    });
    const staticAddr = await staticApp.start(0, "[::1]");
    t.after(async () => {
      await staticApp.close();
    });

    const jsGz = await rawBinGet(`${staticAddr.url}/bundle.js`, {
      "Accept-Encoding": "gzip",
    });
    assert.equal(jsGz.status, 200);
    assert.equal(jsGz.headers["content-encoding"], "gzip");
    assert.equal(zlib.gunzipSync(jsGz.body).toString("utf8"), largeJs);
    const js304 = await rawBinGet(`${staticAddr.url}/bundle.js`, {
      "Accept-Encoding": "gzip",
      "If-None-Match": String(jsGz.headers.etag),
    });
    assert.equal(js304.status, 304);

    // NUL byte rejected even on non-/api/ path, leading-zero port rejected, duplicate Origin rejected
    const nullStatic = await rawBinGet(`${staticAddr.url}/%00secret`);
    assert.equal(nullStatic.status, 400);

    const leadZeroRes = await rawBinGet(staticAddr.url, {
      Host: `localhost:0${staticAddr.port}`,
    });
    assert.equal(leadZeroRes.status, 403);
    const leadZeroBody = JSON.parse(leadZeroRes.body.toString("utf8")) as {
      error: { code?: string };
    };
    assert.equal(leadZeroBody.error.code, "INVALID_HOST");

    // Raw socket check for duplicate Origin headers
    const dupOriginStatus = await new Promise<number>((resolve, reject) => {
      const sock = http.request(
        `${staticAddr.url}/api/settings`,
        {
          method: "PUT",
          headers: {
            Host: "example.com",
            Origin: ["http://127.0.0.1", "https://evil.example"],
            "Content-Type": "application/json",
            "Content-Length": "2",
          },
        },
        (res) => {
          res.resume();
          res.on("end", () => resolve(res.statusCode ?? 0));
        },
      );
      sock.on("error", reject);
      sock.end("{}");
    });
    assert.equal(dupOriginStatus, 403);

    // Artwork 304 Not Modified
    const artNsDir = path.join(tmpRoot, "w10-art-assets", "fixture-gz");
    fs.mkdirSync(artNsDir, { recursive: true });
    fs.writeFileSync(
      path.join(artNsDir, "GZ-001.png"),
      Buffer.from([137, 80, 78, 71]),
    );
    const origAssetDir = (
      await fetchJson<{ godotAssetDir: string }>(baseUrl, "/api/settings")
    ).data.godotAssetDir;
    await fetchJson(baseUrl, "/api/settings", {
      method: "PUT",
      body: JSON.stringify({
        godotAssetDir: path.join(tmpRoot, "w10-art-assets"),
      }),
    });
    t.after(async () => {
      await fetchJson(baseUrl, "/api/settings", {
        method: "PUT",
        body: JSON.stringify({ godotAssetDir: origAssetDir }),
      });
    });
    const art200 = await rawBinGet(
      `${baseUrl}/api/packs/fixture-gz/art/GZ-001`,
    );
    assert.equal(art200.status, 200);
    const art304 = await rawBinGet(
      `${baseUrl}/api/packs/fixture-gz/art/GZ-001`,
      {
        "If-None-Match": String(art200.headers.etag),
      },
    );
    assert.equal(art304.status, 304);
  });

  test("Wave 10 llm-client 429 bounded retry, RETRY_AFTER details, field bounds & secret redaction", async (t) => {
    let serverMode:
      | "retry-then-ok"
      | "always-429"
      | "huge-retry-after"
      | "slow-429"
      | "oversized-snippet" = "retry-then-ok";
    let callCount = 0;

    const mockServer = http.createServer((req, res) => {
      req.resume();
      callCount++;
      if (serverMode === "retry-then-ok" && callCount === 1) {
        res.writeHead(429, {
          "Content-Type": "application/json",
          "Retry-After": "0",
        });
        res.end(JSON.stringify({ error: "burst" }));
        return;
      }
      if (serverMode === "retry-then-ok") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    engineMode: "declarative",
                    declarativeSpec: { trigger: "onPlay" },
                    unparsedClauses: [],
                    notes: "ok after retry",
                  }),
                },
              },
            ],
          }),
        );
        return;
      }
      if (serverMode === "always-429" || serverMode === "slow-429") {
        res.writeHead(429, {
          "Content-Type": "application/json",
          "Retry-After": "1",
        });
        res.end(
          JSON.stringify({
            error: "rate limit with secret test-key-secret-429",
          }),
        );
        return;
      }
      if (serverMode === "huge-retry-after") {
        res.writeHead(429, {
          "Content-Type": "application/json",
          "Retry-After": "60",
        });
        res.end(JSON.stringify({ error: "long cooldown" }));
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  engineMode: "script",
                  declarativeSpec: null,
                  scriptSnippet: "x".repeat(70_000),
                }),
              },
            },
          ],
        }),
      );
    });

    await new Promise<void>((resolve) =>
      mockServer.listen(0, "127.0.0.1", resolve),
    );
    const mockPort = (mockServer.address() as AddressInfo).port;
    t.after(async () => {
      await new Promise<void>((resolve) => mockServer.close(() => resolve()));
    });

    const manifest = readPackManifest(
      app.registry.getDiscoveredPack("fixture-core"),
    );
    const board = {
      layoutMode: "1v1" as const,
      cardZones: [
        {
          zoneId: "hand",
          label: { en: "Hand" },
          owner: "seat" as const,
          visibility: "owner_only" as const,
          kind: "fan" as const,
          anchor: "hand" as const,
        },
      ],
    };
    const sampleCard = findPackCardMetadata(
      app.registry.getDiscoveredPack("fixture-core"),
      manifest,
      "FX-001",
    )!;
    const baseCfg = {
      provider: "openai-compatible" as const,
      baseUrl: `http://127.0.0.1:${mockPort}/v1`,
      model: "test-model",
      apiKey: "test-key-secret-429",
    };

    // 1. 429 (Retry-After: 0) -> 200 succeeds with retryStats
    callCount = 0;
    serverMode = "retry-then-ok";
    const retriedOk = await generateCardRulesWithLlm({
      config: baseCfg,
      manifest,
      board,
      card: sampleCard,
    });
    assert.equal(retriedOk.retryStats?.attempts, 2);
    assert.equal(retriedOk.retryStats?.retriedRequests, 1);

    // 2. Always 429 -> 429 LLM_RATE_LIMITED + Retry-After header + RETRY_AFTER details via HTTP route
    await fetchJson(baseUrl, "/api/settings", {
      method: "PUT",
      body: JSON.stringify({ llm: baseCfg }),
    });
    callCount = 0;
    serverMode = "always-429";
    const route429Res = await fetch(
      `${baseUrl}/api/packs/fixture-core/authoring/llm-generate`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cardIds: ["FX-001"], dryRun: true }),
      },
    );
    assert.equal(route429Res.status, 429);
    assert.equal(route429Res.headers.get("retry-after"), "1");
    const route429Data = (await route429Res.json()) as {
      error: {
        code: string;
        message: string;
        details?: Array<{ field?: string; code?: string; message: string }>;
      };
    };
    assert.equal(route429Data.error.code, "LLM_RATE_LIMITED");
    assert.deepEqual(route429Data.error.details, [
      { field: "retryAfterSec", code: "RETRY_AFTER", message: "1" },
    ]);
    assert.equal(
      route429Data.error.message.includes("test-key-secret-429"),
      false,
    );

    // 3. Retry-After > 5s fails fast without sleeping 60s
    callCount = 0;
    serverMode = "huge-retry-after";
    const t0 = Date.now();
    await assert.rejects(
      generateCardRulesWithLlm({
        config: baseCfg,
        manifest,
        board,
        card: sampleCard,
      }),
      { statusCode: 429, code: "LLM_RATE_LIMITED" },
    );
    assert.ok(Date.now() - t0 < 1500);
    assert.equal(callCount, 1);

    // 4. AbortSignal mid-backoff cancels with 408 LLM_ABORTED
    callCount = 0;
    serverMode = "slow-429";
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 80);
    await assert.rejects(
      generateCardRulesWithLlm({
        config: baseCfg,
        manifest,
        board,
        card: sampleCard,
        signal: ac.signal,
      }),
      { statusCode: 408, code: "LLM_ABORTED" },
    );

    // 5. Oversized scriptSnippet rejected + sanitizeErrorText masks JSON & query secrets + fast-fail Content-Length
    serverMode = "oversized-snippet";
    await assert.rejects(
      generateCardRulesWithLlm({
        config: baseCfg,
        manifest,
        board,
        card: sampleCard,
      }),
      { statusCode: 502, code: "LLM_INVALID_JSON" },
    );
    const cleaned = sanitizeErrorText(
      '{"apiKey":"sec-1"} http://127.0.0.1/rpc?http_key=sec-2&ok=1',
    );
    assert.equal(cleaned.includes("sec-1"), false);
    assert.equal(cleaned.includes("sec-2"), false);

    const oversizedHeaderRes = new Response("small", {
      headers: { "Content-Length": String(10 * 1024 * 1024) },
    });
    await assert.rejects(readBoundedResponseText(oversizedHeaderRes, 1024), {
      code: "UPSTREAM_TOO_LARGE",
    });
  });

  test("Wave 10 staleCardIds cache coherence, DoctorReport.runtime telemetry & SSE client cap / shutdown drain", async (t) => {
    // 1. staleCardIds cache updates incrementally on draft repair
    const pack = app.registry.getDiscoveredPack("fixture-core");
    await upsertCardDraft(pack, "FX-001", {
      status: "needs_review",
      scriptSnippet: "export const w10 = true;",
    });
    await updatePackCard(pack, "FX-001", { cost: 9 });
    const staleBefore = await fetchJson<{
      filteredTotal: number;
      cards: DraftCardView[];
    }>(baseUrl, "/api/packs/fixture-core/drafts?flag=stale");
    assert.equal(staleBefore.status, 200);
    assert.ok(staleBefore.data.cards.some((c) => c.card.cardId === "FX-001"));

    await fetchJson(baseUrl, "/api/packs/fixture-core/drafts/FX-001", {
      method: "PUT",
      body: JSON.stringify({ acknowledgeSourceChange: true }),
    });
    const staleAfter = await fetchJson<{
      filteredTotal: number;
      cards: DraftCardView[];
    }>(baseUrl, "/api/packs/fixture-core/drafts?flag=stale");
    assert.equal(staleAfter.status, 200);
    assert.equal(
      staleAfter.data.cards.some((c) => c.card.cardId === "FX-001"),
      false,
    );
    await updatePackCard(pack, "FX-001", { cost: 2 });

    // 2. SSE shutdown drain & MAX_SSE_CLIENTS cap + DoctorReport.runtime telemetry
    const sseApp = createStudioApp({
      platformRoot,
      externalPacksRoot: externalRoot,
      settingsFile: path.join(tmpRoot, ".studio.w10-sse.json"),
    });
    const sseStarted = await sseApp.start(0, "127.0.0.1");
    t.after(async () => {
      await sseApp.close();
    });

    const job = sseApp.jobManager.startJob({
      task: "test:sleep",
      label: "Long running test job",
      executable: process.execPath,
      args: ["-e", "setInterval(() => {}, 1000)"],
      cwd: platformRoot,
      timeoutMs: 30_000,
    });

    const openSseClient = () =>
      new Promise<{
        req: http.ClientRequest;
        res: http.IncomingMessage;
        getText: () => string;
        closed: Promise<void>;
      }>((resolve, reject) => {
        let text = "";
        let resolveClosed!: () => void;
        const closed = new Promise<void>((r) => {
          resolveClosed = r;
        });
        const req = http.get(
          `${sseStarted.url}/api/jobs/${job.jobId}/stream`,
          (res) => {
            res.on("data", (d: Buffer) => {
              text += d.toString("utf8");
            });
            res.on("end", resolveClosed);
            res.on("close", resolveClosed);
            if (res.statusCode === 200) {
              resolve({ req, res, getText: () => text, closed });
            } else {
              reject(new Error(`Unexpected SSE status ${res.statusCode}`));
            }
          },
        );
        req.on("error", reject);
      });

    const c1 = await openSseClient();
    const docWhileSse = await fetchJson<DoctorReport>(
      sseStarted.url,
      "/api/doctor",
    );
    assert.equal(docWhileSse.status, 200);
    assert.equal(typeof docWhileSse.data.runtime?.uptimeSec, "number");
    assert.ok((docWhileSse.data.runtime?.rssBytes ?? 0) > 0);
    assert.equal(docWhileSse.data.runtime?.activeSseStreams, 1);
    assert.equal(docWhileSse.data.runtime?.activeJobs, 1);
    assert.ok((docWhileSse.data.runtime?.historyJobs ?? 0) >= 1);
    assert.equal(
      typeof docWhileSse.data.runtime?.cacheCounts?.cardFiles,
      "number",
    );

    // Open up to 32 total streams, verify 33rd returns 503 SSE_CLIENT_LIMIT
    const extraClients = await Promise.all(
      Array.from({ length: 31 }, () => openSseClient()),
    );
    const overCap = await fetchJson<{ error: { code: string } }>(
      sseStarted.url,
      `/api/jobs/${job.jobId}/stream`,
    );
    assert.equal(overCap.status, 503);
    assert.equal(overCap.data.error.code, "SSE_CLIENT_LIMIT");

    // Drain cleanly on app.close() -> clients receive terminal event: done (reason: shutdown)
    const closeStart = Date.now();
    await sseApp.close();
    await c1.closed;
    await Promise.all(extraClients.map((c) => c.closed));
    assert.match(c1.getText(), /event: done/);
    assert.match(c1.getText(), /"reason":"shutdown"/);
    assert.ok(Date.now() - closeStart < 1500);
  });

  test("Wave 11 fromEnv flags, dist-only discovery, contentSha256 inspectPackStaging & GET /api/health?detail=1", async (t) => {
    const savedEnv = {
      STUDIO_NAKAMA_FROM_ENV: process.env.STUDIO_NAKAMA_FROM_ENV,
      NAKAMA_HTTP_URL: process.env.NAKAMA_HTTP_URL,
      NAKAMA_CONSOLE_URL: process.env.NAKAMA_CONSOLE_URL,
      NAKAMA_SERVER_KEY: process.env.NAKAMA_SERVER_KEY,
    };
    t.after(() => {
      for (const [k, v] of Object.entries(savedEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    });

    const w11Root = path.join(tmpRoot, "w11-platform");
    const w11Ext = path.join(tmpRoot, "w11-ext");
    const distOnlyDir = path.join(w11Ext, "dist-only-pack", "dist");
    fs.mkdirSync(path.join(w11Root, "packs"), { recursive: true });
    fs.mkdirSync(path.join(w11Root, ".local-packs", "dist-only-pack"), {
      recursive: true,
    });
    fs.mkdirSync(distOnlyDir, { recursive: true });

    const manifestPayload = {
      schema: "tcg-pack-manifest-1",
      packId: "dist-only-pack",
      packVersion: "1.0.0",
      engineCompat: {
        protocolVersion: "tcg-platform-v1",
        minSdkVersion: "1.0.0",
      },
      name: { en: "Dist Only Pack" },
      description: { en: "Compiled external pack" },
      locales: ["en"],
      defaultLocale: "en",
      cardFiles: ["cards.json"],
      boardFile: "board.json",
      rulesEntry: "rules.es5.js",
      formats: [
        {
          formatId: "std-1v1",
          name: { en: "Std" },
          seatCount: 2,
          turnSchedule: "alternating_seat",
          roomKind: "single_table",
          params: { startingShields: 4 },
          deckRules: {
            sections: [
              {
                sectionId: "main",
                label: { en: "Main" },
                minCards: 1,
                maxCards: 60,
                maxCopiesPerCard: 4,
              },
            ],
            banlist: [],
          },
          presets: [],
        },
      ],
      presets: [],
    };
    const fileMap: Record<string, string> = {
      "manifest.json": JSON.stringify(manifestPayload),
      "board.json": JSON.stringify({
        layoutMode: "1v1",
        cardZones: [
          {
            zoneId: "hand",
            label: { en: "Hand" },
            owner: "seat",
            visibility: "owner_only",
            kind: "fan",
            anchor: "hand",
          },
        ],
      }),
      "catalog.json": JSON.stringify({ cards: [] }),
      "rules.es5.js": "exports.pack = {};\n",
      "client-pack.json": JSON.stringify({ packId: "dist-only-pack" }),
    };

    const hasher = crypto.createHash("sha256");
    for (const [name, content] of Object.entries(fileMap)) {
      const srcPath = path.join(distOnlyDir, name);
      const stagedPath = path.join(
        w11Root,
        ".local-packs",
        "dist-only-pack",
        name,
      );
      fs.writeFileSync(srcPath, content);
      fs.writeFileSync(stagedPath, content);
      // Set dist/ mtime +10s newer than staged to prove contentSha256 immune to mtime skew
      const newer = new Date(Date.now() + 10_000);
      fs.utimesSync(srcPath, newer, newer);
      hasher.update(name);
      hasher.update("\0");
      hasher.update(content);
      hasher.update("\0");
    }
    // Also place sibling source copies inside dist-only-pack/dist/.. omitted -> dist-only discovery check
    // Ensure pack-level dist/manifest.json triggers check in distOnlyDir directly:
    fs.writeFileSync(
      path.join(w11Root, ".local-packs", "index.json"),
      JSON.stringify({
        schema: "tcg-packs-index-1",
        packs: [
          {
            packId: "dist-only-pack",
            packVersion: "1.0.0",
            manifestPath: "packs/dist-only-pack/manifest.json",
            rulesPath: "packs/dist-only-pack/rules.es5.js",
            contentSha256: hasher.digest("hex"),
          },
        ],
      }),
    );

    // Note: dist-only-pack has NO root manifest.json, only dist/manifest.json
    // Compute computeDistFreshness/inspectPackStaging expects packDir/dist/*. So wrap dist-only pack with dist inside external OR mount:
    // Actually distOnlyDir already IS <ext>/dist-only-pack/dist, so let's also test a packDir with dist/ subdir for inspectPackStaging:
    const stagedTestDir = path.join(w11Root, "packs", "sha-check-pack");
    fs.mkdirSync(path.join(stagedTestDir, "dist"), { recursive: true });
    fs.mkdirSync(path.join(w11Root, ".local-packs", "sha-check-pack"), {
      recursive: true,
    });
    const shaManifest = { ...manifestPayload, packId: "sha-check-pack" };
    const shaFiles: Record<string, string> = {
      ...fileMap,
      "manifest.json": JSON.stringify(shaManifest),
      "client-pack.json": JSON.stringify({ packId: "sha-check-pack" }),
    };
    fs.writeFileSync(
      path.join(stagedTestDir, "manifest.json"),
      shaFiles["manifest.json"]!,
    );
    fs.writeFileSync(
      path.join(stagedTestDir, "board.json"),
      shaFiles["board.json"]!,
    );
    fs.writeFileSync(path.join(stagedTestDir, "cards.json"), "[]");
    const shaHasher = crypto.createHash("sha256");
    for (const [name, content] of Object.entries(shaFiles)) {
      const distPath = path.join(stagedTestDir, "dist", name);
      const stagedPath = path.join(
        w11Root,
        ".local-packs",
        "sha-check-pack",
        name,
      );
      fs.writeFileSync(distPath, content);
      fs.writeFileSync(stagedPath, content);
      const newer = new Date(Date.now() + 10_000);
      fs.utimesSync(distPath, newer, newer);
      shaHasher.update(name);
      shaHasher.update("\0");
      shaHasher.update(content);
      shaHasher.update("\0");
    }
    const shaDigest = shaHasher.digest("hex");
    fs.writeFileSync(
      path.join(w11Root, ".local-packs", "index.json"),
      JSON.stringify({
        schema: "tcg-packs-index-1",
        packs: [
          {
            packId: "sha-check-pack",
            packVersion: "1.0.0",
            manifestPath: "packs/sha-check-pack/manifest.json",
            rulesPath: "packs/sha-check-pack/rules.es5.js",
            contentSha256: shaDigest,
          },
        ],
      }),
    );

    process.env.STUDIO_NAKAMA_FROM_ENV = "1";
    process.env.NAKAMA_HTTP_URL = "http://127.0.0.1:7350";
    delete process.env.NAKAMA_CONSOLE_URL;
    process.env.NAKAMA_SERVER_KEY = "env-key-only";

    const w11App = createStudioApp({
      platformRoot: w11Root,
      externalPacksRoot: w11Ext,
      settingsFile: path.join(tmpRoot, ".studio.w11-env.json"),
    });
    const w11Started = await w11App.start(0, "127.0.0.1");
    t.after(async () => {
      await w11App.close();
    });

    // 1. dist-only-pack discovered under externalPacksRoot
    const discovered = w11App.registry.listDiscoveredPacks();
    assert.ok(
      discovered.some(
        (p) => p.packId === "dist-only-pack" && p.source === "external",
      ),
    );

    // 2. Partial fromEnv flags
    const settingsRes = await fetchJson<{
      nakama: {
        fromEnv?: { httpUrl: boolean; consoleUrl: boolean; serverKey: boolean };
      };
    }>(w11Started.url, "/api/settings");
    assert.equal(settingsRes.status, 200);
    assert.deepEqual(settingsRes.data.nakama.fromEnv, {
      httpUrl: true,
      consoleUrl: false,
      serverKey: true,
    });

    delete process.env.STUDIO_NAKAMA_FROM_ENV;
    const settingsOff = await fetchJson<{
      nakama: {
        fromEnv?: { httpUrl: boolean; consoleUrl: boolean; serverKey: boolean };
      };
    }>(w11Started.url, "/api/settings");
    assert.deepEqual(settingsOff.data.nakama.fromEnv, {
      httpUrl: false,
      consoleUrl: false,
      serverKey: false,
    });

    // 3. GET /api/health?detail=1
    const healthDetail = await fetchJson<{
      ok: boolean;
      packsCount: number;
      stagedPacksCount: number;
      activeSseStreams: number;
      cacheCounts: { cardFiles: number; catalogIndexes: number };
    }>(w11Started.url, "/api/health?detail=1");
    assert.equal(healthDetail.status, 200);
    assert.equal(healthDetail.data.ok, true);
    assert.equal(healthDetail.data.packsCount, 2);
    assert.equal(healthDetail.data.stagedPacksCount, 1);

    // 4. contentSha256 inspectPackStaging fresh despite +10s mtime, then stale on 1-byte mismatch (with & without contentSha256)
    const docFresh = await fetchJson<DoctorReport>(
      w11Started.url,
      "/api/doctor",
    );
    const shaCheckFresh = docFresh.data.packs.find(
      (p) => p.packId === "sha-check-pack",
    );
    assert.equal(shaCheckFresh?.stagingStatus, "fresh");

    fs.writeFileSync(
      path.join(w11Root, ".local-packs", "sha-check-pack", "rules.es5.js"),
      "exports.pack = { changed: true };\n",
    );
    const docStaleHash = await fetchJson<DoctorReport>(
      w11Started.url,
      "/api/doctor",
    );
    assert.equal(
      docStaleHash.data.packs.find((p) => p.packId === "sha-check-pack")
        ?.stagingStatus,
      "stale",
    );

    // Legacy index (omitting contentSha256) also catches byte mismatch cleanly via fileDigestsMatch
    fs.writeFileSync(
      path.join(w11Root, ".local-packs", "index.json"),
      JSON.stringify({
        schema: "tcg-packs-index-1",
        packs: [
          {
            packId: "sha-check-pack",
            packVersion: "1.0.0",
            manifestPath: "packs/sha-check-pack/manifest.json",
            rulesPath: "packs/sha-check-pack/rules.es5.js",
          },
        ],
      }),
    );
    const docLegacyStale = await fetchJson<DoctorReport>(
      w11Started.url,
      "/api/doctor",
    );
    assert.equal(
      docLegacyStale.data.packs.find((p) => p.packId === "sha-check-pack")
        ?.stagingStatus,
      "stale",
    );
  });

  test("Wave 11 LLM tokenUsage/circuit-breaker, compact batch export/O(N) import, and GET/DELETE /api/nakama/replays", async (t) => {
    resetLlmCircuitBreakersForTests();
    t.after(() => resetLlmCircuitBreakersForTests());

    // 1. Mock OpenAI server for tokenUsage + multi-card concurrency + 30s circuit breaker
    let llmFail = false;
    let llmHits = 0;
    const llmServer = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (d: Buffer) => chunks.push(d));
      req.on("end", () => {
        llmHits++;
        if (llmFail) {
          res.writeHead(502, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "upstream down" }));
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            model: "test-model-2026",
            usage: {
              prompt_tokens: 100,
              completion_tokens: 25,
              total_tokens: 125,
            },
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    engineMode: "declarative",
                    declarativeSpec: { trigger: "onPlay" },
                    unparsedClauses: [],
                  }),
                },
              },
            ],
          }),
        );
      });
    });
    await new Promise<void>((r) => llmServer.listen(0, "127.0.0.1", r));
    const llmPort = (llmServer.address() as AddressInfo).port;
    t.after(async () => {
      await new Promise<void>((r) => llmServer.close(() => r()));
    });

    // 2. Mock Nakama server for filtered list + tcg_replay_delete + REPLAY_NOT_FOUND
    let seenListPayload: Record<string, unknown> | null = null;
    let seenDeletePayload: Record<string, unknown> | null = null;
    const nkServer = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (d: Buffer) => chunks.push(d));
      req.on("end", () => {
        const urlPath = req.url ?? "";
        if (urlPath.includes("/v2/account/authenticate/device")) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ token: "w11-nk-token" }));
          return;
        }
        if (urlPath.includes("/v2/rpc/tcg_replay_list")) {
          const outer = JSON.parse(
            Buffer.concat(chunks).toString("utf8"),
          ) as string;
          seenListPayload = JSON.parse(outer) as Record<string, unknown>;
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              payload: JSON.stringify({ ok: true, value: { replays: [] } }),
            }),
          );
          return;
        }
        if (urlPath.includes("/v2/rpc/tcg_replay_delete")) {
          const outer = JSON.parse(
            Buffer.concat(chunks).toString("utf8"),
          ) as string;
          seenDeletePayload = JSON.parse(outer) as Record<string, unknown>;
          const deleted = seenDeletePayload.replayId === "replay-ok-1";
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              payload: JSON.stringify({ ok: true, value: { deleted } }),
            }),
          );
          return;
        }
        res.writeHead(404);
        res.end();
      });
    });
    await new Promise<void>((r) => nkServer.listen(0, "127.0.0.1", r));
    const nkPort = (nkServer.address() as AddressInfo).port;
    t.after(async () => {
      await new Promise<void>((r) => nkServer.close(() => r()));
    });

    await fetchJson(baseUrl, "/api/settings", {
      method: "PUT",
      body: JSON.stringify({
        llm: {
          provider: "openai-compatible",
          baseUrl: `http://127.0.0.1:${llmPort}/v1`,
          model: "test-model",
          apiKey: "w11-test-key",
        },
        nakama: {
          httpUrl: `http://127.0.0.1:${nkPort}`,
          consoleUrl: `http://127.0.0.1:7351`,
          serverKey: "w11-server-key",
        },
      }),
    });

    // Multi-card pooled LLM generate -> aggregated tokenUsage & resolvedModels
    const genOk = await fetchJson<LlmGenerateResult>(
      baseUrl,
      "/api/packs/fixture-core/authoring/llm-generate",
      {
        method: "POST",
        body: JSON.stringify({
          cardIds: ["FX-001", "FX-002"],
          dryRun: true,
        }),
      },
    );
    assert.equal(genOk.status, 200);
    assert.deepEqual(genOk.data.tokenUsage, {
      inputTokens: 200,
      outputTokens: 50,
      totalTokens: 250,
    });
    assert.deepEqual(genOk.data.resolvedModels, ["test-model-2026"]);

    // Trip circuit breaker with 3 consecutive 502s -> 4th fails immediately with 503 LLM_CIRCUIT_OPEN
    llmFail = true;
    llmHits = 0;
    for (let i = 0; i < 3; i++) {
      const failRes = await fetchJson<{ error: { code: string } }>(
        baseUrl,
        "/api/packs/fixture-core/authoring/llm-generate",
        {
          method: "POST",
          body: JSON.stringify({ cardIds: ["FX-001"], dryRun: true }),
        },
      );
      assert.equal(failRes.status, 502);
    }
    assert.equal(llmHits, 3);

    const openRes = await fetch(
      `${baseUrl}/api/packs/fixture-core/authoring/llm-generate`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cardIds: ["FX-001"], dryRun: true }),
      },
    );
    assert.equal(openRes.status, 503);
    assert.ok(Number(openRes.headers.get("retry-after")) >= 1);
    const openBody = (await openRes.json()) as { error: { code: string } };
    assert.equal(openBody.error.code, "LLM_CIRCUIT_OPEN");
    assert.equal(llmHits, 3); // did NOT call upstream

    const docWithBreaker = await fetchJson<DoctorReport>(
      baseUrl,
      "/api/doctor",
    );
    assert.ok(
      (docWithBreaker.data.runtime?.llmStats?.llmCircuitOpen ?? 0) >= 1,
    );
    assert.ok((docWithBreaker.data.runtime?.llmStats?.llmRequests ?? 0) >= 5);

    // Compact batch export (> 500 items) & O(N) importAgentBatch
    const bulkPackDir = path.join(tmpRoot, "w11-bulk-pack");
    fs.mkdirSync(path.join(bulkPackDir, "cards"), { recursive: true });
    const bulkCards = Array.from({ length: 550 }, (_, idx) => ({
      cardId: `BK-${String(idx + 1).padStart(4, "0")}`,
      setId: "SET01",
      cardType: "unit",
      colors: ["blue"],
      cost: 1,
      name: { en: `Bulk ${idx + 1}` },
      text: { en: `Bulk card text ${idx + 1}` },
      stats: { attack: 1000, hp: 1000 },
      traits: [],
      keywords: [],
      extra: {},
    }));
    fs.writeFileSync(
      path.join(bulkPackDir, "manifest.json"),
      JSON.stringify({
        schema: "tcg-pack-manifest-1",
        packId: "fixture-bulk",
        packVersion: "0.1.0",
        engineCompat: {
          protocolVersion: "tcg-platform-v1",
          minSdkVersion: "1.0.0",
        },
        name: { en: "Bulk Fixture" },
        description: { en: "Bulk fixture" },
        locales: ["en"],
        defaultLocale: "en",
        cardFiles: ["cards/bulk.json"],
        boardFile: "board.json",
        rulesEntry: "src/index.ts",
        formats: [
          {
            formatId: "std-1v1",
            name: { en: "Std" },
            seatCount: 2,
            turnSchedule: "alternating_seat",
            roomKind: "single_table",
            params: { startingShields: 4 },
            deckRules: {
              sections: [
                {
                  sectionId: "main",
                  label: { en: "Main" },
                  minCards: 1,
                  maxCards: 60,
                  maxCopiesPerCard: 4,
                },
              ],
              banlist: [],
            },
            presets: [],
          },
        ],
        presets: [],
      }),
    );
    fs.writeFileSync(
      path.join(bulkPackDir, "board.json"),
      JSON.stringify({
        layoutMode: "1v1",
        cardZones: [
          {
            zoneId: "hand",
            label: { en: "Hand" },
            owner: "seat",
            visibility: "owner_only",
            kind: "fan",
            anchor: "hand",
          },
        ],
      }),
    );
    fs.writeFileSync(
      path.join(bulkPackDir, "cards", "bulk.json"),
      JSON.stringify(bulkCards),
    );
    const mountBulk = await fetchJson(baseUrl, "/api/packs/mount", {
      method: "POST",
      body: JSON.stringify({ path: bulkPackDir }),
    });
    assert.equal(mountBulk.status, 201);
    t.after(async () => {
      await fetchJson(baseUrl, "/api/packs/unmount", {
        method: "POST",
        body: JSON.stringify({ path: bulkPackDir }),
      });
    });

    const expBulk = await fetchJson<AgentBatchExportResult>(
      baseUrl,
      "/api/packs/fixture-bulk/authoring/agent-batch/export",
      { method: "POST", body: JSON.stringify({}) },
    );
    assert.equal(expBulk.status, 201);
    assert.equal(expBulk.data.cardCount, 550);
    const rawBatchJson = fs.readFileSync(expBulk.data.jsonPath, "utf8").trim();
    assert.equal(rawBatchJson.includes("\n"), false);

    const impSmall = await fetchJson<AgentBatchImportResult>(
      baseUrl,
      "/api/packs/fixture-bulk/authoring/agent-batch/import",
      {
        method: "POST",
        body: JSON.stringify({
          items: [
            {
              cardId: "BK-0001",
              engineMode: "declarative",
              status: "verified",
              declarativeSpec: { trigger: "onPlay" },
            },
          ],
        }),
      },
    );
    assert.equal(impSmall.status, 200);
    assert.deepEqual(impSmall.data.applied, ["BK-0001"]);

    // Filtered GET /api/nakama/replays & DELETE /api/nakama/replays/:replayId
    const listFiltered = await fetchJson(
      baseUrl,
      "/api/nakama/replays?packId=fixture-core&formatId=std-1v1",
    );
    assert.equal(listFiltered.status, 200);
    assert.deepEqual(seenListPayload, {
      packId: "fixture-core",
      formatId: "std-1v1",
    });

    const badFilter = await fetchJson<{ error: { code: string } }>(
      baseUrl,
      "/api/nakama/replays?packId=bad%20pack",
    );
    assert.equal(badFilter.status, 400);
    assert.equal(badFilter.data.error.code, "INVALID_PACK_ID");

    const delOk = await fetchJson<{ deleted: boolean; replayId: string }>(
      baseUrl,
      "/api/nakama/replays/replay-ok-1",
      { method: "DELETE", body: JSON.stringify({}) },
    );
    assert.equal(delOk.status, 200);
    assert.deepEqual(delOk.data, { deleted: true, replayId: "replay-ok-1" });
    assert.deepEqual(seenDeletePayload, { replayId: "replay-ok-1" });

    const delMissing = await fetchJson<{ error: { code: string } }>(
      baseUrl,
      "/api/nakama/replays/replay-missing",
      { method: "DELETE", body: JSON.stringify({}) },
    );
    assert.equal(delMissing.status, 404);
    assert.equal(delMissing.data.error.code, "REPLAY_NOT_FOUND");

    const delBadId = await fetchJson<{ error: { code: string } }>(
      baseUrl,
      "/api/nakama/replays/bad%20id",
      { method: "DELETE", body: JSON.stringify({}) },
    );
    assert.equal(delBadId.status, 400);
    assert.equal(delBadId.data.error.code, "INVALID_REPLAY_ID");
  });

  test("Wave 12: typed Nakama telemetry, batch replay delete, series recover, outcome/date filters, metrics cache, and prune-rooms bounds", async (t) => {
    clearNakamaReadCache();
    let healthCalls = 0;
    let listPacksCalls = 0;
    let metricsCalls = 0;
    let pruneCalls = 0;
    let lastListPayload: Record<string, unknown> | null = null;
    let lastBatchDeletePayload: Record<string, unknown> | null = null;
    let lastRecoverPayload: Record<string, unknown> | null = null;
    let lastPrunePayload: Record<string, unknown> | null = null;
    let metricsStatusToReturn = 200;
    let delayHealthOnceMs = 0;
    const secretKey = "wave12-super-secret-nk-key";

    const mockNk = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (d: Buffer) => chunks.push(d));
      req.on("end", () => {
        void (async () => {
          const url = new URL(req.url ?? "/", "http://127.0.0.1");
          if (url.pathname === "/v2/account/authenticate/device") {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ token: "w12-nk-jwt" }));
            return;
          }
          const rawBody = Buffer.concat(chunks).toString("utf8");
          if (url.pathname === "/v2/rpc/tcg_metrics") {
            assert.equal(url.searchParams.get("unwrap"), "");
            metricsCalls++;
            if (metricsStatusToReturn !== 200) {
              res.writeHead(metricsStatusToReturn, {
                "Content-Type": "text/plain",
              });
              res.end(`metrics error using key ${secretKey}`);
              return;
            }
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(
              [
                "# TYPE tcg_active_matches gauge",
                "tcg_active_matches 2",
                "# TYPE tcg_matches_initialized_total counter",
                "tcg_matches_initialized_total 19",
              ].join("\n"),
            );
            return;
          }
          if (!url.pathname.startsWith("/v2/rpc/")) {
            res.writeHead(404);
            res.end();
            return;
          }
          const rpcId = url.pathname.slice("/v2/rpc/".length);
          const payload = JSON.parse(JSON.parse(rawBody) as string) as Record<
            string,
            unknown
          >;

          let inner: Record<string, unknown>;
          if (rpcId === "tcg_health") {
            healthCalls++;
            if (delayHealthOnceMs > 0) {
              const waitMs = delayHealthOnceMs;
              delayHealthOnceMs = 0;
              await new Promise((r) => setTimeout(r, waitMs));
            }
            inner = {
              ok: true,
              value: {
                service: "multi-tcg-platform",
                protocolVersion: "tcg-platform-v1",
                packCount: 1,
                packs: ["fixture-core@0.1.0"],
                caches: {
                  packCacheCount: 1,
                  packCacheMax: 8,
                  packCacheEvictions: 0,
                  checkpointCacheCount: 3,
                  checkpointCacheMax: 32,
                },
                metrics: {
                  activeMatches: 2,
                  syncRateLimited: 0,
                  matchesInitialized: 19,
                  matchesCompleted: 17,
                  matchLoopMaxMs: 4,
                  waitingTimeoutForfeits: 1,
                  replaySaveFailures: 0,
                  seriesReportFailures: 0,
                  casRetries: 2,
                  staleLaunchRecoveries: 3,
                  seriesRestartRecoveries: 1,
                  packCacheHits: 42,
                  packCacheMisses: 2,
                  packs: {
                    "fixture-core": { loaded: true, loadCount: 1 },
                  },
                },
              },
            };
          } else if (rpcId === "tcg_list_packs") {
            listPacksCalls++;
            inner = { ok: true, value: { packs: [] } };
          } else if (rpcId === "tcg_replay_list") {
            lastListPayload = payload;
            inner = {
              ok: true,
              value: {
                replays: [{ replayId: "rep-win-1", outcome: payload.outcome }],
              },
            };
          } else if (rpcId === "tcg_replay_delete") {
            lastBatchDeletePayload = payload;
            const ids = Array.isArray(payload.replayIds)
              ? (payload.replayIds as string[])
              : [];
            inner = {
              ok: true,
              value: {
                deletedIds: ids.filter((id) => id !== "rep-missing"),
                missingIds: ids.filter((id) => id === "rep-missing"),
              },
            };
          } else if (rpcId === "tcg_series_recover") {
            lastRecoverPayload = payload;
            const code = String(payload.seriesCode ?? "");
            if (code === "MISSING1") {
              inner = { ok: false, error: "SERIES_NOT_FOUND" };
            } else if (code === "ACTIVE1") {
              inner = {
                ok: false,
                error: "SERIES_ALREADY_STARTED: live match active",
              };
            } else {
              inner = {
                ok: true,
                value: { seriesCode: code, status: "waiting", recovered: true },
              };
            }
          } else if (rpcId === "tcg_ops_prune_rooms") {
            pruneCalls++;
            lastPrunePayload = payload;
            inner = {
              ok: true,
              value: {
                deletedRooms: 4,
                deletedSeries: 2,
                scanned: 20,
                roomCursor: "next-room-cur",
                seriesCursor: "next-ser-cur",
              },
            };
          } else {
            inner = { ok: false, error: `Unknown RPC ${rpcId}` };
          }

          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ payload: JSON.stringify(inner) }));
        })();
      });
    });

    await new Promise<void>((resolve) =>
      mockNk.listen(0, "127.0.0.1", resolve),
    );
    t.after(
      () => new Promise<void>((resolve) => mockNk.close(() => resolve())),
    );
    const nkPort = (mockNk.address() as AddressInfo).port;
    const prevSettings = await fetchJson<PublicStudioSettings>(
      baseUrl,
      "/api/settings",
    );
    t.after(async () => {
      clearNakamaReadCache();
      await fetchJson(baseUrl, "/api/settings", {
        method: "PUT",
        body: JSON.stringify({
          nakama: {
            httpUrl: prevSettings.data.nakama.httpUrl,
            consoleUrl: prevSettings.data.nakama.consoleUrl,
          },
        }),
      });
    });

    await fetchJson(baseUrl, "/api/settings", {
      method: "PUT",
      body: JSON.stringify({
        nakama: {
          httpUrl: `http://127.0.0.1:${nkPort}`,
          consoleUrl: "http://127.0.0.1:7351",
          serverKey: secretKey,
        },
      }),
    });

    // 1. Coalesced /api/nakama/status returns strictly-typed caches & metrics
    delayHealthOnceMs = 40;
    const [statusA, statusB] = await Promise.all([
      fetchJson<NakamaStatusReport>(baseUrl, "/api/nakama/status"),
      fetchJson<NakamaStatusReport>(baseUrl, "/api/nakama/status"),
    ]);
    assert.equal(statusA.status, 200);
    assert.equal(statusB.status, 200);
    assert.equal(healthCalls, 1);
    assert.equal(listPacksCalls, 1);
    assert.equal(statusA.data.online, true);
    assert.equal(statusA.data.caches?.checkpointCacheCount, 3);
    assert.equal(statusA.data.metrics?.matchesInitialized, 19);
    assert.equal(statusA.data.metrics?.staleLaunchRecoveries, 3);
    assert.equal(statusA.data.metrics?.packs["fixture-core"]?.loaded, true);

    // 2. GET /api/nakama/metrics returns Prometheus text/plain + 2s cache + invalidation
    const mRes1 = await fetch(`${baseUrl}/api/nakama/metrics`);
    const mBody1 = await mRes1.text();
    assert.equal(mRes1.status, 200);
    assert.match(
      mRes1.headers.get("content-type") ?? "",
      /^text\/plain;\s*version=0\.0\.4/,
    );
    assert.match(mBody1, /^# TYPE tcg_active_matches gauge/m);
    assert.equal(metricsCalls, 1);

    const mRes2 = await fetch(`${baseUrl}/api/nakama/metrics`);
    assert.equal(mRes2.status, 200);
    assert.equal(await mRes2.text(), mBody1);
    assert.equal(metricsCalls, 1);

    // PUT /api/settings invalidates metricsCache
    await fetchJson(baseUrl, "/api/settings", {
      method: "PUT",
      body: JSON.stringify({
        nakama: { httpUrl: `http://127.0.0.1:${nkPort}` },
      }),
    });
    const mRes3 = await fetch(`${baseUrl}/api/nakama/metrics`);
    assert.equal(mRes3.status, 200);
    assert.equal(metricsCalls, 2);

    // 3. Batch replay delete (1..25 + partial missingIds + validation bounds)
    const okBatch = await fetchJson<NakamaBatchDeleteResult>(
      baseUrl,
      "/api/nakama/replays/batch-delete",
      {
        method: "POST",
        body: JSON.stringify({ replayIds: ["rep-1", "rep-missing"] }),
      },
    );
    assert.equal(okBatch.status, 200);
    assert.deepEqual(lastBatchDeletePayload, {
      replayIds: ["rep-1", "rep-missing"],
    });
    assert.deepEqual(okBatch.data, {
      deletedIds: ["rep-1"],
      missingIds: ["rep-missing"],
    });

    const max25 = Array.from({ length: 25 }, (_, i) => `rep-${i}`);
    const ok25 = await fetchJson<NakamaBatchDeleteResult>(
      baseUrl,
      "/api/nakama/replays/batch-delete",
      { method: "POST", body: JSON.stringify({ replayIds: max25 }) },
    );
    assert.equal(ok25.status, 200);
    assert.equal(ok25.data.deletedIds.length, 25);

    const prevBatchPayload = lastBatchDeletePayload;
    for (const badReplayIds of [
      [],
      "rep-1",
      Array.from({ length: 26 }, (_, i) => `r-${i}`),
    ]) {
      const bad = await fetchJson<{ error: { code: string } }>(
        baseUrl,
        "/api/nakama/replays/batch-delete",
        { method: "POST", body: JSON.stringify({ replayIds: badReplayIds }) },
      );
      assert.equal(bad.status, 400);
      assert.equal(bad.data.error.code, "INVALID_REPLAY_IDS");
    }
    const badItem = await fetchJson<{ error: { code: string } }>(
      baseUrl,
      "/api/nakama/replays/batch-delete",
      {
        method: "POST",
        body: JSON.stringify({ replayIds: ["rep-1", "bad id"] }),
      },
    );
    assert.equal(badItem.status, 400);
    assert.equal(badItem.data.error.code, "INVALID_REPLAY_ID");
    assert.equal(lastBatchDeletePayload, prevBatchPayload);

    // 4. Series recovery route & error mappings
    const recOk = await fetchJson<{ seriesCode: string; recovered: boolean }>(
      baseUrl,
      "/api/nakama/series/ser1/recover",
      { method: "POST", body: JSON.stringify({}) },
    );
    assert.equal(recOk.status, 200);
    assert.deepEqual(lastRecoverPayload, { seriesCode: "SER1" });
    assert.equal(recOk.data.recovered, true);

    const recMissing = await fetchJson<{ error: { code: string } }>(
      baseUrl,
      "/api/nakama/series/missing1/recover",
      { method: "POST", body: JSON.stringify({}) },
    );
    assert.equal(recMissing.status, 404);
    assert.equal(recMissing.data.error.code, "SERIES_NOT_FOUND");

    const recActive = await fetchJson<{ error: { code: string } }>(
      baseUrl,
      "/api/nakama/series/active1/recover",
      { method: "POST", body: JSON.stringify({}) },
    );
    assert.equal(recActive.status, 409);
    assert.equal(recActive.data.error.code, "SERIES_ALREADY_STARTED");

    // 5. Filtered GET /api/nakama/replays with outcome, sinceMs, untilMs
    const repFiltered = await fetchJson<{
      replays: Array<{ replayId: string }>;
    }>(
      baseUrl,
      "/api/nakama/replays?packId=fixture-core&formatId=std-1v1&outcome=win&sinceMs=1000&untilMs=5000",
    );
    assert.equal(repFiltered.status, 200);
    assert.deepEqual(lastListPayload, {
      packId: "fixture-core",
      formatId: "std-1v1",
      outcome: "win",
      sinceMs: 1000,
      untilMs: 5000,
    });

    const badOutcome = await fetchJson<{ error: { code: string } }>(
      baseUrl,
      "/api/nakama/replays?outcome=invalid",
    );
    assert.equal(badOutcome.status, 400);
    assert.equal(badOutcome.data.error.code, "INVALID_OUTCOME");

    const badSince = await fetchJson<{ error: { code: string } }>(
      baseUrl,
      "/api/nakama/replays?sinceMs=-5",
    );
    assert.equal(badSince.status, 400);
    assert.equal(badSince.data.error.code, "INVALID_SINCE_MS");

    const badRange = await fetchJson<{ error: { code: string } }>(
      baseUrl,
      "/api/nakama/replays?sinceMs=9000&untilMs=1000",
    );
    assert.equal(badRange.status, 400);
    assert.equal(badRange.data.error.code, "INVALID_SINCE_MS");

    // 6. POST /api/nakama/ops/prune-rooms (bounds, pagination, cache clear, CSRF/GET rejection)
    const getPrune = await fetchJson<{ error: { code: string } }>(
      baseUrl,
      "/api/nakama/ops/prune-rooms",
    );
    assert.equal(getPrune.status, 404);
    assert.equal(pruneCalls, 0);

    const csrfPrune = await fetchJson<{ error: { code: string } }>(
      baseUrl,
      "/api/nakama/ops/prune-rooms",
      {
        method: "POST",
        headers: { Origin: "https://evil.example" },
        body: JSON.stringify({ maxDeletes: 10 }),
      },
    );
    assert.equal(csrfPrune.status, 403);
    assert.equal(csrfPrune.data.error.code, "CSRF_ORIGIN_REJECTED");
    assert.equal(pruneCalls, 0);

    for (const invalidBody of [
      { maxDeletes: 0 },
      { maxDeletes: 101 },
      { finishedTtlMs: -1 },
      { roomCursor: "line1\nline2" },
    ]) {
      const badPrune = await fetchJson<{ error: { code: string } }>(
        baseUrl,
        "/api/nakama/ops/prune-rooms",
        { method: "POST", body: JSON.stringify(invalidBody) },
      );
      assert.equal(badPrune.status, 422);
      assert.equal(badPrune.data.error.code, "VALIDATION_ERROR");
      assert.equal(pruneCalls, 0);
    }

    const okPrune = await fetchJson<NakamaPruneRoomsResult>(
      baseUrl,
      "/api/nakama/ops/prune-rooms",
      {
        method: "POST",
        body: JSON.stringify({
          finishedTtlMs: 3600_000,
          abandonedTtlMs: 600_000,
          maxDeletes: 50,
          roomCursor: "cur-r1",
          seriesCursor: "cur-s1",
        }),
      },
    );
    assert.equal(okPrune.status, 200);
    assert.equal(pruneCalls, 1);
    assert.deepEqual(lastPrunePayload, {
      finishedTtlMs: 3600_000,
      abandonedTtlMs: 600_000,
      maxDeletes: 50,
      roomCursor: "cur-r1",
      seriesCursor: "cur-s1",
    });
    assert.deepEqual(okPrune.data, {
      deletedRooms: 4,
      deletedSeries: 2,
      scanned: 20,
      roomCursor: "next-room-cur",
      seriesCursor: "next-ser-cur",
    });

    // prune-rooms cleared metricsCache -> next metrics call hits Nakama and redacts serverKey on failure
    metricsStatusToReturn = 500;
    const mErr = await fetchJson<{ error: { code: string; message: string } }>(
      baseUrl,
      "/api/nakama/metrics",
    );
    assert.equal(mErr.status, 502);
    assert.equal(mErr.data.error.code, "NAKAMA_RPC_HTTP_ERROR");
    assert.equal(metricsCalls, 3);
    assert.equal(mErr.data.error.message.includes(secretKey), false);
    assert.match(mErr.data.error.message, /\[REDACTED\]/);

    // Verify GET /api/health?detail=1 and /api/doctor never mutate or trigger prune-rooms
    const hBefore = healthCalls;
    const hRes = await fetchJson(baseUrl, "/api/health?detail=1");
    assert.equal(hRes.status, 200);
    const dRes = await fetchJson(baseUrl, "/api/doctor");
    assert.equal(dRes.status, 200);
    assert.equal(healthCalls, hBefore);
    assert.equal(pruneCalls, 1);

    // Also verify callNakamaRpc direct errorCode propagation
    const errRes = await callNakamaRpc(
      {
        httpUrl: `http://127.0.0.1:${nkPort}`,
        consoleUrl: "http://127.0.0.1:7351",
        serverKey: secretKey,
      },
      "tcg_series_recover",
      { seriesCode: "ACTIVE1" },
    ).catch((e: unknown) => e);
    assert.ok(errRes instanceof StudioError);
    assert.equal(errRes.statusCode, 409);
    assert.equal(errRes.code, "SERIES_ALREADY_STARTED");
  });

  test("Wave 12 live NAS findings: stage-packs contentSha256 freshness, container studio-runtime ok vs warn, and STUDIO_ALLOWED_HOSTS comma tolerance", async (t) => {
    const prevBindHost = process.env.STUDIO_BIND_HOST;
    const prevAllowedHosts = process.env.STUDIO_ALLOWED_HOSTS;
    const prevStudioContainer = process.env.STUDIO_CONTAINER;
    t.after(() => {
      if (prevBindHost === undefined) delete process.env.STUDIO_BIND_HOST;
      else process.env.STUDIO_BIND_HOST = prevBindHost;
      if (prevAllowedHosts === undefined)
        delete process.env.STUDIO_ALLOWED_HOSTS;
      else process.env.STUDIO_ALLOWED_HOSTS = prevAllowedHosts;
      if (prevStudioContainer === undefined)
        delete process.env.STUDIO_CONTAINER;
      else process.env.STUDIO_CONTAINER = prevStudioContainer;
    });

    const nasRoot = fs.mkdtempSync(path.join(tmpRoot, "w12-nas-"));
    const packDir = path.join(nasRoot, "packs", "demo-stage");
    fs.mkdirSync(path.join(packDir, "cards"), { recursive: true });
    fs.mkdirSync(path.join(packDir, "dist"), { recursive: true });
    fs.mkdirSync(path.join(nasRoot, ".local-packs", "demo-stage"), {
      recursive: true,
    });

    const manifest = {
      schema: "tcg-pack-manifest-1",
      packId: "demo-stage",
      packVersion: "1.0.0",
      engineCompat: {
        protocolVersion: "tcg-platform-v1",
        minSdkVersion: "1.0.0",
      },
      name: { en: "Stage Match Pack" },
      locales: ["en"],
      defaultLocale: "en",
      boardFile: "board.json",
      cardFiles: ["cards.json"],
      rulesEntry: "dist/rules.es5.js",
      deckFormats: [],
      presets: [],
    };
    const stageOrderFiles: Record<string, string> = {
      "manifest.json": JSON.stringify(manifest),
      "board.json": JSON.stringify({ layoutMode: "1v1", cardZones: [] }),
      "catalog.json": "[]",
      "client-pack.json": JSON.stringify({ packId: "demo-stage", v: 1 }),
      "rules.es5.js": "exports.pack = { id: 'demo-stage' };\n",
    };
    fs.writeFileSync(
      path.join(packDir, "manifest.json"),
      stageOrderFiles["manifest.json"]!,
    );
    fs.writeFileSync(
      path.join(packDir, "board.json"),
      stageOrderFiles["board.json"]!,
    );
    fs.writeFileSync(path.join(packDir, "cards.json"), "[]");

    // Compute contentSha256 using exact scripts/stage-packs.mjs framing & order
    const stageHasher = crypto.createHash("sha256");
    for (const [name, text] of Object.entries(stageOrderFiles)) {
      const buf = Buffer.from(text, "utf8");
      fs.writeFileSync(path.join(packDir, "dist", name), buf);
      fs.writeFileSync(
        path.join(nasRoot, ".local-packs", "demo-stage", name),
        buf,
      );
      stageHasher.update(`${name}\0${buf.length}\0`);
      stageHasher.update(buf);
    }
    fs.writeFileSync(
      path.join(nasRoot, ".local-packs", "index.json"),
      JSON.stringify({
        schema: "tcg-packs-index-1",
        packs: [
          {
            packId: "demo-stage",
            packVersion: "1.0.0",
            manifestPath: "packs/demo-stage/manifest.json",
            rulesPath: "packs/demo-stage/rules.es5.js",
            contentSha256: stageHasher.digest("hex"),
          },
        ],
      }),
    );

    process.env.STUDIO_CONTAINER = "1";
    process.env.STUDIO_BIND_HOST = "0.0.0.0";
    process.env.STUDIO_ALLOWED_HOSTS = ",example.test,,studio:4173,studio,";

    const nasApp = createStudioApp({
      platformRoot: nasRoot,
      externalPacksRoot: null,
      settingsFile: path.join(nasRoot, ".studio.local.json"),
    });
    const nasStarted = await nasApp.start(0, "127.0.0.1");
    t.after(async () => {
      await nasApp.close();
    });

    // 1. Comma-tolerant STUDIO_ALLOWED_HOSTS admits studio:4173 & studio, blocks evil.example
    const hostOkPort = await new Promise<number>((resolve, reject) => {
      http
        .get(
          `${nasStarted.url}/api/health`,
          { headers: { Host: "studio:4173" } },
          (res) => {
            res.resume();
            resolve(res.statusCode ?? 0);
          },
        )
        .on("error", reject);
    });
    assert.equal(hostOkPort, 200);

    const hostOkBare = await new Promise<number>((resolve, reject) => {
      http
        .get(
          `${nasStarted.url}/api/health`,
          { headers: { Host: "studio" } },
          (res) => {
            res.resume();
            resolve(res.statusCode ?? 0);
          },
        )
        .on("error", reject);
    });
    assert.equal(hostOkBare, 200);

    const hostBad = await new Promise<number>((resolve, reject) => {
      http
        .get(
          `${nasStarted.url}/api/health`,
          { headers: { Host: "rogue.example:4173" } },
          (res) => {
            res.resume();
            resolve(res.statusCode ?? 0);
          },
        )
        .on("error", reject);
    });
    assert.equal(hostBad, 403);

    // 2. stage-packs contentSha256 yields stagingStatus="fresh" and container studio-runtime="ok"
    const docOk = await fetchJson<DoctorReport>(nasStarted.url, "/api/doctor");
    assert.equal(docOk.status, 200);
    assert.equal(
      docOk.data.packs.find((p) => p.packId === "demo-stage")?.stagingStatus,
      "fresh",
    );
    assert.equal(
      docOk.data.checks.find((c) => c.id === "staged-packs")?.status,
      "ok",
    );
    assert.equal(
      docOk.data.checks.find((c) => c.id === "studio-runtime")?.status,
      "ok",
    );

    // 3. Single-byte change to client-pack.json marks staged-packs stale
    fs.writeFileSync(
      path.join(nasRoot, ".local-packs", "demo-stage", "client-pack.json"),
      JSON.stringify({ packId: "demo-stage", v: 2 }),
    );
    const docStale = await fetchJson<DoctorReport>(
      nasStarted.url,
      "/api/doctor",
    );
    assert.equal(
      docStale.data.packs.find((p) => p.packId === "demo-stage")?.stagingStatus,
      "stale",
    );
    assert.equal(
      docStale.data.checks.find((c) => c.id === "staged-packs")?.status,
      "warn",
    );

    // 4. Read-only pack in container mode still keeps studio-runtime="ok" when settings & hosts are configured
    if (process.geteuid?.() !== 0) {
      fs.chmodSync(packDir, 0o555);
      t.after(() => {
        if (fs.existsSync(packDir)) fs.chmodSync(packDir, 0o755);
      });
      const docRoContainer = await fetchJson<DoctorReport>(
        nasStarted.url,
        "/api/doctor",
      );
      assert.equal(docRoContainer.data.runtime?.readOnlyPacksCount, 1);
      assert.equal(
        docRoContainer.data.checks.find((c) => c.id === "studio-runtime")
          ?.status,
        "ok",
      );
      fs.chmodSync(packDir, 0o755);
    }

    // 5. Empty STUDIO_ALLOWED_HOSTS with non-loopback STUDIO_BIND_HOST warns on studio-runtime
    process.env.STUDIO_ALLOWED_HOSTS = "";
    const docInsecure = await fetchJson<DoctorReport>(
      nasStarted.url,
      "/api/doctor",
    );
    assert.equal(
      docInsecure.data.checks.find((c) => c.id === "studio-runtime")?.status,
      "warn",
    );
  });

  test("Wave 13 SSE, JobManager Reaper & UTF-8 Subprocess Hardening", async (t) => {
    // 1. formatSseFrame discriminated formatting
    const snapFrame = formatSseFrame({
      id: 42,
      event: "snapshot",
      data: {
        jobId: "job-1",
        status: "running",
        exitCode: null,
        output: "hi",
        offset: 42,
        resumed: false,
      },
    });
    assert.match(snapFrame, /^id: 42\nevent: snapshot\ndata: /);
    assert.ok(snapFrame.endsWith("\n\n"));

    const chunkFrame = formatSseFrame({
      id: 45,
      event: "chunk",
      data: { chunk: "abc", offset: 45 },
    });
    assert.match(chunkFrame, /^id: 45\nevent: chunk\n/);

    const doneFrame = formatSseFrame({
      event: "done",
      data: { status: "succeeded", exitCode: 0 },
    });
    assert.match(doneFrame, /^event: done\ndata: /);

    const shutdownFrame = formatSseFrame({
      event: "shutdown",
      data: { reason: "shutdown" },
    });
    assert.match(shutdownFrame, /^event: shutdown\ndata: /);

    // 2. Partial UTF-8 multi-byte tail trimming in runSubprocess capture
    const utf8Proc = await runSubprocess(
      process.execPath,
      ["-e", 'process.stdout.write(Buffer.from("a😀", "utf8"));'],
      { cwd: platformRoot, timeoutMs: 5000, maxOutputBytes: 3 },
    );
    assert.equal(utf8Proc.exitCode, 0);
    assert.equal(utf8Proc.stdout, "a\n[output truncated]");
    assert.equal(utf8Proc.stdout.includes("\uFFFD"), false);

    // 3. SIGTERM -> 2s -> SIGKILL escalation & JobManager finishedAt TTL reaper
    const jm = new JobManager();
    const trapChild = jm.startJob({
      task: "wave13-trap-term",
      label: "Trap SIGTERM",
      executable: process.execPath,
      args: [
        "-e",
        "process.on('SIGTERM', () => {}); console.log('PID=' + process.pid); setInterval(() => {}, 1000);",
      ],
      cwd: platformRoot,
      timeoutMs: 15_000,
    });
    let trappedPid = 0;
    for (let i = 0; i < 60; i++) {
      const cur = jm.getJob(trapChild.jobId);
      const m = /PID=(\d+)/.exec(cur?.output ?? "");
      if (m) {
        trappedPid = Number.parseInt(m[1]!, 10);
        break;
      }
      if (cur && cur.status !== "running") {
        assert.fail(
          `trapChild exited prematurely (${cur.status}, code=${cur.exitCode}): ${cur.output}`,
        );
      }
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.ok(trappedPid > 0);
    jm.cancelJob(trapChild.jobId);
    assert.equal(jm.getJob(trapChild.jobId)?.status, "failed");
    assert.match(jm.getJob(trapChild.jobId)?.output ?? "", /\[cancelled\]/);
    // SIGKILL fires after 2s escalation; poll until OS reaps child
    let dead = false;
    for (let i = 0; i < 40; i++) {
      try {
        process.kill(trappedPid, 0);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ESRCH") {
          dead = true;
          break;
        }
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal(dead, true);

    // Populate > 10 finished jobs and verify reaper keeps >= 10 while trimming expired beyond TTL
    for (let i = 0; i < 12; i++) {
      const j = jm.startJob({
        task: `quick-${i}`,
        label: `Quick ${i}`,
        executable: process.execPath,
        args: ["-e", "process.exit(0)"],
        cwd: platformRoot,
        timeoutMs: 5000,
      });
      for (let w = 0; w < 40; w++) {
        if (jm.getJob(j.jobId)?.status !== "running") break;
        await new Promise((r) => setTimeout(r, 20));
      }
    }
    assert.ok(jm.listJobs().length >= 12);
    jm.reapStaleJobs(Date.now() + 2 * 60 * 60 * 1000, 60 * 60 * 1000);
    assert.equal(jm.listJobs().length, 10);
    jm.shutdown();

    // 4. Child env secret stripping for custom pack hooks & client disconnect abort on test-card/audit
    const savedNakamaKey = process.env.NAKAMA_SERVER_KEY;
    const savedLlmKey = process.env.STUDIO_LLM_API_KEY;
    const savedCustomKey = process.env.TCG_LLM_HOOK_SECRET_W13;
    process.env.NAKAMA_SERVER_KEY = "leak-nakama-secret-123";
    process.env.STUDIO_LLM_API_KEY = "leak-llm-secret-456";
    process.env.TCG_LLM_HOOK_SECRET_W13 = "leak-custom-secret-789";
    t.after(() => {
      if (savedNakamaKey === undefined) delete process.env.NAKAMA_SERVER_KEY;
      else process.env.NAKAMA_SERVER_KEY = savedNakamaKey;
      if (savedLlmKey === undefined) delete process.env.STUDIO_LLM_API_KEY;
      else process.env.STUDIO_LLM_API_KEY = savedLlmKey;
      if (savedCustomKey === undefined)
        delete process.env.TCG_LLM_HOOK_SECRET_W13;
      else process.env.TCG_LLM_HOOK_SECRET_W13 = savedCustomKey;
    });

    const isolatedEnv = buildIsolatedHookEnv(undefined, [
      "TCG_LLM_HOOK_SECRET_W13",
    ]);
    assert.equal(isolatedEnv.NAKAMA_SERVER_KEY, undefined);
    assert.equal(isolatedEnv.STUDIO_LLM_API_KEY, undefined);
    assert.equal(isolatedEnv.TCG_LLM_HOOK_SECRET_W13, undefined);

    const isoRoot = fs.mkdtempSync(path.join(os.tmpdir(), "tcg-w13-hook-"));
    t.after(() => fs.rmSync(isoRoot, { recursive: true, force: true }));
    const hookPackDir = path.join(isoRoot, "packs", "hook-sec");
    createFixturePack(hookPackDir, { packId: "hook-sec" });
    fs.writeFileSync(
      path.join(hookPackDir, "audit-probe.mjs"),
      "console.log(JSON.stringify({ nakama: Boolean(process.env.NAKAMA_SERVER_KEY), llm: Boolean(process.env.STUDIO_LLM_API_KEY), custom: Boolean(process.env.TCG_LLM_HOOK_SECRET_W13) }));\n",
    );
    fs.writeFileSync(
      path.join(hookPackDir, "sleep-probe.mjs"),
      "setTimeout(() => console.log('late'), 5000);\n",
    );
    fs.writeFileSync(
      path.join(hookPackDir, "studio.config.json"),
      JSON.stringify({
        schema: "tcg-pack-studio-1",
        packId: "hook-sec",
        commands: {
          audit: "node audit-probe.mjs",
          test: "node sleep-probe.mjs",
        },
      }),
    );
    const isoApp = createStudioApp({
      platformRoot: isoRoot,
      externalPacksRoot: null,
      settingsFile: path.join(isoRoot, ".studio.local.json"),
    });
    const isoStarted = await isoApp.start(0, "127.0.0.1");
    t.after(() => isoApp.close());

    await fetchJson(isoStarted.url, "/api/settings", {
      method: "PUT",
      body: JSON.stringify({
        llm: { apiKeyEnv: "TCG_LLM_HOOK_SECRET_W13" },
      }),
    });
    await fetchJson(isoStarted.url, "/api/packs/hook-sec/trust", {
      method: "POST",
      body: JSON.stringify({ trusted: true }),
    });
    const auditRes = await fetchJson<PackAuditReport>(
      isoStarted.url,
      "/api/packs/hook-sec/audit",
      { method: "POST", body: JSON.stringify({}) },
    );
    assert.equal(auditRes.status, 200);
    assert.deepEqual(auditRes.data.customAudit?.parsed, {
      nakama: false,
      llm: false,
      custom: false,
    });

    // Abort in-flight test-card HTTP request -> child stops fast
    const ac = new AbortController();
    const tAbortStart = Date.now();
    setTimeout(() => ac.abort(), 80);
    await assert.rejects(() =>
      fetch(`${isoStarted.url}/api/packs/hook-sec/authoring/test-card`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cardId: "FX-001" }),
        signal: ac.signal,
      }),
    );
    assert.ok(Date.now() - tAbortStart < 2000);
  });

  test("Wave 13 HTTP Security Boundary, Rate Bounds & Corrupt .studio.local.json Recovery", async (t) => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "tcg-w13-sec-"));
    t.after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));
    const secPackDir = path.join(tmpRoot, "packs", "sec-pack");
    createFixturePack(secPackDir, { packId: "sec-pack" });

    const settingsFile = path.join(tmpRoot, ".studio.local.json");
    const app = createStudioApp({
      platformRoot: tmpRoot,
      externalPacksRoot: null,
      settingsFile,
      rateLimit: {
        windowMs: 10_000,
        maxRequests: 2,
        mutatingMaxRequests: 20,
      },
    });
    const started = await app.start(0, "127.0.0.1");
    t.after(() => app.close());

    // 1. Oversized Content-Length rejected immediately before chunk read
    const oversizeRes = await new Promise<{ status: number; code: string }>(
      (resolve, reject) => {
        const u = new URL(`${started.url}/api/settings`);
        const req = http.request(
          {
            hostname: u.hostname,
            port: u.port,
            path: u.pathname,
            method: "PUT",
            headers: {
              "Content-Type": "application/json",
              "Content-Length": String(2 * 1024 * 1024),
            },
          },
          (res) => {
            const chunks: Buffer[] = [];
            res.on("data", (c) => chunks.push(c));
            res.on("end", () => {
              const body = JSON.parse(
                Buffer.concat(chunks).toString("utf8"),
              ) as { error: { code: string } };
              resolve({ status: res.statusCode ?? 0, code: body.error.code });
            });
          },
        );
        req.on("error", reject);
        req.write('{"x":1}');
        req.end();
      },
    );
    assert.equal(oversizeRes.status, 413);
    assert.equal(oversizeRes.code, "PAYLOAD_TOO_LARGE");

    // 2. validateCardIdArray (> 2000), agent-batch/import (> 2000 items), /cards query length bounds
    const tooManyIds = Array.from({ length: 2001 }, (_, i) => `C-${i}`);
    const batchVerifyCap = await fetchJson<{ error: { code: string } }>(
      started.url,
      "/api/packs/sec-pack/drafts/batch-verify",
      { method: "POST", body: JSON.stringify({ cardIds: tooManyIds }) },
    );
    assert.equal(batchVerifyCap.status, 422);
    assert.equal(batchVerifyCap.data.error.code, "VALIDATION_ERROR");

    const importCap = await fetchJson<{ error: { code: string } }>(
      started.url,
      "/api/packs/sec-pack/authoring/agent-batch/import",
      {
        method: "POST",
        body: JSON.stringify({
          items: Array.from({ length: 2001 }, (_, i) => ({
            cardId: `C-${i}`,
          })),
        }),
      },
    );
    assert.equal(importCap.status, 422);
    assert.equal(importCap.data.error.code, "VALIDATION_ERROR");

    const longQuery = await fetchJson<{ error: { code: string } }>(
      started.url,
      `/api/packs/sec-pack/cards?q=${"a".repeat(257)}`,
    );
    assert.equal(longQuery.status, 422);
    assert.equal(longQuery.data.error.code, "VALIDATION_ERROR");

    // 3. Cross-origin Referer rejected when Origin header is omitted
    const refererRejected = await fetch(
      `${started.url}/api/packs/sec-pack/trust`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Referer: "https://evil.example/app",
        },
        body: JSON.stringify({ trusted: true }),
      },
    );
    assert.equal(refererRejected.status, 403);
    const refBody = (await refererRejected.json()) as {
      error: { code: StudioErrorCode };
    };
    assert.equal(refBody.error.code, "CSRF_ORIGIN_REJECTED");

    // 4. Rate limiter (2 reqs allowed, 3rd -> 429 RATE_LIMITED + Retry-After, ignores X-Forwarded-For)
    for (let i = 0; i < 2; i++) {
      const r = await fetch(`${started.url}/api/nakama/ops/prune-rooms`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Forwarded-For": `203.0.113.${i + 10}`,
        },
        body: JSON.stringify({ maxDeletes: 0 }), // fails 422 validation after passing rate limit
      });
      assert.equal(r.status, 422);
    }
    const rateLimited = await fetch(
      `${started.url}/api/nakama/ops/prune-rooms`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Forwarded-For": "198.51.100.77",
        },
        body: JSON.stringify({}),
      },
    );
    assert.equal(rateLimited.status, 429);
    assert.ok(Number(rateLimited.headers.get("retry-after")) >= 1);
    const rlBody = (await rateLimited.json()) as {
      error: { code: StudioErrorCode };
    };
    assert.equal(rlBody.error.code, "RATE_LIMITED");

    // 5. Corrupt .studio.local.json quarantine (<= 3 backups retained, /api/doctor warning) + serialized trust
    fs.writeFileSync(settingsFile, "{corrupt-1");
    assert.equal(app.registry.listDiscoveredPacks().length, 1);
    const docQuarantine = await fetchJson<DoctorReport>(
      started.url,
      "/api/doctor",
    );
    assert.equal(docQuarantine.status, 200);
    const recCheck = docQuarantine.data.checks.find(
      (c) => c.id === "settings-recovery",
    );
    assert.ok(recCheck);
    assert.equal(recCheck.status, "warn");
    for (let k = 2; k <= 5; k++) {
      await new Promise((r) => setTimeout(r, 5));
      fs.writeFileSync(settingsFile, `{corrupt-${k}`);
      app.registry.getSettings();
    }
    const backups = fs
      .readdirSync(tmpRoot)
      .filter((f) => f.startsWith(".studio.local.json.corrupt."));
    assert.ok(backups.length >= 1 && backups.length <= 3);
    if (process.platform !== "win32") {
      const mode = fs.statSync(path.join(tmpRoot, backups[0]!)).mode & 0o777;
      assert.equal(mode, 0o600);
    }
  });

  test("Wave 13 Nakama Abort/Cause Separation, OpenAPI 3.1 Sync & Structured Audit Log", async (t) => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "tcg-w13-nakama-"));
    t.after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));
    createFixturePack(path.join(tmpRoot, "packs", "openapi-pack"), {
      packId: "openapi-pack",
    });

    let slowDelayMs = 0;
    let mockMode: "ok" | "forbidden" | "invalid_cursor" | "invalid_limit" =
      "ok";
    const nakamaMock = http.createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (url.pathname === "/v2/account/authenticate/device") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ token: "opaque-w13-jwt" }));
        return;
      }
      if (url.pathname === "/v2/rpc/tcg_health") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            payload: JSON.stringify({
              ok: true,
              value: {
                service: "nakama-test",
                caches: {
                  packCacheCount: 2,
                  packCacheMax: 64,
                  packCacheEvictions: 0,
                  checkpointCacheCount: 1,
                  checkpointCacheMax: 128,
                  checkpointCacheHits: 14,
                  checkpointCacheMisses: 3,
                  checkpointCacheEvictions: 1,
                },
                metrics: {
                  activeMatches: 1,
                  syncRateLimited: 0,
                  matchesInitialized: 10,
                  matchesCompleted: 9,
                  matchLoopMaxMs: 12,
                  waitingTimeoutForfeits: 0,
                  replaySaveFailures: 0,
                  seriesReportFailures: 0,
                  casRetries: 0,
                  staleLaunchRecoveries: 0,
                  seriesRestartRecoveries: 0,
                  packCacheHits: 5,
                  packCacheMisses: 1,
                  matchLoopCount: 25,
                  matchLoopTotalMs: 120,
                  matchLoopDurationBuckets: {
                    boundsSec: [0.005, 0.015, 0.05],
                    cumulativeCounts: [10, 20, 25],
                    count: 25,
                    sumSec: 0.12,
                  },
                  emptyAbandonedCloses: 2,
                  watchdogTerminations: 1,
                  opsRoomsPruned: 4,
                  opsSeriesPruned: 2,
                  packHotReloads: 3,
                  packReloadFailures: 1,
                  packs: {
                    "openapi-pack": {
                      loaded: true,
                      loadCount: 2,
                      contentSha256: "a".repeat(64),
                    },
                  },
                },
              },
            }),
          }),
        );
        return;
      }
      if (url.pathname === "/v2/rpc/tcg_metrics") {
        res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("# TYPE tcg_up gauge\ntcg_up 1\n");
        return;
      }
      if (url.pathname === "/v2/rpc/tcg_list_packs") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            payload: JSON.stringify({ ok: true, value: { packs: [] } }),
          }),
        );
        return;
      }
      if (url.pathname === "/v2/rpc/tcg_ops_prune_replays") {
        const respond = () => {
          if (mockMode === "forbidden") {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(
              JSON.stringify({
                payload: JSON.stringify({
                  ok: false,
                  errorCode: "FORBIDDEN",
                  error: "FORBIDDEN: operator only",
                }),
              }),
            );
            return;
          }
          if (mockMode === "invalid_cursor") {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(
              JSON.stringify({
                payload: JSON.stringify({
                  ok: false,
                  errorCode: "INVALID_CURSOR",
                  error: "INVALID_CURSOR: bad cursor",
                }),
              }),
            );
            return;
          }
          if (mockMode === "invalid_limit") {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(
              JSON.stringify({
                payload: JSON.stringify({
                  ok: false,
                  errorCode: "INVALID_LIMIT",
                  error: "INVALID_LIMIT: bad limit",
                }),
              }),
            );
            return;
          }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              payload: JSON.stringify({
                ok: true,
                value: {
                  deletedOrphans: 2,
                  deletedExpired: 5,
                  scanned: 9,
                  cursor: "next-cur-2",
                },
              }),
            }),
          );
        };
        if (slowDelayMs > 0) setTimeout(respond, slowDelayMs);
        else respond();
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) =>
      nakamaMock.listen(0, "127.0.0.1", resolve),
    );
    t.after(() => new Promise<void>((r) => nakamaMock.close(() => r())));
    const nakamaAddr = nakamaMock.address() as AddressInfo;

    const auditEvents: Array<Record<string, unknown>> = [];
    const app = createStudioApp({
      platformRoot: tmpRoot,
      externalPacksRoot: null,
      settingsFile: path.join(tmpRoot, ".studio.local.json"),
      logger: (ev) => auditEvents.push(ev),
    });
    const started = await app.start(0, "127.0.0.1");
    t.after(() => app.close());

    await fetchJson(started.url, "/api/settings", {
      method: "PUT",
      body: JSON.stringify({
        nakama: {
          httpUrl: `http://127.0.0.1:${nakamaAddr.port}`,
          serverKey: "secret-nakama-key-w13",
        },
      }),
    });

    // 1. callNakamaRpc caller AbortSignal -> 408 REQUEST_ABORTED with .cause; HTTP sendError strips .cause
    const cfg = app.registry.getSettings().nakama;
    slowDelayMs = 400;
    const ac = new AbortController();
    setTimeout(() => ac.abort(new Error("caller-cancelled")), 40);
    await assert.rejects(
      () => callNakamaRpc(cfg, "tcg_ops_prune_replays", {}, false, ac.signal),
      (err: unknown) => {
        assert.ok(err instanceof StudioError);
        assert.equal(err.statusCode, 408);
        assert.equal(err.code, "REQUEST_ABORTED");
        assert.ok(err.cause !== undefined);
        return true;
      },
    );
    slowDelayMs = 0;

    // 2. FORBIDDEN & INVALID_CURSOR upstream propagation (zero internal cause leaked over HTTP)
    mockMode = "forbidden";
    const forbRes = await fetchJson<{
      error: { code: StudioErrorCode; cause?: unknown };
    }>(started.url, "/api/nakama/ops/prune-replays", {
      method: "POST",
      body: JSON.stringify({ maxDeletes: 10 }),
    });
    assert.equal(forbRes.status, 403);
    assert.equal(forbRes.data.error.code, "FORBIDDEN");
    assert.equal("cause" in forbRes.data.error, false);

    mockMode = "invalid_cursor";
    const badCursorRes = await fetchJson<{ error: { code: StudioErrorCode } }>(
      started.url,
      "/api/nakama/ops/prune-replays",
      { method: "POST", body: JSON.stringify({ maxDeletes: 10 }) },
    );
    assert.equal(badCursorRes.status, 400);
    assert.equal(badCursorRes.data.error.code, "INVALID_CURSOR");
    mockMode = "ok";

    // Local validation on prune-replays + CSRF GET refusal + success mapping
    const getPrune = await fetchJson<{ error: { code: StudioErrorCode } }>(
      started.url,
      "/api/nakama/ops/prune-replays",
    );
    assert.equal(getPrune.status, 404);

    const badMaxDel = await fetchJson<{ error: { code: StudioErrorCode } }>(
      started.url,
      "/api/nakama/ops/prune-replays",
      { method: "POST", body: JSON.stringify({ maxDeletes: 101 }) },
    );
    assert.equal(badMaxDel.status, 400);
    assert.equal(badMaxDel.data.error.code, "INVALID_LIMIT");

    const badMaxAge = await fetchJson<{ error: { code: StudioErrorCode } }>(
      started.url,
      "/api/nakama/ops/prune-replays",
      { method: "POST", body: JSON.stringify({ maxAgeMs: -1 }) },
    );
    assert.equal(badMaxAge.status, 400);
    assert.equal(badMaxAge.data.error.code, "INVALID_MAX_AGE_MS");

    const pruneOk = await fetchJson<NakamaPruneReplaysResult>(
      started.url,
      "/api/nakama/ops/prune-replays",
      {
        method: "POST",
        body: JSON.stringify({ maxAgeMs: 60_000, maxDeletes: 25 }),
      },
    );
    assert.equal(pruneOk.status, 200);
    assert.deepEqual(pruneOk.data, {
      deletedReplays: 7,
      orphanDeletes: 2,
      expiredDeletes: 5,
      scanned: 9,
      cursor: "next-cur-2",
    });

    // 3. GET /api/nakama/status parses Wave 13 caches + metrics fields
    const nakStatus = await fetchJson<NakamaStatusReport>(
      started.url,
      "/api/nakama/status",
    );
    assert.equal(nakStatus.status, 200);
    assert.equal(nakStatus.data.caches?.checkpointCacheHits, 14);
    assert.equal(nakStatus.data.caches?.checkpointCacheEvictions, 1);
    assert.equal(nakStatus.data.metrics?.matchLoopCount, 25);
    assert.deepEqual(nakStatus.data.metrics?.matchLoopDurationBuckets, {
      boundsSec: [0.005, 0.015, 0.05],
      cumulativeCounts: [10, 20, 25],
      count: 25,
      sumSec: 0.12,
    });
    assert.equal(nakStatus.data.metrics?.packHotReloads, 3);
    assert.equal(nakStatus.data.metrics?.packReloadFailures, 1);
    assert.equal(
      nakStatus.data.metrics?.packs["openapi-pack"]?.contentSha256,
      "a".repeat(64),
    );

    // 4. GET /api/openapi.json offline OpenAPI 3.1.0 + ETag/304 + zero route drift vs server/index.ts
    const specFirst = await fetch(`${started.url}/api/openapi.json`);
    assert.equal(specFirst.status, 200);
    const etag = specFirst.headers.get("etag");
    assert.ok(etag);
    const specJson = (await specFirst.json()) as {
      openapi: string;
      paths: Record<string, Record<string, unknown>>;
      components: {
        schemas: Record<
          string,
          {
            type?: string;
            required?: string[];
            properties?: Record<string, Record<string, unknown>>;
          }
        >;
      };
    };
    assert.equal(specJson.openapi, "3.1.0");
    for (const [m, p] of OPENAPI_ROUTE_SPECS) {
      assert.ok(
        specJson.paths[p]?.[m],
        `OpenAPI missing declared route ${m.toUpperCase()} ${p}`,
      );
    }
    assert.deepEqual(specJson, getOpenApiSpec());
    // Assert every $ref resolves cleanly and enums match doctor-service constants
    const visitRefs = (node: unknown): void => {
      if (!node || typeof node !== "object") return;
      if (Array.isArray(node)) {
        for (const item of node) visitRefs(item);
        return;
      }
      const rec = node as Record<string, unknown>;
      if (typeof rec.$ref === "string") {
        const prefix = "#/components/schemas/";
        assert.ok(rec.$ref.startsWith(prefix), `Unexpected $ref ${rec.$ref}`);
        const key = rec.$ref.slice(prefix.length);
        assert.ok(
          specJson.components.schemas[key],
          `Missing OpenAPI component schema ${key}`,
        );
      }
      for (const val of Object.values(rec)) visitRefs(val);
    };
    visitRefs(specJson.paths);
    visitRefs(specJson.components);
    assert.deepEqual(
      specJson.components.schemas.DoctorRun?.properties?.task?.enum,
      [...PLATFORM_TASK_NAMES, ...PACK_TASK_NAMES],
    );
    assert.deepEqual(
      specJson.components.schemas.JobRecord?.properties?.status?.enum,
      ["running", "succeeded", "failed"],
    );
    const indexSrc = fs.readFileSync(
      path.resolve(import.meta.dirname, "..", "server", "index.ts"),
      "utf8",
    );
    for (const m of indexSrc.matchAll(/pathname === "(\/api\/[^"]+)"/g)) {
      const literalRoute = m[1]!;
      assert.ok(
        specJson.paths[literalRoute],
        `server/index.ts literal route ${literalRoute} missing from OpenAPI`,
      );
    }
    for (const [, p] of OPENAPI_ROUTE_SPECS) {
      const staticSegs = p
        .split("/")
        .filter((s) => s !== "" && s !== "api" && !s.startsWith("{"));
      for (const seg of staticSegs) {
        assert.ok(
          indexSrc.includes(seg),
          `OpenAPI path ${p} missing segment ${seg} in server/index.ts`,
        );
      }
    }
    const spec304 = await fetch(`${started.url}/api/openapi.json`, {
      headers: { "If-None-Match": etag },
    });
    assert.equal(spec304.status, 304);
    const headOpenApi = await fetch(`${started.url}/api/openapi.json`, {
      method: "HEAD",
    });
    assert.equal(headOpenApi.status, 200);
    assert.equal(headOpenApi.headers.get("etag"), etag);
    assert.ok(Number(headOpenApi.headers.get("content-length")) > 100);
    assert.equal(await headOpenApi.text(), "");
    assert.equal(
      (
        await fetch(`${started.url}/api/openapi.json`, {
          headers: { "If-None-Match": `"other", ${etag}` },
        })
      ).status,
      304,
    );
    assert.equal(
      (
        await fetch(`${started.url}/api/openapi.json`, {
          headers: { "If-None-Match": `'"a,b"', ${etag}` },
        })
      ).status,
      304,
    );
    assert.equal(
      (
        await fetch(`${started.url}/api/openapi.json`, {
          headers: { "If-None-Match": etag.replace(/^W\//, "") },
        })
      ).status,
      304,
    );
    assert.equal(
      (
        await fetch(`${started.url}/api/openapi.json`, {
          headers: { "If-None-Match": "*" },
        })
      ).status,
      304,
    );
    assert.equal(
      (
        await fetch(`${started.url}/api/openapi.json`, {
          headers: { "If-None-Match": '"stale"' },
        })
      ).status,
      200,
    );
    assert.equal(
      (
        await fetch(`${started.url}/api/openapi.json`, {
          headers: { "If-None-Match": `W/ ${etag.slice(2)}` },
        })
      ).status,
      200,
    );
    // Live schema doc-test checks against OpenAPI components
    const assertMatchesComponent = (
      schemaName: string,
      payload: Record<string, unknown>,
    ) => {
      const schema = specJson.components.schemas[schemaName];
      assert.ok(schema, `Missing schema ${schemaName}`);
      for (const reqKey of schema.required ?? []) {
        assert.notEqual(
          payload[reqKey],
          undefined,
          `${schemaName} missing required field ${reqKey}`,
        );
      }
      for (const [propKey, propSchema] of Object.entries(
        schema.properties ?? {},
      )) {
        const val = payload[propKey];
        if (val === undefined) continue;
        if (propSchema.type === "string") assert.equal(typeof val, "string");
        else if (propSchema.type === "boolean")
          assert.equal(typeof val, "boolean");
        else if (propSchema.type === "integer")
          assert.ok(typeof val === "number" && Number.isInteger(val));
        else if (propSchema.type === "array") assert.ok(Array.isArray(val));
        else if (propSchema.type === "object")
          assert.ok(val !== null && typeof val === "object");
      }
    };
    const [healthLive, settingsLive, docLive, packLive] = await Promise.all([
      fetchJson<Record<string, unknown>>(started.url, "/api/health?detail=1"),
      fetchJson<Record<string, unknown>>(started.url, "/api/settings"),
      fetchJson<Record<string, unknown>>(started.url, "/api/doctor"),
      fetchJson<Record<string, unknown>>(
        started.url,
        "/api/packs/openapi-pack",
      ),
    ]);
    assertMatchesComponent("HealthReport", healthLive.data);
    assertMatchesComponent("PublicStudioSettings", settingsLive.data);
    assertMatchesComponent("DoctorReport", docLive.data);
    assertMatchesComponent("PackDetail", packLive.data);
    assertMatchesComponent("NakamaStatusReport", nakStatus.data as never);
    const errLive = await fetchJson<Record<string, unknown>>(
      started.url,
      "/api/packs/nonexistent-pack-w15",
    );
    assert.equal(errLive.status, 404);
    assertMatchesComponent("ApiErrorBody", errLive.data);
    const headMetrics = await fetch(`${started.url}/api/nakama/metrics`, {
      method: "HEAD",
    });
    assert.equal(headMetrics.status, 200);
    assert.equal(
      headMetrics.headers.get("content-type"),
      "text/plain; version=0.0.4; charset=utf-8",
    );
    assert.ok(Number(headMetrics.headers.get("content-length")) > 0);
    assert.equal(await headMetrics.text(), "");

    // 5. Structured audit log + validated X-Request-Id + zero secret query leakage
    auditEvents.length = 0;
    const echoed = await fetch(
      `${started.url}/api/health?http_key=never-leak-secret&token=tok123`,
      { headers: { "X-Request-Id": "trace-w13.42" } },
    );
    assert.equal(echoed.status, 200);
    assert.equal(echoed.headers.get("x-request-id"), "trace-w13.42");

    const invalidReqId = await fetch(`${started.url}/api/health`, {
      headers: { "X-Request-Id": "bad id/with spaces!" },
    });
    assert.equal(invalidReqId.status, 200);
    const generatedId = invalidReqId.headers.get("x-request-id") ?? "";
    assert.notEqual(generatedId, "bad id/with spaces!");
    assert.match(generatedId, /^[a-zA-Z0-9._-]{1,64}$/);

    const loggedHealth = auditEvents.find(
      (e) => e.requestId === "trace-w13.42",
    );
    assert.ok(loggedHealth);
    assert.equal(loggedHealth.path, "/api/health");
    assert.equal(
      JSON.stringify(auditEvents).includes("never-leak-secret"),
      false,
    );
  });

  test("Wave 13 Multi-Pack Caches, evictPackCaches, 3-Way stagedPacks Drift & LLM Prompt-Cache / Partial Batch Resilience", async (t) => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "tcg-w13-cache-"));
    t.after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));
    createFixturePack(path.join(tmpRoot, "packs", "base-pack"), {
      packId: "base-pack",
    });
    const mountedDir = path.join(tmpRoot, "external-mounted");
    createFixturePack(mountedDir, { packId: "mounted-pack" });
    const shadowDir = path.join(tmpRoot, "external-shadow");
    createFixturePack(shadowDir, { packId: "base-pack" });

    // Create dist/ and .local-packs/ with source + staged SHA drift + orphan staged pack
    const baseDistDir = path.join(tmpRoot, "packs", "base-pack", "dist");
    const baseStageDir = path.join(tmpRoot, ".local-packs", "base-pack");
    const orphanStageDir = path.join(tmpRoot, ".local-packs", "orphan-pack");
    fs.mkdirSync(baseDistDir, { recursive: true });
    fs.mkdirSync(baseStageDir, { recursive: true });
    fs.mkdirSync(orphanStageDir, { recursive: true });

    const manifestTxt = fs.readFileSync(
      path.join(tmpRoot, "packs", "base-pack", "manifest.json"),
      "utf8",
    );
    const boardTxt = fs.readFileSync(
      path.join(tmpRoot, "packs", "base-pack", "board.json"),
      "utf8",
    );
    fs.writeFileSync(path.join(baseDistDir, "manifest.json"), manifestTxt);
    fs.writeFileSync(path.join(baseDistDir, "board.json"), boardTxt);
    fs.writeFileSync(path.join(baseDistDir, "catalog.json"), "[]");
    fs.writeFileSync(path.join(baseDistDir, "client-pack.json"), "{}");
    fs.writeFileSync(
      path.join(baseDistDir, "rules.es5.js"),
      "exports.pack = { v: 2 };",
    );

    fs.writeFileSync(path.join(baseStageDir, "manifest.json"), manifestTxt);
    fs.writeFileSync(path.join(baseStageDir, "board.json"), boardTxt);
    fs.writeFileSync(path.join(baseStageDir, "catalog.json"), "[]");
    fs.writeFileSync(path.join(baseStageDir, "client-pack.json"), "{}");
    fs.writeFileSync(
      path.join(baseStageDir, "rules.es5.js"),
      "exports.pack = { v: 1 };",
    );

    fs.writeFileSync(
      path.join(orphanStageDir, "manifest.json"),
      JSON.stringify({ packId: "orphan-pack", packVersion: "0.2.0" }),
    );
    fs.writeFileSync(path.join(orphanStageDir, "board.json"), boardTxt);
    fs.writeFileSync(path.join(orphanStageDir, "catalog.json"), "[]");
    fs.writeFileSync(path.join(orphanStageDir, "client-pack.json"), "{}");
    fs.writeFileSync(path.join(orphanStageDir, "rules.es5.js"), "exports={};");
    fs.writeFileSync(
      path.join(tmpRoot, ".local-packs", "index.json"),
      JSON.stringify({
        schema: "tcg-packs-index-1",
        packs: [
          {
            packId: "base-pack",
            packVersion: "0.1.0",
            manifestPath: "packs/base-pack/manifest.json",
            rulesPath: "packs/base-pack/rules.es5.js",
            contentSha256: "b".repeat(64),
          },
        ],
      }),
    );

    clearDoctorToolchainCacheForTests();
    const app = createStudioApp({
      platformRoot: tmpRoot,
      externalPacksRoot: null,
      settingsFile: path.join(tmpRoot, ".studio.local.json"),
    });
    const started = await app.start(0, "127.0.0.1");
    t.after(() => app.close());

    // 1. Clear pre-existing cache entries, mount external packs, warm caches via /cards & /drafts, unmount -> evicts caches
    evictPackCaches();
    await fetchJson(started.url, "/api/packs/mount", {
      method: "POST",
      body: JSON.stringify({ path: mountedDir }),
    });
    await fetchJson(started.url, "/api/packs/mount", {
      method: "POST",
      body: JSON.stringify({ path: shadowDir }),
    });
    assert.equal((await fetchJson(started.url, "/api/packs")).status, 200);
    assert.equal(
      (await fetchJson(started.url, "/api/packs/mounted-pack/cards")).status,
      200,
    );
    assert.equal(
      (await fetchJson(started.url, "/api/packs/mounted-pack/drafts")).status,
      200,
    );

    const beforeUnmount = await fetchJson<{
      cacheCounts: {
        cardFiles: number;
        catalogIndexes: number;
        authoringStores: number;
      };
    }>(started.url, "/api/health?detail=1");
    assert.ok(beforeUnmount.data.cacheCounts.catalogIndexes >= 2);
    assert.ok(beforeUnmount.data.cacheCounts.cardFiles >= 1);

    const unmountRes = await fetchJson<{ removed: boolean }>(
      started.url,
      "/api/packs/unmount",
      { method: "POST", body: JSON.stringify({ path: mountedDir }) },
    );
    assert.equal(unmountRes.status, 200);
    assert.equal(unmountRes.data.removed, true);

    const afterUnmount = await fetchJson<{
      cacheCounts: {
        cardFiles: number;
        catalogIndexes: number;
        authoringStores: number;
      };
    }>(started.url, "/api/health?detail=1");
    assert.equal(
      afterUnmount.data.cacheCounts.catalogIndexes,
      beforeUnmount.data.cacheCounts.catalogIndexes - 1,
    );
    assert.ok(
      afterUnmount.data.cacheCounts.cardFiles <
        beforeUnmount.data.cacheCounts.cardFiles,
    );

    // 2. Doctor surfaces duplicate-packs shadowing, 3-way distContentSha256/stagedContentSha256, orphan stagedPacks, container docker short-circuit & 60s memoization
    const savedPath = process.env.PATH;
    const savedContainer = process.env.STUDIO_CONTAINER;
    const fakeBin = path.join(tmpRoot, "fake-bin");
    fs.mkdirSync(fakeBin, { recursive: true });
    const dockerHitsFile = path.join(tmpRoot, "docker-hits");
    const npmHitsFile = path.join(tmpRoot, "npm-hits");
    const makeFakeBin = (name: string, script: string) => {
      const p = path.join(fakeBin, name);
      fs.writeFileSync(p, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
    };
    makeFakeBin("docker", `echo hit >> "${dockerHitsFile}"\nexit 1`);
    makeFakeBin("npm", `echo hit >> "${npmHitsFile}"\necho 10.9.0`);
    process.env.PATH = `${fakeBin}:${savedPath ?? ""}`;
    process.env.STUDIO_CONTAINER = "1";
    clearDoctorToolchainCacheForTests();
    t.after(() => {
      process.env.PATH = savedPath;
      if (savedContainer === undefined) delete process.env.STUDIO_CONTAINER;
      else process.env.STUDIO_CONTAINER = savedContainer;
      clearDoctorToolchainCacheForTests();
    });

    const doc1 = await fetchJson<DoctorReport>(started.url, "/api/doctor");
    const doc2 = await fetchJson<DoctorReport>(started.url, "/api/doctor");
    assert.equal(doc1.status, 200);
    assert.equal(doc2.status, 200);
    // Container mode without /var/run/docker.sock never spawns docker on macOS container sim
    if (!fs.existsSync("/var/run/docker.sock")) {
      assert.equal(fs.existsSync(dockerHitsFile), false);
    }
    // 60s npm static toolchain memoization spawns fake npm at most once across 2 /api/doctor calls
    const npmLines = fs.existsSync(npmHitsFile)
      ? fs.readFileSync(npmHitsFile, "utf8").trim().split("\n")
      : [];
    assert.equal(npmLines.length, 1);

    const dupCheck = doc1.data.checks.find((c) => c.id === "duplicate-packs");
    assert.ok(dupCheck);
    assert.equal(dupCheck.status, "warn");
    const baseDocPack = doc1.data.packs.find((p) => p.packId === "base-pack");
    assert.ok(baseDocPack?.distContentSha256);
    assert.ok(baseDocPack?.stagedContentSha256);
    assert.notEqual(
      baseDocPack.distContentSha256,
      baseDocPack.stagedContentSha256,
    );
    const orphanStaged = doc1.data.stagedPacks.find(
      (s) => s.packId === "orphan-pack",
    );
    assert.ok(orphanStaged);
    assert.equal(orphanStaged.orphan, true);
    assert.ok(orphanStaged.stagedContentSha256);

    // 3. Prompt-cache token extraction across OpenAI, Gemini, Anthropic + partial batch resilience
    resetLlmRuntimeStatsForTests();
    let llmProviderMode: "openai" | "gemini" | "anthropic" | "batch-partial" =
      "openai";
    let batchCardCounter = 0;
    const llmServer = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        const bodyText = Buffer.concat(chunks).toString("utf8");
        if (llmProviderMode === "openai") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              model: "gpt-cache-test",
              usage: {
                prompt_tokens: 100,
                completion_tokens: 20,
                total_tokens: 120,
                prompt_tokens_details: { cached_tokens: 80 },
              },
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      engineMode: "declarative",
                      declarativeSpec: { trigger: "onPlay" },
                      unparsedClauses: [],
                    }),
                  },
                },
              ],
            }),
          );
          return;
        }
        if (llmProviderMode === "gemini") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              modelVersion: "gemini-cache-test",
              usageMetadata: {
                promptTokenCount: 150,
                candidatesTokenCount: 30,
                totalTokenCount: 180,
                cachedContentTokenCount: 95,
              },
              candidates: [
                {
                  content: {
                    parts: [
                      {
                        text: JSON.stringify({
                          engineMode: "declarative",
                          declarativeSpec: { trigger: "onPlay" },
                          unparsedClauses: [],
                        }),
                      },
                    ],
                  },
                },
              ],
            }),
          );
          return;
        }
        if (llmProviderMode === "anthropic") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              model: "claude-cache-test",
              usage: {
                input_tokens: 40,
                output_tokens: 25,
                cache_read_input_tokens: 200,
                cache_creation_input_tokens: 50,
              },
              content: [
                {
                  type: "text",
                  text: JSON.stringify({
                    engineMode: "declarative",
                    declarativeSpec: { trigger: "onPlay" },
                    unparsedClauses: [],
                  }),
                },
              ],
            }),
          );
          return;
        }
        // batch-partial mode: corrupt FX-002 only, succeed FX-001 & FX-003
        batchCardCounter++;
        const isBadCard = bodyText.includes("FX-002");
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            usage: {
              prompt_tokens: 50,
              completion_tokens: 10,
              prompt_tokens_details: { cached_tokens: 30 },
            },
            choices: [
              {
                message: {
                  content: isBadCard
                    ? "{not-valid-json"
                    : JSON.stringify({
                        engineMode: "declarative",
                        declarativeSpec: { step: batchCardCounter },
                        unparsedClauses: [],
                      }),
                },
              },
            ],
          }),
        );
      });
    });
    await new Promise<void>((resolve) =>
      llmServer.listen(0, "127.0.0.1", resolve),
    );
    t.after(() => new Promise<void>((r) => llmServer.close(() => r())));
    const llmAddr = llmServer.address() as AddressInfo;
    const basePackDir = path.join(tmpRoot, "packs", "base-pack");
    const cardManifest = JSON.parse(
      fs.readFileSync(path.join(basePackDir, "cards", "set-a.json"), "utf8"),
    ) as { schema: string; cards: Array<Record<string, unknown>> };
    cardManifest.cards.push({
      ...cardManifest.cards[0]!,
      cardId: "FX-003",
      name: { en: "Clockwork Scout" },
    });
    fs.writeFileSync(
      path.join(basePackDir, "cards", "set-a.json"),
      JSON.stringify(cardManifest, null, 2),
    );
    const sampleCard = cardManifest.cards[0]! as Parameters<
      typeof generateCardRulesWithLlm
    >[0]["card"];
    const manifestObj = readPackManifest(
      app.registry.getDiscoveredPack("base-pack"),
    );
    const boardObj = JSON.parse(
      fs.readFileSync(path.join(basePackDir, "board.json"), "utf8"),
    );

    const openaiRes = await generateCardRulesWithLlm({
      config: {
        provider: "openai-compatible",
        baseUrl: `http://127.0.0.1:${llmAddr.port}/v1`,
        model: "m1",
        apiKey: "k1",
      },
      manifest: manifestObj,
      board: boardObj,
      card: sampleCard,
    });
    assert.equal(openaiRes.tokenUsage?.cachedInputTokens, 80);

    llmProviderMode = "gemini";
    const geminiRes = await generateCardRulesWithLlm({
      config: {
        provider: "gemini",
        baseUrl: `http://127.0.0.1:${llmAddr.port}/v1beta`,
        model: "g1",
        apiKey: "k2",
      },
      manifest: manifestObj,
      board: boardObj,
      card: sampleCard,
    });
    assert.equal(geminiRes.tokenUsage?.cachedInputTokens, 95);

    llmProviderMode = "anthropic";
    const anthropicRes = await generateCardRulesWithLlm({
      config: {
        provider: "anthropic",
        baseUrl: `http://127.0.0.1:${llmAddr.port}/v1`,
        model: "a1",
        apiKey: "k3",
      },
      manifest: manifestObj,
      board: boardObj,
      card: sampleCard,
    });
    assert.equal(anthropicRes.tokenUsage?.cachedInputTokens, 200);
    assert.equal(anthropicRes.tokenUsage?.cacheWriteTokens, 50);

    // Partial batch resilience across FX-001 (ok), FX-002 (LLM_INVALID_JSON), FX-003 (ok)
    llmProviderMode = "batch-partial";
    await fetchJson(started.url, "/api/settings", {
      method: "PUT",
      body: JSON.stringify({
        llm: {
          provider: "openai-compatible",
          baseUrl: `http://127.0.0.1:${llmAddr.port}/v1`,
          model: "m1",
          apiKey: "k1",
        },
      }),
    });
    const batchGen = await fetchJson<LlmGenerateResult>(
      started.url,
      "/api/packs/base-pack/authoring/llm-generate",
      {
        method: "POST",
        body: JSON.stringify({
          cardIds: ["FX-001", "FX-002", "FX-003"],
          dryRun: false,
        }),
      },
    );
    assert.equal(batchGen.status, 200);
    const fx1 = batchGen.data.outcomes.find((o) => o.cardId === "FX-001");
    const fx2 = batchGen.data.outcomes.find((o) => o.cardId === "FX-002");
    const fx3 = batchGen.data.outcomes.find((o) => o.cardId === "FX-003");
    assert.equal(fx1?.action, "updated");
    assert.equal(fx2?.action, "error");
    assert.equal(fx2?.errorCode, "LLM_INVALID_JSON");
    assert.equal(fx3?.action, "updated");
    assert.equal(batchGen.data.tokenUsage?.cachedInputTokens, 60);

    const llmStats = getLlmRuntimeStats();
    assert.equal(llmStats.llmInvalidJson, 1);
    assert.ok(llmStats.llmRequests >= 6);
  });

  test("Wave 14 server hardening: /replays/:id/frames proxy, 106 error codes, OpenAPI queries, audit responseBytes, SSE buffer cleanup, probe LRU, writableSettings & archive-retention", async (t) => {
    // 1. StudioErrorCode union completeness (106 codes incl. all 10 Wave 14 codes)
    const typesSource = fs.readFileSync(
      path.resolve(
        path.dirname(new URL(import.meta.url).pathname),
        "../server/studio-types.ts",
      ),
      "utf8",
    );
    const unionMatch = typesSource.match(
      /export type StudioErrorCode =\n([\s\S]*?);/,
    );
    assert.ok(unionMatch);
    const codes: string[] = unionMatch[1]!.match(/"([A-Z0-9_]+)"/g) ?? [];
    assert.equal(codes.length, 106);
    const wave14Codes: StudioErrorCode[] = [
      "INVALID_DELTA_ENCODE",
      "INVALID_VIEWER_KIND",
      "INVALID_VIEWER_SEAT",
      "INVALID_START_STEP",
      "INVALID_MAX_FRAMES",
      "INVALID_MAX_DELETES",
      "INVALID_MAX_SCAN_PAGES",
      "VERSION_CONFLICT",
      "REPLAY_TOO_LARGE",
      "REPLAY_BUILD_FAILED",
    ];
    for (const code of wave14Codes) {
      assert.ok(codes.includes(`"${code}"`), `Missing StudioErrorCode ${code}`);
    }

    // 2. STUDIO_AUDIT_LOG=json opt-in logger helper
    assert.equal(createStudioAuditLoggerFromEnv({}), undefined);
    const jsonLogger = createStudioAuditLoggerFromEnv({
      STUDIO_AUDIT_LOG: "json",
    });
    assert.equal(typeof jsonLogger, "function");

    // 3. Isolated fixture workspace + mock Nakama RPC server
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "studio-wave14-"));
    const packDir = path.join(tmpRoot, "packs", "base-pack");
    createFixturePack(packDir, {
      packId: "base-pack",
      protocolVersion: "0.2.0",
    });
    const sseFloodScript = path.join(packDir, "sse-flood.mjs");
    fs.writeFileSync(
      sseFloodScript,
      "let n=0;const c='s'.repeat(131072);const t=setInterval(()=>{process.stdout.write(c);if(++n>=80)clearInterval(t);},20);\n",
      "utf8",
    );
    const hookCmd = `${JSON.stringify(process.execPath)} sse-flood.mjs`;
    const manifest = JSON.parse(
      fs.readFileSync(path.join(packDir, "manifest.json"), "utf8"),
    ) as Record<string, unknown>;
    manifest.studio = { hooks: { fetch: { command: hookCmd } } };
    fs.writeFileSync(
      path.join(packDir, "manifest.json"),
      JSON.stringify(manifest, null, 2),
    );
    fs.writeFileSync(
      path.join(packDir, "studio.config.json"),
      JSON.stringify(
        {
          schema: "tcg-pack-studio-1",
          packId: "base-pack",
          hooks: { fetch: { command: hookCmd } },
        },
        null,
        2,
      ),
    );

    const settingsDir = path.join(tmpRoot, "settings-dir");
    fs.mkdirSync(settingsDir, { recursive: true });
    const settingsFile = path.join(settingsDir, ".studio.local.json");
    fs.writeFileSync(settingsFile, JSON.stringify({}), "utf8");
    // Seed quarantine backup BEFORE app creation to prove cold-start recovery scan
    fs.writeFileSync(
      path.join(settingsDir, ".studio.local.json.corrupt.1700000000000.bak"),
      "{bad json",
      "utf8",
    );

    const capturedFramesBodies: Array<Record<string, unknown>> = [];
    let emitWave14Metrics = true;
    let upstreamFrameOverride: Record<string, unknown> | null = null;
    let upstreamPruneOverride: Record<string, unknown> | null = null;
    let framesDelayMs = 0;

    const mockNakama = http.createServer((req, res) => {
      const reqUrl = new URL(req.url ?? "/", "http://127.0.0.1");
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(Buffer.from(c)));
      req.on("end", () => {
        const sendRpc = (payloadObj: unknown) => {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ payload: JSON.stringify(payloadObj) }));
        };
        if (reqUrl.pathname === "/v2/account/authenticate/device") {
          const fakeJwtPayload = Buffer.from(
            JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 }),
          ).toString("base64url");
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ token: `h.${fakeJwtPayload}.s` }));
          return;
        }
        const rawBody = Buffer.concat(chunks).toString("utf8");
        let innerBody: Record<string, unknown> = {};
        try {
          const outerStr = JSON.parse(rawBody) as string;
          innerBody = JSON.parse(outerStr) as Record<string, unknown>;
        } catch {
          innerBody = {};
        }
        if (reqUrl.pathname === "/v2/rpc/tcg_health") {
          sendRpc({
            ok: true,
            value: {
              service: "nakama-test",
              protocolVersion: "0.2.0",
              packCount: 1,
              packRefs: ["base-pack@1.0.0"],
              packs: [],
              metrics: {
                activeMatches: 1,
                syncRateLimited: 0,
                matchesInitialized: 2,
                matchesCompleted: 1,
                matchLoopMaxMs: 2.5,
                waitingTimeoutForfeits: 0,
                replaySaveFailures: 0,
                seriesReportFailures: 0,
                casRetries: 0,
                staleLaunchRecoveries: 0,
                seriesRestartRecoveries: 0,
                packCacheHits: 5,
                packCacheMisses: 1,
                ...(emitWave14Metrics
                  ? {
                      opsReplaysPrunedOrphans: 12,
                      opsReplaysPrunedExpired: 34,
                      opsReplayPruneCasSkips: 2,
                      seriesReportExhausted: 1,
                    }
                  : {}),
                packs: {},
              },
            },
          });
          return;
        }
        if (reqUrl.pathname === "/v2/rpc/tcg_list_packs") {
          sendRpc({ ok: true, value: { packs: [] } });
          return;
        }
        if (reqUrl.pathname === "/v2/rpc/tcg_replay_frames") {
          capturedFramesBodies.push(innerBody);
          const respond = () => {
            if (upstreamFrameOverride) {
              sendRpc(upstreamFrameOverride);
              return;
            }
            sendRpc({
              ok: true,
              value: {
                totalFrames: 3,
                startStep: innerBody.startStep ?? 0,
                nextStartStep: 2,
                truncated: true,
                topology: { zones: [] },
                frames: [{ step: 0, activeSeat: 0 }],
                deltaFrames: [{ step: 1, changedZones: [], removedZones: [] }],
              },
            });
          };
          if (framesDelayMs > 0) {
            setTimeout(respond, framesDelayMs).unref();
          } else {
            respond();
          }
          return;
        }
        if (reqUrl.pathname === "/v2/rpc/tcg_ops_prune_replays") {
          if (upstreamPruneOverride) {
            sendRpc(upstreamPruneOverride);
            return;
          }
          sendRpc({
            ok: true,
            value: { deletedReplays: 0, scanned: 0 },
          });
          return;
        }
        res.writeHead(404);
        res.end();
      });
    });

    await new Promise<void>((resolve) =>
      mockNakama.listen(0, "127.0.0.1", resolve),
    );
    const mockAddr = mockNakama.address() as AddressInfo;

    const auditEvents: StudioAuditLogEvent[] = [];
    const app = createStudioApp({
      platformRoot: tmpRoot,
      externalPacksRoot: null,
      settingsFile,
      logger: (ev) => auditEvents.push(ev),
    });
    const prevBackupsDir = process.env.STUDIO_BACKUPS_DIR;
    const prevMaxAgeHours = process.env.STUDIO_BACKUP_MAX_AGE_HOURS;
    const prevContainer = process.env.STUDIO_CONTAINER;
    const prevPath = process.env.PATH;

    t.after(async () => {
      if (prevBackupsDir === undefined) delete process.env.STUDIO_BACKUPS_DIR;
      else process.env.STUDIO_BACKUPS_DIR = prevBackupsDir;
      if (prevMaxAgeHours === undefined)
        delete process.env.STUDIO_BACKUP_MAX_AGE_HOURS;
      else process.env.STUDIO_BACKUP_MAX_AGE_HOURS = prevMaxAgeHours;
      if (prevContainer === undefined) delete process.env.STUDIO_CONTAINER;
      else process.env.STUDIO_CONTAINER = prevContainer;
      process.env.PATH = prevPath;
      fs.chmodSync(settingsDir, 0o755);
      clearDoctorToolchainCacheForTests();
      clearNakamaReadCache();
      await app.close();
      await new Promise<void>((resolve) => mockNakama.close(() => resolve()));
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    });

    const started = await app.start(0, "127.0.0.1");
    await fetchJson(started.url, "/api/settings", {
      method: "PUT",
      body: JSON.stringify({
        nakama: {
          httpUrl: `http://127.0.0.1:${mockAddr.port}`,
          consoleUrl: `http://127.0.0.1:${mockAddr.port}`,
          serverKey: "test-server-key",
        },
      }),
    });

    // 4. OpenAPI query descriptors & ReplayTimelineChunk schema parity
    const openapiRes = await fetchJson<{
      paths: Record<
        string,
        Record<
          string,
          {
            tags?: string[];
            parameters?: Array<{ name: string; in: string }>;
          }
        >
      >;
      components: { schemas: Record<string, unknown> };
    }>(started.url, "/api/openapi.json");
    assert.equal(openapiRes.status, 200);
    assert.ok(openapiRes.data.components.schemas.ReplayTimelineChunk);
    const framesOp =
      openapiRes.data.paths["/api/nakama/replays/{replayId}/frames"]?.get;
    assert.ok(framesOp);
    assert.deepEqual(framesOp.tags, ["Nakama"]);
    const queryParamNames = (framesOp.parameters ?? [])
      .filter((p) => p.in === "query")
      .map((p) => p.name);
    for (const qName of [
      "viewerKind",
      "viewerSeat",
      "startStep",
      "maxFrames",
      "includeLegalActions",
      "compactTopology",
      "deltaEncode",
      "maxResponseBytes",
    ]) {
      assert.ok(
        queryParamNames.includes(qName),
        `OpenAPI frames route missing query param ${qName}`,
      );
    }
    const replaysOp = openapiRes.data.paths["/api/nakama/replays"]?.get;
    assert.ok(
      replaysOp?.parameters?.some(
        (p) => p.in === "query" && p.name === "packId",
      ),
    );

    // 5. GET /api/nakama/replays/:replayId/frames proxy, default viewer, 160-char ID & bounds
    const longId160 = `r${"a".repeat(159)}`;
    const framesOk = await fetchJson<{
      totalFrames: number;
      nextStartStep: number;
      truncated: boolean;
    }>(
      started.url,
      `/api/nakama/replays/${longId160}/frames?startStep=0&maxFrames=5&deltaEncode=true&compactTopology=true&includeLegalActions=true&maxResponseBytes=16384`,
    );
    assert.equal(framesOk.status, 200);
    assert.equal(framesOk.data.totalFrames, 3);
    assert.equal(framesOk.data.truncated, true);
    assert.equal(capturedFramesBodies.at(-1)?.replayId, longId160);
    assert.equal(capturedFramesBodies.at(-1)?.viewerKind, "spectator");
    assert.equal(capturedFramesBodies.at(-1)?.maxFrames, 5);
    assert.equal(capturedFramesBodies.at(-1)?.deltaEncode, true);

    const framesSeat = await fetchJson(
      started.url,
      "/api/nakama/replays/r1/frames?viewerKind=seat&viewerSeat=1",
    );
    assert.equal(framesSeat.status, 200);
    assert.equal(capturedFramesBodies.at(-1)?.viewerKind, "seat");
    assert.equal(capturedFramesBodies.at(-1)?.viewerSeat, 1);

    const invalidQueryCases: Array<[string, number, StudioErrorCode]> = [
      [
        `/api/nakama/replays/${"r".repeat(161)}/frames`,
        400,
        "INVALID_REPLAY_ID",
      ],
      [
        "/api/nakama/replays/r1/frames?deltaEncode=maybe",
        400,
        "INVALID_DELTA_ENCODE",
      ],
      [
        "/api/nakama/replays/r1/frames?viewerKind=admin",
        400,
        "INVALID_VIEWER_KIND",
      ],
      [
        "/api/nakama/replays/r1/frames?viewerKind=seat",
        400,
        "INVALID_VIEWER_SEAT",
      ],
      [
        "/api/nakama/replays/r1/frames?viewerSeat=-1",
        400,
        "INVALID_VIEWER_SEAT",
      ],
      ["/api/nakama/replays/r1/frames?startStep=-1", 400, "INVALID_START_STEP"],
      ["/api/nakama/replays/r1/frames?maxFrames=0", 400, "INVALID_LIMIT"],
      ["/api/nakama/replays/r1/frames?maxFrames=201", 400, "INVALID_LIMIT"],
      [
        "/api/nakama/replays/r1/frames?maxResponseBytes=512",
        400,
        "INVALID_MAX_RESPONSE_BYTES",
      ],
      [
        "/api/nakama/replays/r1/frames?maxResponseBytes=2097153",
        400,
        "INVALID_MAX_RESPONSE_BYTES",
      ],
    ];
    for (const [reqPath, expectedStatus, expectedCode] of invalidQueryCases) {
      const bad = await fetchJson<{ error: { code: StudioErrorCode } }>(
        started.url,
        reqPath,
      );
      assert.equal(bad.status, expectedStatus, reqPath);
      assert.equal(bad.data.error.code, expectedCode, reqPath);
    }

    // Upstream RPC error mappings & AbortController -> 408 REQUEST_ABORTED
    const upstreamFrameErrors: Array<[StudioErrorCode, number]> = [
      ["REPLAY_TOO_LARGE", 413],
      ["REPLAY_BUILD_FAILED", 502],
      ["REPLAY_NOT_FOUND", 404],
    ];
    for (const [rpcCode, expectedStatus] of upstreamFrameErrors) {
      upstreamFrameOverride = {
        ok: false,
        errorCode: rpcCode,
        error: `simulated ${rpcCode}`,
      };
      const resErr = await fetchJson<{ error: { code: StudioErrorCode } }>(
        started.url,
        "/api/nakama/replays/r1/frames",
      );
      assert.equal(resErr.status, expectedStatus);
      assert.equal(resErr.data.error.code, rpcCode);
    }
    upstreamFrameOverride = null;

    const upstreamPruneErrors: Array<[StudioErrorCode, number]> = [
      ["INVALID_MAX_DELETES", 400],
      ["INVALID_MAX_SCAN_PAGES", 400],
      ["VERSION_CONFLICT", 409],
    ];
    for (const [rpcCode, expectedStatus] of upstreamPruneErrors) {
      upstreamPruneOverride = {
        ok: false,
        errorCode: rpcCode,
        error: `simulated ${rpcCode}`,
      };
      const resErr = await fetchJson<{ error: { code: StudioErrorCode } }>(
        started.url,
        "/api/nakama/ops/prune-replays",
        { method: "POST", body: JSON.stringify({}) },
      );
      assert.equal(resErr.status, expectedStatus);
      assert.equal(resErr.data.error.code, rpcCode);
    }
    upstreamPruneOverride = null;

    framesDelayMs = 200;
    const abortCtrl = new AbortController();
    setTimeout(() => abortCtrl.abort(), 25).unref();
    await assert.rejects(
      () => getNakamaReplayFrames(app.registry, "r1", {}, abortCtrl.signal),
      (err: unknown) =>
        err instanceof StudioError &&
        err.statusCode === 408 &&
        err.code === "REQUEST_ABORTED",
    );
    framesDelayMs = 0;

    // 6. Rolling-upgrade NakamaHealthMetrics (Wave 14 + Wave 13 backward compat)
    const statusWave14 = await fetchJson<NakamaStatusReport>(
      started.url,
      "/api/nakama/status",
    );
    assert.equal(statusWave14.status, 200);
    assert.equal(statusWave14.data.metrics?.opsReplaysPrunedOrphans, 12);
    assert.equal(statusWave14.data.metrics?.opsReplaysPrunedExpired, 34);
    assert.equal(statusWave14.data.metrics?.opsReplayPruneCasSkips, 2);
    assert.equal(statusWave14.data.metrics?.seriesReportExhausted, 1);

    emitWave14Metrics = false;
    clearNakamaReadCache();
    const statusWave13 = await fetchJson<NakamaStatusReport>(
      started.url,
      "/api/nakama/status",
    );
    assert.equal(statusWave13.status, 200);
    assert.equal(statusWave13.data.metrics?.opsReplaysPrunedOrphans, undefined);
    assert.equal(statusWave13.data.metrics?.seriesReportExhausted, undefined);

    // 7. Structured audit log responseBytes & zero query secret leak
    auditEvents.length = 0;
    const auditProbe = await fetch(
      `${started.url}/api/health?detail=1&http_key=never-leak-w14`,
    );
    assert.equal(auditProbe.status, 200);
    await new Promise((r) => setTimeout(r, 20));
    const healthAudit = auditEvents.find((e) => e.path === "/api/health");
    assert.ok(healthAudit);
    assert.ok((healthAudit.responseBytes ?? 0) > 10);
    assert.equal(JSON.stringify(auditEvents).includes("never-leak-w14"), false);

    // 8. Toolchain probe LRU cap (MAX_PROBE_CACHE = 8)
    clearDoctorToolchainCacheForTests();
    for (let i = 0; i < 10; i++) {
      process.env.PATH = path.join(tmpRoot, `missing-bin-${i}`);
      await runDoctorReport(app.registry);
    }
    assert.equal(getDoctorToolchainCacheSizesForTests().npm, 8);
    assert.equal(getDoctorToolchainCacheSizesForTests().godot, 8);
    process.env.PATH = prevPath;

    // 9. Cold-start settings-recovery + archive-retention matrix
    delete process.env.STUDIO_BACKUPS_DIR;
    const docDefault = await fetchJson<DoctorReport>(
      started.url,
      "/api/doctor",
    );
    assert.equal(docDefault.status, 200);
    const recoveryCheck = docDefault.data.checks.find(
      (c) => c.id === "settings-recovery",
    );
    assert.equal(recoveryCheck?.status, "warn");
    assert.equal(recoveryCheck?.value, "Quarantined");
    assert.ok(
      recoveryCheck?.details?.includes(
        ".studio.local.json.corrupt.1700000000000.bak",
      ),
    );
    const archiveUnset = docDefault.data.checks.find(
      (c) => c.id === "archive-retention",
    );
    assert.equal(archiveUnset?.status, "ok");
    assert.equal(archiveUnset?.value, "Not mounted");

    const backupsDir = path.join(tmpRoot, "backups");
    fs.mkdirSync(backupsDir, { recursive: true });
    process.env.STUDIO_BACKUPS_DIR = backupsDir;
    const dumpPath = path.join(
      backupsDir,
      "nakama-backup-20261219T000000Z.dump",
    );
    fs.writeFileSync(dumpPath, "PGDMP-DATA", "utf8");
    const shaPath = `${dumpPath}.sha256`;
    fs.writeFileSync(
      shaPath,
      `${"a".repeat(64)}  nakama-backup-20261219T000000Z.dump\n`,
      "utf8",
    );
    // Recent active .tmp within grace window should NOT warn
    fs.writeFileSync(
      path.join(backupsDir, ".nakama-backup-live.dump.tmp"),
      "partial",
      "utf8",
    );
    const docFreshBackup = await runDoctorReport(app.registry);
    assert.equal(
      docFreshBackup.checks.find((c) => c.id === "archive-retention")?.status,
      "ok",
    );

    // Stale .tmp older than 15m grace -> warn
    const oldDate = new Date(Date.now() - 30 * 60 * 1000);
    fs.utimesSync(
      path.join(backupsDir, ".nakama-backup-live.dump.tmp"),
      oldDate,
      oldDate,
    );
    const docStaleTmp = await runDoctorReport(app.registry);
    assert.equal(
      docStaleTmp.checks.find((c) => c.id === "archive-retention")?.status,
      "warn",
    );
    fs.rmSync(path.join(backupsDir, ".nakama-backup-live.dump.tmp"));

    // Stale dump > 26h -> warn
    const staleDate = new Date(Date.now() - 30 * 3600 * 1000);
    fs.utimesSync(dumpPath, staleDate, staleDate);
    const docStaleDump = await runDoctorReport(app.registry);
    assert.equal(
      docStaleDump.checks.find((c) => c.id === "archive-retention")?.status,
      "warn",
    );

    // Fresh dump without .sha256 -> warn
    const nowDate = new Date();
    fs.utimesSync(dumpPath, nowDate, nowDate);
    fs.rmSync(shaPath);
    const docMissingSha = await runDoctorReport(app.registry);
    assert.equal(
      docMissingSha.checks.find((c) => c.id === "archive-retention")?.status,
      "warn",
    );
    delete process.env.STUDIO_BACKUPS_DIR;

    // 10. isPathWritableOrCreatable read-only parent rejection + container uid hint
    if ((process.geteuid?.() ?? -1) !== 0) {
      fs.chmodSync(settingsDir, 0o555);
      try {
        assert.equal(isPathWritableOrCreatable(settingsFile), false);
        process.env.STUDIO_CONTAINER = "1";
        const docReadOnlyParent = await runDoctorReport(app.registry);
        assert.equal(docReadOnlyParent.runtime?.writableSettings, false);
        const runtimeCheck = docReadOnlyParent.checks.find(
          (c) => c.id === "studio-runtime",
        );
        assert.equal(runtimeCheck?.status, "warn");
        assert.match(runtimeCheck?.details ?? "", /uid=\d+.*gid=\d+/);
      } finally {
        fs.chmodSync(settingsDir, 0o755);
        if (prevContainer === undefined) delete process.env.STUDIO_CONTAINER;
        else process.env.STUDIO_CONTAINER = prevContainer;
      }
    }

    // 11. Paused-socket SSE MAX_SSE_BUFFER_BYTES (512 KB) disconnect + oldestRunningJobAgeMs
    const trustRes = await fetchJson(
      started.url,
      "/api/packs/base-pack/trust",
      {
        method: "POST",
        body: JSON.stringify({ trusted: true }),
      },
    );
    assert.equal(trustRes.status, 200);
    const fetchJobRes = await fetchJson<{ jobId: string }>(
      started.url,
      "/api/packs/base-pack/hooks/fetch",
      { method: "POST", body: JSON.stringify({}) },
    );
    assert.equal(fetchJobRes.status, 202);

    const healthDetailWhileRunning = await fetchJson<{
      activeSseStreams: number;
      oldestRunningJobAgeMs?: number;
    }>(started.url, "/api/health?detail=1");
    assert.equal(healthDetailWhileRunning.status, 200);
    assert.ok(
      typeof healthDetailWhileRunning.data.oldestRunningJobAgeMs === "number" &&
        healthDetailWhileRunning.data.oldestRunningJobAgeMs >= 0,
    );

    let sseReqRef: http.ClientRequest | undefined;
    let sseResRef: http.IncomingMessage | undefined;
    await new Promise<void>((resolve, reject) => {
      sseReqRef = http.get(
        `${started.url}/api/jobs/${encodeURIComponent(fetchJobRes.data.jobId)}/stream`,
        (sseRes) => {
          sseResRef = sseRes;
          sseRes.pause();
          resolve();
        },
      );
      sseReqRef.once("error", reject);
      setTimeout(
        () => reject(new Error("Timed out connecting SSE")),
        2000,
      ).unref();
    });

    // Wait briefly until server drops backpressured stream (activeSseStreams -> 0) while job runs
    let cleanedUp = false;
    for (let i = 0; i < 60; i++) {
      const h = await fetchJson<{ activeSseStreams: number }>(
        started.url,
        "/api/health?detail=1",
      );
      if (h.status === 200 && h.data.activeSseStreams === 0) {
        cleanedUp = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 40));
    }
    assert.equal(
      cleanedUp,
      true,
      "Paused SSE stream should be disconnected when buffer exceeds MAX_SSE_BUFFER_BYTES",
    );
    sseResRef?.resume();
    sseReqRef?.destroy();
    await new Promise((r) => setTimeout(r, 50));
    const healthAfterSseClose = await fetchJson<{ activeSseStreams: number }>(
      started.url,
      "/api/health?detail=1",
    );
    assert.equal(healthAfterSseClose.status, 200);
    assert.equal(healthAfterSseClose.data.activeSseStreams, 0);
  });

  test("Wave 15 cache byte LRU, symlinked art subdir, lock/job telemetry, authoring/LLM bounds, settings mutex & config cap", async (t) => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "tcg-w15-"));
    t.after(() => {
      setMaxCardFileCacheBytesForTests(null);
      resetLlmCircuitBreakersForTests();
      evictPackCaches();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    });

    const packADir = path.join(tmpRoot, "packs", "pack-a");
    const packBDir = path.join(tmpRoot, "packs", "pack-b");
    createFixturePack(packADir, { packId: "pack-a" });
    createFixturePack(packBDir, { packId: "pack-b" });
    const setAPath = path.join(packADir, "cards", "set-a.json");
    const existingSetA = JSON.parse(fs.readFileSync(setAPath, "utf8")) as {
      cards: Array<Record<string, unknown>>;
    };
    for (let idx = 3; idx <= 9; idx++) {
      existingSetA.cards.push({
        ...existingSetA.cards[1]!,
        cardId: `FX-00${idx}`,
        name: { en: `Spark ${idx}` },
      });
    }
    fs.writeFileSync(setAPath, JSON.stringify(existingSetA, null, 2) + "\n");

    // Oversized studio.config.json (> 256 KB) vs malformed JSON diagnostic + proto key check
    const oversizedDir = path.join(tmpRoot, "packs", "pack-oversized-cfg");
    createFixturePack(oversizedDir, { packId: "pack-oversized-cfg" });
    fs.writeFileSync(
      path.join(oversizedDir, "studio.config.json"),
      JSON.stringify({
        schema: "tcg-pack-studio-1",
        packId: "pack-oversized-cfg",
        pad: "x".repeat(265_000),
      }),
    );
    const badJsonDir = path.join(tmpRoot, "packs", "pack-bad-cfg");
    createFixturePack(badJsonDir, { packId: "pack-bad-cfg" });
    fs.writeFileSync(path.join(badJsonDir, "studio.config.json"), "{broken");
    const protoCfgDir = path.join(tmpRoot, "packs", "pack-proto-cfg");
    createFixturePack(protoCfgDir, { packId: "pack-proto-cfg" });
    fs.writeFileSync(
      path.join(protoCfgDir, "studio.config.json"),
      '{"schema":"tcg-pack-studio-1","packId":"pack-proto-cfg","__proto__":{"polluted":1}}',
    );

    const godotAssetsDir = path.join(tmpRoot, "godot-assets");
    const outsideArtDir = path.join(tmpRoot, "outside-art");
    fs.mkdirSync(path.join(godotAssetsDir, "pack-a"), { recursive: true });
    fs.mkdirSync(outsideArtDir, { recursive: true });
    fs.writeFileSync(path.join(outsideArtDir, "FX-001.png"), "PNGDATA");
    fs.symlinkSync(
      outsideArtDir,
      path.join(godotAssetsDir, "pack-a", "SET01"),
      "dir",
    );

    const app = createStudioApp({
      platformRoot: tmpRoot,
      externalPacksRoot: null,
      settingsFile: path.join(tmpRoot, "settings.json"),
    });
    const started = await app.start(0, "127.0.0.1");
    t.after(() => app.close());

    // 1. Settings mutex serializes concurrent PUT /api/settings + rejects \r/\n godotAssetDir
    const badAssetDirRes = await fetchJson<{ error: { code: string } }>(
      started.url,
      "/api/settings",
      {
        method: "PUT",
        body: JSON.stringify({ godotAssetDir: `${godotAssetsDir}\nevil` }),
      },
    );
    assert.equal(badAssetDirRes.status, 422);
    assert.equal(badAssetDirRes.data.error.code, "VALIDATION_ERROR");

    const [s1, s2] = await Promise.all([
      fetchJson<PublicStudioSettings>(started.url, "/api/settings", {
        method: "PUT",
        body: JSON.stringify({ godotAssetDir: godotAssetsDir }),
      }),
      fetchJson<PublicStudioSettings>(started.url, "/api/settings", {
        method: "PUT",
        body: JSON.stringify({
          nakama: { consoleUrl: "http://127.0.0.1:7399" },
        }),
      }),
    ]);
    assert.equal(s1.status, 200);
    assert.equal(s2.status, 200);
    const mergedSettings = await fetchJson<PublicStudioSettings>(
      started.url,
      "/api/settings",
    );
    assert.equal(mergedSettings.data.godotAssetDir, godotAssetsDir);
    assert.equal(
      mergedSettings.data.nakama.consoleUrl,
      "http://127.0.0.1:7399",
    );

    // 2. Intermediate symlinked godotAssetDir/<ns>/<setId> fails closed cleanly
    const artRes = await fetch(`${started.url}/api/packs/pack-a/art/FX-001`);
    assert.equal(artRes.status, 404);

    // 3. Cache byte budget eviction + distCaches & studio.config.json size/proto diagnostics
    setMaxCardFileCacheBytesForTests(1);
    await fetchJson(started.url, "/api/packs/pack-a");
    await fetchJson(started.url, "/api/packs/pack-b");
    const cacheStats = getPackCacheStats();
    assert.equal(cacheStats.cardFiles, 1);
    assert.ok(cacheStats.cardFileBytes > 0);
    assert.ok(typeof cacheStats.distCaches.distFreshness === "number");
    assert.ok(typeof cacheStats.distCaches.distContentSha256 === "number");
    assert.ok(typeof cacheStats.distCaches.distStageSha256 === "number");

    const docRes = await fetchJson<DoctorReport>(started.url, "/api/doctor");
    assert.equal(docRes.status, 200);
    const oversizedCheck = docRes.data.packs.find(
      (p) => p.packId === "pack-oversized-cfg",
    );
    assert.match(oversizedCheck?.studioConfigError ?? "", /262144/);
    const badJsonCheck = docRes.data.packs.find(
      (p) => p.packId === "pack-bad-cfg",
    );
    assert.match(badJsonCheck?.studioConfigError ?? "", /Malformed JSON/);
    const protoCheck = docRes.data.packs.find(
      (p) => p.packId === "pack-proto-cfg",
    );
    assert.match(protoCheck?.studioConfigError ?? "", /Invalid studio\.config/);
    assert.ok(docRes.data.runtime?.packMutex);
    assert.equal(typeof docRes.data.runtime?.truncatedJobs, "number");
    assert.equal(typeof docRes.data.runtime?.reapedOrphanJobs, "number");

    // 4. packMutex.getStats() waitingCount + JobManager truncatedJobs & auto-reap
    let releaseHold!: () => void;
    const holdGate = new Promise<void>((r) => {
      releaseHold = r;
    });
    const lockA = packMutex.withLock(packLockKey(packADir), () => holdGate);
    const lockB = packMutex.withLock(packLockKey(packADir), () => "done");
    const mutexWhileLocked = packMutex.getStats();
    assert.equal(mutexWhileLocked.activeLocks, 1);
    assert.equal(mutexWhileLocked.waitingCount, 1);
    releaseHold();
    await Promise.all([lockA, lockB]);
    assert.deepEqual(packMutex.getStats(), { activeLocks: 0, waitingCount: 0 });

    const jm = new JobManager();
    for (let j = 0; j < 15; j++) {
      const job = jm.startJob({
        task: "ci:fast",
        label: `job-${j}`,
        executable: process.execPath,
        args: [
          "-e",
          j === 0
            ? 'process.stdout.write("x".repeat(260000))'
            : 'process.stdout.write("ok")',
        ],
        cwd: tmpRoot,
      });
      await new Promise<void>((resolve) => {
        const unsub = jm.subscribe(job.jobId, (ev) => {
          if (ev.type === "done") {
            unsub();
            resolve();
          }
        });
        if (jm.getJob(job.jobId)?.status !== "running") {
          unsub();
          resolve();
        }
      });
    }
    const statsBeforeReap = jm.getRuntimeStats(Date.now());
    assert.equal(statsBeforeReap.truncatedJobs, 1);
    assert.equal(statsBeforeReap.historyJobs, 15);
    const statsAfterReap = jm.getRuntimeStats(Date.now() + 2 * 60 * 60 * 1000);
    assert.equal(statsAfterReap.historyJobs, 10);

    // 5. Draft input bounds & prototype-pollution stripping
    for (const [label, bodyText] of [
      [
        "oversized script",
        JSON.stringify({ scriptSnippet: "s".repeat(65_537) }),
      ],
      ["oversized notes", JSON.stringify({ reviewNotes: "n".repeat(8_193) })],
      [
        "too many clauses",
        JSON.stringify({ unparsedClauses: Array(129).fill("c") }),
      ],
      [
        "oversized clause",
        JSON.stringify({ unparsedClauses: ["u".repeat(1_025)] }),
      ],
      ["unknown lock", JSON.stringify({ lockedFields: ["bogusField"] })],
      [
        "too many locks",
        JSON.stringify({ lockedFields: Array(17).fill("status") }),
      ],
    ] as const) {
      const res = await fetch(`${started.url}/api/packs/pack-a/drafts/FX-001`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: bodyText,
      });
      assert.equal(res.status, 422, `${label} should fail with 422`);
    }

    const protoPut = await fetch(
      `${started.url}/api/packs/pack-a/drafts/FX-001`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: '{"declarativeSpec":{"__proto__":{"w15Polluted":1},"trigger":"onPlay"}}',
      },
    );
    assert.equal(protoPut.status, 200);
    assert.equal(({} as Record<string, unknown>).w15Polluted, undefined);
    const persistedDraftsRaw = fs.readFileSync(
      path.join(packADir, "authoring", "drafts.json"),
      "utf8",
    );
    assert.equal(persistedDraftsRaw.includes('"__proto__"'), false);

    // 6. applyGeneratedProposalToStore FIFO cap (MAX_PENDING_PROPOSALS_PER_CARD = 10)
    const packAObj = app.registry.getDiscoveredPack("pack-a");
    const storeA = loadAuthoringStore(packAObj);
    const cardA1 = {
      cardId: "FX-001",
      setId: "SET01",
      cardType: "unit",
      colors: ["red"],
      cost: 1,
      name: { en: "FX-001" },
      stats: { power: 1000 },
      traits: [],
      keywords: [],
    };
    for (let i = 1; i <= 12; i++) {
      applyGeneratedProposalToStore(storeA, cardA1, {
        source: "llm",
        engineMode: "declarative",
        declarativeSpec: { proposalSeq: i },
        unparsedClauses: [],
        notes: `p-${i}`,
      });
    }
    const cappedProps = storeA.drafts["FX-001"]?.pendingProposals ?? [];
    assert.equal(cappedProps.length, 10);
    assert.equal(cappedProps[0]?.notes, "p-3");
    assert.equal(cappedProps[9]?.notes, "p-12");

    // 7. LLM fence extraction with embedded backticks + 429 vs 5xx circuit separation + batch short-circuit
    let llmCallIdx = 0;
    let mockMode: "fence" | "rate429-then-500" | "circuit-mid-batch" = "fence";
    const mockLlmSrv = http.createServer((req, res) => {
      req.resume();
      req.on("end", () => {
        llmCallIdx++;
        if (mockMode === "fence") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content:
                      '```json\n{"engineMode":"hybrid","declarativeSpec":{"ok":true,"__proto__":{"hacked":1}},"scriptSnippet":"const md = \\"```js\\\\nreturn 1;\\\\n```\\";","unparsedClauses":["' +
                      "z".repeat(1500) +
                      '"]}\n```',
                  },
                },
              ],
            }),
          );
          return;
        }
        if (mockMode === "rate429-then-500") {
          if (llmCallIdx <= 3) {
            res.writeHead(429, {
              "Content-Type": "application/json",
              "Retry-After": "10",
            });
            res.end(JSON.stringify({ error: "rate limited" }));
            return;
          }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content:
                      '{"engineMode":"declarative","declarativeSpec":{"ok":true},"unparsedClauses":[]}',
                  },
                },
              ],
            }),
          );
          return;
        }
        if (llmCallIdx === 1) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content:
                      '{"engineMode":"declarative","declarativeSpec":{"batch":1},"unparsedClauses":[]}',
                  },
                },
              ],
            }),
          );
          return;
        }
        res.writeHead(502, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "upstream down" }));
      });
    });
    await new Promise<void>((resolve) =>
      mockLlmSrv.listen(0, "127.0.0.1", () => resolve()),
    );
    t.after(() => mockLlmSrv.close());
    const mockLlmPort = (mockLlmSrv.address() as AddressInfo).port;
    const llmCfg = {
      provider: "openai-compatible" as const,
      baseUrl: `http://127.0.0.1:${mockLlmPort}/v1`,
      model: "test-w15-model",
      apiKey: "w15-key",
    };

    const fencedOut = await generateCardRulesWithLlm({
      config: llmCfg,
      manifest: readPackManifest(packAObj),
      board: {
        schema: "tcg-board-1",
        packId: "pack-a",
        layoutMode: "lanes",
        cardZones: [],
      } as never,
      card: cardA1,
    });
    assert.match(fencedOut.scriptSnippet ?? "", /```js/);
    assert.equal(fencedOut.unparsedClauses[0]?.length, 1024);
    assert.equal(
      Object.prototype.hasOwnProperty.call(
        fencedOut.declarativeSpec,
        "__proto__",
      ),
      false,
    );

    // 3 consecutive 429s must NOT trip the 5xx circuit breaker
    mockMode = "rate429-then-500";
    llmCallIdx = 0;
    for (let i = 0; i < 3; i++) {
      await assert.rejects(
        generateCardRulesWithLlm({
          config: llmCfg,
          manifest: readPackManifest(packAObj),
          board: {
            schema: "tcg-board-1",
            packId: "pack-a",
            layoutMode: "lanes",
            cardZones: [],
          } as never,
          card: cardA1,
        }),
        { statusCode: 429, code: "LLM_RATE_LIMITED" },
      );
    }
    const stillOpenOk = await generateCardRulesWithLlm({
      config: llmCfg,
      manifest: readPackManifest(packAObj),
      board: {
        schema: "tcg-board-1",
        packId: "pack-a",
        layoutMode: "lanes",
        cardZones: [],
      } as never,
      card: cardA1,
    });
    assert.equal(stillOpenOk.engineMode, "declarative");

    // Mid-batch circuit break persists FX-002 and short-circuits remaining unstarted cards
    await app.registry.updateSettings({ llm: llmCfg });
    mockMode = "circuit-mid-batch";
    llmCallIdx = 0;
    const batchRes = await fetchJson<{
      summary?: {
        requested: number;
        succeeded: number;
        failed: number;
        stoppedByCircuit: boolean;
      };
      outcomes: Array<{ cardId: string; action: string; errorCode?: string }>;
    }>(started.url, "/api/packs/pack-a/authoring/llm-generate", {
      method: "POST",
      body: JSON.stringify({
        cardIds: [
          "FX-002",
          "FX-003",
          "FX-004",
          "FX-005",
          "FX-006",
          "FX-007",
          "FX-008",
          "FX-009",
        ],
        dryRun: false,
      }),
    });
    assert.equal(batchRes.status, 200);
    assert.equal(batchRes.data.summary?.requested, 8);
    assert.equal(batchRes.data.summary?.succeeded, 1);
    assert.equal(batchRes.data.summary?.stoppedByCircuit, true);
    assert.ok(
      llmCallIdx < 8,
      `Expected short-circuit to stop upstream calls early (got ${llmCallIdx})`,
    );
    assert.ok(
      batchRes.data.outcomes.some(
        (o) => o.action === "error" && o.errorCode === "LLM_CIRCUIT_OPEN",
      ),
    );
    const savedStore = loadAuthoringStoreReadOnly(packAObj);
    assert.ok(savedStore.drafts["FX-002"]);
  });
});
