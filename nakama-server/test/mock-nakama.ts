import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type {
  BoardTopologySpec,
  CardCatalog,
  PackManifest,
} from "@tcg/platform-kernel";
import type { PackIndexEntry } from "../src/pack-registry.js";

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
export const DEMO_ELEMENTS_DIST_DIR = path.resolve(
  TEST_DIR,
  "../../packs/demo-elements/dist",
);
export const SYSTEM_USER_ID = "00000000-0000-0000-0000-000000000000";

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export type RecordedMatchCreate = {
  matchId: string;
  module: string;
  params: Record<string, unknown>;
};

export type VirtualPackInput = {
  manifest: PackManifest;
  board: BoardTopologySpec;
  catalog: CardCatalog;
  rulesSource: string;
  clientPackJson?: string;
  rulesPath?: string;
};

export type MockNakamaOptions = {
  includeDemoElements?: boolean;
  files?: Record<string, string>;
};

export type MockNakamaHarness = {
  beforeStorageWrite?: (writes: nkruntime.StorageWriteRequest[]) => void;
  setMatchSignal: (matchId: string, handler: (data: string) => string) => void;
  nk: nkruntime.Nakama;
  storage: Map<string, nkruntime.StorageObject>;
  fileReadCalls: string[];
  createdMatches: RecordedMatchCreate[];
  setFile: (relPath: string, content: string) => void;
  deleteFile: (relPath: string) => void;
  registerVirtualPack: (pack: VirtualPackInput) => PackIndexEntry;
};

export function createMockNakama(
  options: MockNakamaOptions = {},
): MockNakamaHarness {
  const includeDemoElements = options.includeDemoElements ?? true;
  const virtualFiles = new Map<string, string>();
  const storage = new Map<string, nkruntime.StorageObject>();
  const fileReadCalls: string[] = [];
  const createdMatches: RecordedMatchCreate[] = [];

  const signals = new Map<string, (data: string) => string>();
  let uuidCounter = 0;
  let matchCounter = 0;
  let versionCounter = 0;

  const indexEntries: PackIndexEntry[] = [];

  if (includeDemoElements) {
    const manifestPath = path.join(DEMO_ELEMENTS_DIST_DIR, "manifest.json");
    if (!fs.existsSync(manifestPath)) {
      throw new Error(
        `Built demo-elements pack missing at ${manifestPath}. Run 'npm run build:packs' first.`,
      );
    }
    const demoManifest = JSON.parse(
      fs.readFileSync(manifestPath, "utf8"),
    ) as PackManifest;
    indexEntries.push({
      packId: demoManifest.packId,
      packVersion: demoManifest.packVersion,
      manifestPath: `packs/${demoManifest.packId}/manifest.json`,
      rulesPath: `packs/${demoManifest.packId}/rules.es5.js`,
    });
  }

  const syncIndexFile = (): void => {
    virtualFiles.set(
      "packs/index.json",
      JSON.stringify({ schema: "tcg-packs-index-1", packs: indexEntries }),
    );
  };
  syncIndexFile();

  if (options.files) {
    for (const [relPath, content] of Object.entries(options.files)) {
      virtualFiles.set(relPath, content);
    }
  }

  const storageKey = (
    userId: string,
    collection: string,
    key: string,
  ): string => `${userId}::${collection}::${key}`;

  const nkImpl: Partial<nkruntime.Nakama> = {
    fileRead(relPath: string): string {
      fileReadCalls.push(relPath);
      const override = virtualFiles.get(relPath);
      if (override !== undefined) return override;

      if (includeDemoElements && relPath.startsWith("packs/demo-elements/")) {
        const subPath = relPath.slice("packs/demo-elements/".length);
        const fullPath = path.resolve(DEMO_ELEMENTS_DIST_DIR, subPath);
        if (
          fullPath.startsWith(DEMO_ELEMENTS_DIST_DIR + path.sep) &&
          fs.existsSync(fullPath)
        ) {
          return fs.readFileSync(fullPath, "utf8");
        }
      }
      throw new Error(`FILE_NOT_FOUND:${relPath}`);
    },

    storageRead(
      keys: nkruntime.StorageReadRequest[],
    ): nkruntime.StorageObject[] {
      const results: nkruntime.StorageObject[] = [];
      for (const req of keys) {
        const existing = storage.get(
          storageKey(req.userId, req.collection, req.key),
        );
        if (existing) {
          results.push(cloneJson(existing));
        }
      }
      return results;
    },

    storageWrite(
      writes: nkruntime.StorageWriteRequest[],
    ): nkruntime.StorageWriteAck[] {
      harness.beforeStorageWrite?.(writes);
      for (const w of writes) {
        const prev = storage.get(
          storageKey(w.userId ?? SYSTEM_USER_ID, w.collection, w.key),
        );
        if (
          w.version === "*"
            ? !!prev
            : w.version !== undefined && prev?.version !== w.version
        )
          throw new Error("Storage write rejected: version check failed");
      }
      const acks: nkruntime.StorageWriteAck[] = [];
      const nowSec = Math.floor(Date.now() / 1000);
      for (const w of writes) {
        const uid = w.userId ?? SYSTEM_USER_ID;
        const mapKey = storageKey(uid, w.collection, w.key);
        const prev = storage.get(mapKey);
        const version = `v${++versionCounter}`;
        const obj: nkruntime.StorageObject = {
          collection: w.collection,
          key: w.key,
          userId: uid,
          value: cloneJson(w.value),
          version,
          permissionRead: w.permissionRead ?? 1,
          permissionWrite: w.permissionWrite ?? 1,
          createTime: prev ? prev.createTime : nowSec,
          updateTime: nowSec,
        };
        storage.set(mapKey, obj);
        acks.push({
          collection: obj.collection,
          key: obj.key,
          userId: obj.userId,
          version: obj.version,
        });
      }
      return acks;
    },

    storageList(
      userId: string | void,
      collection: string,
      limit = 100,
      cursor?: string,
    ): nkruntime.StorageObjectList {
      const matched: nkruntime.StorageObject[] = [];
      for (const obj of storage.values()) {
        if (obj.collection !== collection) continue;
        if (typeof userId === "string" && obj.userId !== userId) continue;
        matched.push(cloneJson(obj));
      }
      matched.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
      const start = Number(cursor) || 0;
      const end = start + limit;
      return {
        objects: matched.slice(start, end),
        ...(end < matched.length ? { cursor: String(end) } : {}),
      };
    },

    storageDelete(deletes: nkruntime.StorageDeleteRequest[]): void {
      for (const req of deletes) {
        if (
          req.version !== undefined &&
          storage.get(storageKey(req.userId, req.collection, req.key))
            ?.version !== req.version
        )
          throw new Error("Storage delete rejected: version check failed");
      }
      for (const req of deletes) {
        storage.delete(storageKey(req.userId, req.collection, req.key));
      }
    },

    matchCreate(module: string, params?: { [key: string]: unknown }): string {
      const matchId = `match-${String(++matchCounter).padStart(4, "0")}.test-node`;
      createdMatches.push({
        matchId,
        module,
        params: cloneJson(params ?? {}),
      });
      return matchId;
    },

    matchSignal(id: string, data = "") {
      const handler = signals.get(id);
      if (!handler) throw new Error("Match not found");
      return handler(data);
    },
    uuidv4(): string {
      const suffix = String(++uuidCounter).padStart(12, "0");
      return `${uuidCounter.toString(16).padStart(8, "0")}-0000-4000-8000-${suffix}`;
    },

    sha256Hash(input: string): string {
      return crypto.createHash("sha256").update(input, "utf8").digest("hex");
    },

    binaryToString(data: ArrayBuffer): string {
      if (!(data instanceof ArrayBuffer))
        throw new TypeError("expects a ArrayBuffer object");
      try {
        return new TextDecoder("utf-8", { fatal: true }).decode(data);
      } catch {
        throw new TypeError("expects data to be UTF-8 encoded");
      }
    },
  };

  const harness: MockNakamaHarness = {
    setMatchSignal(id, handler) {
      signals.set(id, handler);
    },
    nk: nkImpl as nkruntime.Nakama,
    storage,
    fileReadCalls,
    createdMatches,
    setFile(relPath: string, content: string): void {
      virtualFiles.set(relPath, content);
    },
    deleteFile(relPath: string): void {
      virtualFiles.delete(relPath);
    },
    registerVirtualPack(pack: VirtualPackInput): PackIndexEntry {
      const baseDir = `packs/${pack.manifest.packId}`;
      const manifestPath = `${baseDir}/manifest.json`;
      const rulesPath = pack.rulesPath ?? `${baseDir}/rules.es5.js`;
      virtualFiles.set(manifestPath, JSON.stringify(pack.manifest));
      virtualFiles.set(`${baseDir}/board.json`, JSON.stringify(pack.board));
      virtualFiles.set(`${baseDir}/catalog.json`, JSON.stringify(pack.catalog));
      virtualFiles.set(
        `${baseDir}/client-pack.json`,
        pack.clientPackJson ??
          JSON.stringify({
            manifest: pack.manifest,
            board: pack.board,
            catalog: pack.catalog,
          }),
      );
      virtualFiles.set(rulesPath, pack.rulesSource);

      const entry: PackIndexEntry = {
        packId: pack.manifest.packId,
        packVersion: pack.manifest.packVersion,
        manifestPath,
        rulesPath,
      };
      const existingIdx = indexEntries.findIndex(
        (e) => e.packId === entry.packId,
      );
      if (existingIdx >= 0) {
        indexEntries[existingIdx] = entry;
      } else {
        indexEntries.push(entry);
      }
      syncIndexFile();
      return entry;
    },
  };
  return harness;
}

export type CapturedLogEntry = {
  level: "info" | "warn" | "error" | "debug";
  format: string;
  args: unknown[];
};

export type MockLogger = nkruntime.Logger & {
  entries: CapturedLogEntry[];
};

export function createMockLogger(
  initialFields: Record<string, string> = {},
): MockLogger {
  const fields: Record<string, string> = { ...initialFields };
  const entries: CapturedLogEntry[] = [];

  const log = (
    level: CapturedLogEntry["level"],
    format: string,
    args: unknown[],
  ): string => {
    entries.push({ level, format, args });
    return format;
  };

  const logger: MockLogger = {
    entries,
    info(format: string, ...args: unknown[]): string {
      return log("info", format, args);
    },
    warn(format: string, ...args: unknown[]): string {
      return log("warn", format, args);
    },
    error(format: string, ...args: unknown[]): string {
      return log("error", format, args);
    },
    debug(format: string, ...args: unknown[]): string {
      return log("debug", format, args);
    },
    withField(key: string, value: string): nkruntime.Logger {
      return createMockLogger({ ...fields, [key]: value });
    },
    withFields(pairs: { [key: string]: string }): nkruntime.Logger {
      return createMockLogger({ ...fields, ...pairs });
    },
    getFields(): { [key: string]: string } {
      return { ...fields };
    },
  };
  return logger;
}

export function createMockContext(
  overrides: Partial<nkruntime.Context> = {},
): nkruntime.Context {
  const base: nkruntime.Context = {
    env: {},
    executionMode: "rpc",
    node: "test-node",
    version: "3.34.0",
  };
  return { ...base, ...overrides };
}

export function createMockPresence(
  userId: string,
  options: { sessionId?: string; username?: string; node?: string } = {},
): nkruntime.Presence {
  return {
    userId,
    sessionId: options.sessionId ?? `sess-${userId}`,
    username: options.username ?? `user_${userId}`,
    node: options.node ?? "test-node",
  };
}

export function stringToArrayBuffer(text: string): ArrayBuffer {
  const bytes = new TextEncoder().encode(text);
  return bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength,
  );
}

export function createMatchMessage(
  sender: nkruntime.Presence,
  opCode: number,
  payload: unknown,
  receiveTimeMs = Date.now(),
): nkruntime.MatchMessage {
  const raw =
    typeof payload === "string" ? payload : JSON.stringify(payload ?? {});
  return {
    sender,
    persistence: true,
    status: "",
    opCode,
    data: stringToArrayBuffer(raw),
    reliable: true,
    receiveTimeMs,
  };
}

export type CapturedBroadcast = {
  opCode: number;
  rawData: string | null;
  targetSessionIds: string[] | null;
  targetUserIds: string[] | null;
  sender: nkruntime.Presence | null;
  reliable: boolean;
  deferred: boolean;
};

export type MockDispatcher = nkruntime.MatchDispatcher & {
  messages: CapturedBroadcast[];
  kicked: nkruntime.Presence[][];
  labels: string[];
  clear: () => void;
  byOpCode: (opCode: number) => CapturedBroadcast[];
  parseJson: <T = unknown>(msg: CapturedBroadcast) => T;
};

export function createMockDispatcher(): MockDispatcher {
  const messages: CapturedBroadcast[] = [];
  const kicked: nkruntime.Presence[][] = [];
  const labels: string[] = [];

  const record = (
    deferred: boolean,
    opcode: number,
    data?: ArrayBuffer | string | null,
    presences?: nkruntime.Presence[] | null,
    sender?: nkruntime.Presence | null,
    reliable?: boolean,
  ): void => {
    let rawData: string | null = null;
    if (typeof data === "string") {
      rawData = data;
    } else if (data instanceof ArrayBuffer) {
      rawData = new TextDecoder("utf-8").decode(data);
    }
    messages.push({
      opCode: opcode,
      rawData,
      targetSessionIds: presences ? presences.map((p) => p.sessionId) : null,
      targetUserIds: presences ? presences.map((p) => p.userId) : null,
      sender: sender ?? null,
      reliable: reliable ?? true,
      deferred,
    });
  };

  return {
    messages,
    kicked,
    labels,
    broadcastMessage(opcode, data, presences, sender, reliable): void {
      record(false, opcode, data, presences, sender, reliable);
    },
    broadcastMessageDeferred(opcode, data, presences, sender, reliable): void {
      record(true, opcode, data, presences, sender, reliable);
    },
    matchKick(presences: nkruntime.Presence[]): void {
      kicked.push(presences.slice());
    },
    matchLabelUpdate(label: string): void {
      labels.push(label);
    },
    clear(): void {
      messages.length = 0;
    },
    byOpCode(opCode: number): CapturedBroadcast[] {
      return messages.filter((m) => m.opCode === opCode);
    },
    parseJson<T = unknown>(msg: CapturedBroadcast): T {
      if (msg.rawData === null) {
        throw new Error(`Broadcast opCode=${msg.opCode} had null data`);
      }
      return JSON.parse(msg.rawData) as T;
    },
  };
}
