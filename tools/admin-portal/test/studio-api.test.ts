import {
  resolveInsideDir,
  resolveInsideDirForWrite,
  JobManager,
  runSubprocess,
  readBoundedResponseText,
  parseUpstreamJson,
} from "../server/command-utils.js";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { computeCardSourceDigest } from "@tcg/platform-kernel";
import { createStudioApp, type StudioAppHandle } from "../server/index.js";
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
  NakamaStatusReport,
  PackAuditReport,
  PackDetail,
  PackSummary,
  PublicStudioSettings,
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
});
