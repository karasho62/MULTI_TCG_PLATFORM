#!/usr/bin/env node
/**
 * 100% IP-free repository hygiene, link integrity, and API-compatibility gate.
 * Uses allowlist-first binary/URL/pack rules, salted SHA-256 digests (plus
 * optional external blocklist files), case-exact markdown link checking, and
 * optional `--base <ref>` public-API removal detection.
 */
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { preflightDir } from "./stage-packs.mjs";

const DEFAULT_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);

const BINARY_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".gif",
  ".bmp",
  ".tiff",
  ".avif",
  ".ico",
  ".svg",
  ".mp3",
  ".ogg",
  ".wav",
  ".ttf",
  ".otf",
  ".woff2",
  ".pdf",
]);

const ALLOWED_BINARY_FILES = new Set(["godot-client/icon.svg"]);
const ALLOWED_PACK_DIRS = new Set(["demo-elements"]);

const URL_SKIP_PREFIXES = [
  ".trellis/",
  ".agents/",
  ".claude/",
  ".codex-tasks/",
  ".serena/",
];
const URL_SKIP_FILES = new Set(["package-lock.json"]);

const PRIVATE_IPV4_RE =
  /(?:^|[^0-9.])((?:192\.168|10\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)|172\.(?:1[6-9]|2\d|3[01])|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7]))(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){2})(?=\.(?!\d)|[^0-9.]|$)/g;

function isPrivateIpGuardTarget(rel) {
  const base = path.basename(rel);
  return (
    rel.endsWith(".md") ||
    rel.startsWith("docs/") ||
    (rel.startsWith("scripts/") &&
      !rel.startsWith("scripts/test/") &&
      rel.endsWith(".sh")) ||
    /^docker-compose[^/]*\.ya?ml$/i.test(base) ||
    /^\.env(?:\.[^/]+)?\.example$/i.test(base) ||
    rel === "tools/admin-portal/Dockerfile" ||
    rel.startsWith(".github/")
  );
}

export function extractPrivateIpv4Literals(text) {
  const found = [];
  PRIVATE_IPV4_RE.lastIndex = 0;
  let match;
  while ((match = PRIVATE_IPV4_RE.exec(text)) !== null) {
    found.push(match[1]);
  }
  return found;
}

const ALLOWED_URL_HOSTS = new Set([
  "localhost",
  "127.0.0.1",
  "[::1]",
  "0.0.0.0",
  "example.com",
  "127.0.0.1.example",
  "evil.example",
  "www.w3.org",
  "w3.org",
  "api.openai.com",
  "api.anthropic.com",
  "generativelanguage.googleapis.com",
  "registry.npmjs.org",
  "nodejs.org",
  "godotengine.org",
  "heroiclabs.com",
  "docs.docker.com",
  "json-schema.org",
  "codeload.github.com",
]);

const ALLOWED_URL_PREFIXES = [
  "https://github.com/karasho62/MULTI_TCG_PLATFORM",
  "https://github.com/godotengine/",
  "https://codeload.github.com/heroiclabs/nakama-common/",
];

// Optional salted SHA-256 digests (`sha256("tcg-hygiene-v1:" + normalizedPhrase)`).
// Keep zero plaintext restricted terms in tracked repository files.
const HYGIENE_SALT = "tcg-hygiene-v1:";
const SALTED_BLOCKLIST_HASHES = new Set();

const API_COMPAT_TARGETS = [
  {
    file: "packages/platform-kernel/src/index.ts",
    extractSymbol: (line) => {
      const m = line.match(
        /^export\s+(?:\*\s+from\s+["'][^"']+["']|(?:type|const|function|class)\s+([A-Za-z0-9_]+))/,
      );
      return m ? m[1] || m[0] : null;
    },
  },
  {
    file: "packages/tcg-sdk/src/index.ts",
    extractSymbol: (line) => {
      const m = line.match(
        /^export\s+(?:\*\s+from\s+["'][^"']+["']|(?:type|const|function|class)\s+([A-Za-z0-9_]+))/,
      );
      return m ? m[1] || m[0] : null;
    },
  },
  {
    file: "nakama-server/src/index.ts",
    extractSymbol: (line) => {
      const m = line.match(
        /^export\s+(?:const|function|type|class)\s+([A-Za-z0-9_]+)/,
      );
      return m ? m[1] : null;
    },
  },
  {
    file: "nakama-server/src/match-handler.ts",
    extractSymbol: (line) => {
      const m = line.match(/^export\s+const\s+(OP_[A-Z0-9_]+)/);
      return m ? m[1] : null;
    },
  },
  {
    file: "godot-client/core/tcg_session.gd",
    extractSymbol: (line) => {
      const sig = line.match(/^signal\s+([A-Za-z0-9_]+)/);
      if (sig) return `signal:${sig[1]}`;
      const fn = line.match(/^func\s+([A-Za-z][A-Za-z0-9_]*)\s*\(/);
      if (fn && !fn[1].startsWith("_")) return `func:${fn[1]}`;
      return null;
    },
  },
];

function git(root, args, allowFailure = false) {
  const res = spawnSync("git", args, {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  });
  if (res.error) throw res.error;
  if (res.status !== 0 && !allowFailure) {
    throw new Error(
      `git ${args.join(" ")} failed (${res.status}): ${(res.stderr || "").trim()}`,
    );
  }
  return res;
}

function splitZeroTerminated(output) {
  return output ? output.split("\0").filter(Boolean) : [];
}

function listFiles(root, includeUntracked) {
  const tracked = splitZeroTerminated(
    git(root, ["ls-files", "-z"]).stdout || "",
  );
  if (!includeUntracked) return tracked;
  const untracked = splitZeroTerminated(
    git(root, ["ls-files", "--others", "--exclude-standard", "-z"]).stdout ||
      "",
  );
  return Array.from(new Set([...tracked, ...untracked])).sort();
}

function pathExistsCaseExact(root, targetRel) {
  const parts = targetRel.split("/").filter((p) => p && p !== ".");
  let current = root;
  for (const part of parts) {
    if (part === "..") return false;
    let entries;
    try {
      entries = fs.readdirSync(current);
    } catch {
      return false;
    }
    if (!entries.includes(part)) return false;
    current = path.join(current, part);
  }
  return fs.existsSync(current);
}

function stripFencedCodeBlocks(markdown) {
  const lines = String(markdown).split(/\r?\n/);
  const kept = [];
  let fenceChar = "";
  let fenceLen = 0;
  for (const line of lines) {
    if (!fenceChar) {
      const open = line.match(/^[ ]{0,3}(`{3,}|~{3,})(.*)$/);
      if (open && !(open[1][0] === "`" && open[2].includes("`"))) {
        fenceChar = open[1][0];
        fenceLen = open[1].length;
        continue;
      }
      kept.push(line);
    } else {
      const close = line.match(/^[ ]{0,3}(`{3,}|~{3,})[ \t]*$/);
      if (close && close[1][0] === fenceChar && close[1].length >= fenceLen) {
        fenceChar = "";
        fenceLen = 0;
      }
    }
  }
  return kept.join("\n");
}

function stripMarkdownCode(markdown) {
  const withoutFences = stripFencedCodeBlocks(markdown);
  return withoutFences.replace(/`[^`\n]*`/g, "");
}

function slugifyHeading(rawHeading) {
  const plain = rawHeading
    .replace(/`([^`]*)`/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/<[^>]+>/g, "")
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N} _-]/gu, "")
    .replace(/ /g, "-");
  return plain;
}

function collectMarkdownHeadingSlugs(markdown) {
  const withoutFences = stripFencedCodeBlocks(markdown);
  const slugs = new Set(["top"]);
  const counts = new Map();
  for (const line of withoutFences.split(/\r?\n/)) {
    const m = line.match(/^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/);
    if (!m) continue;
    const base = slugifyHeading(m[1]);
    if (!base) continue;
    const seen = counts.get(base) ?? 0;
    counts.set(base, seen + 1);
    slugs.add(seen === 0 ? base : `${base}-${seen}`);
  }
  return slugs;
}

function isDocScopePath(rel) {
  return (
    rel === "README.md" ||
    rel === "CONTEXT.md" ||
    rel === "CHANGELOG.md" ||
    rel.startsWith("docs/")
  );
}

function extractMarkdownLinks(stripped) {
  const links = [];
  for (const match of stripped.matchAll(/\[[^\]]+\]\(([^)]+)\)/g)) {
    links.push(match[1].trim());
  }
  for (const match of stripped.matchAll(/^\s*\[[^\]]+\]:\s*(\S+)/gm)) {
    links.push(match[1].trim().replace(/^<|>$/g, ""));
  }
  return links;
}

function normalizeMarkdownHref(rawHref) {
  const trimmed = rawHref.trim();
  if (trimmed.startsWith("<")) {
    const closeIdx = trimmed.indexOf(">");
    if (closeIdx > 1) {
      return trimmed.slice(1, closeIdx).trim();
    }
  }
  return trimmed.split(/\s+/)[0] || "";
}

function extractUrls(text) {
  const urls = [];
  for (const match of text.matchAll(/https?:\/\/[^\s)"'`<>\\]+/g)) {
    const cleaned = match[0].replace(/[.,;:]+$/, "");
    if (cleaned.includes("${")) continue;
    urls.push(cleaned);
  }
  return urls;
}

function isAllowedInternalComposeUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  const host = parsed.hostname.toLowerCase();
  if (parsed.protocol !== "http:" || parsed.username || parsed.password) {
    return false;
  }
  if (host === "nakama") {
    return (
      parsed.port === "7349" ||
      parsed.port === "7350" ||
      parsed.port === "7351" ||
      parsed.port === "9100"
    );
  }
  if (host === "studio") {
    return parsed.port === "4173";
  }
  return false;
}

function isAllowedUrl(rawUrl) {
  if (ALLOWED_URL_PREFIXES.some((prefix) => rawUrl.startsWith(prefix))) {
    return true;
  }
  if (
    /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0)(?::\d+)?(?:[/?#]|$)/i.test(
      rawUrl,
    )
  ) {
    return true;
  }
  if (isAllowedInternalComposeUrl(rawUrl)) {
    return true;
  }
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  return ALLOWED_URL_HOSTS.has(parsed.hostname.toLowerCase());
}

function normalizePhrase(input) {
  return input
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function loadBlocklistHashes(blocklistPath) {
  const hashes = new Set(SALTED_BLOCKLIST_HASHES);
  const literalPhrases = [];
  if (!blocklistPath) return { hashes, literalPhrases };
  const stat = fs.lstatSync(blocklistPath, { throwIfNoEntry: false });
  if (!stat || !stat.isFile()) {
    throw new Error(`Blocklist file not found: ${blocklistPath}`);
  }
  const lines = fs.readFileSync(blocklistPath, "utf8").split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const norm = normalizePhrase(trimmed);
    if (!norm) continue;
    hashes.add(
      crypto
        .createHash("sha256")
        .update(HYGIENE_SALT + norm)
        .digest("hex"),
    );
    literalPhrases.push(norm);
  }
  return { hashes, literalPhrases };
}

function scanTextForHashes(text, hashes) {
  if (hashes.size === 0) return [];
  const norm = normalizePhrase(text);
  if (!norm) return [];
  const words = norm.split(" ").filter(Boolean);
  const hits = new Set();
  for (let i = 0; i < words.length; i++) {
    for (let len = 1; len <= 4 && i + len <= words.length; len++) {
      const gram = words.slice(i, i + len).join(" ");
      const digest = crypto
        .createHash("sha256")
        .update(HYGIENE_SALT + gram)
        .digest("hex");
      if (hashes.has(digest)) hits.add(digest.slice(0, 12));
    }
  }
  return [...hits];
}

function checkApiCompatibility(root, baseRef) {
  const violations = [];
  for (const target of API_COMPAT_TARGETS) {
    const diffRes = git(
      root,
      ["diff", "--unified=0", baseRef, "--", target.file],
      true,
    );
    if (diffRes.status !== 0 || !diffRes.stdout) continue;
    const removed = [];
    const added = new Set();
    for (const rawLine of diffRes.stdout.split("\n")) {
      if (rawLine.startsWith("---") || rawLine.startsWith("+++")) continue;
      if (rawLine.startsWith("+")) {
        const sym = target.extractSymbol(rawLine.slice(1).trim());
        if (sym) added.add(sym);
      } else if (rawLine.startsWith("-")) {
        const sym = target.extractSymbol(rawLine.slice(1).trim());
        if (sym) removed.push(sym);
      }
    }
    for (const sym of removed) {
      if (!added.has(sym)) {
        violations.push({
          check: "api-compat",
          file: target.file,
          detail: `Removed public API declaration vs ${baseRef}: ${sym}`,
        });
      }
    }
  }
  return violations;
}

const CONVENTIONAL_COMMIT_RE =
  /^(?:Merge .+|Revert .+|(?:feat|fix|docs|style|refactor|perf|test|build|ci|chore|revert|merge)(?:\([a-z0-9._/,-]+\))?!?:\s+\S.*)$/;
const SAFE_STAGE_PACK_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const STRICT_SEMVER_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/;

function scanPlainTextHygiene(checkName, label, text, hashes, violations) {
  for (const rawUrl of extractUrls(text)) {
    if (!isAllowedUrl(rawUrl)) {
      violations.push({
        check: checkName,
        file: label,
        detail: `Unapproved external URL: ${rawUrl}`,
      });
    }
  }
  if (hashes.size > 0) {
    for (const digest of scanTextForHashes(text, hashes)) {
      violations.push({
        check: checkName,
        file: label,
        detail: `Matched salted hygiene digest ${digest}`,
      });
    }
  }
}

function checkCommitHistory(root, baseRef, hashes) {
  const violations = [];
  const logRes = git(
    root,
    [
      "log",
      "--format=%H%x1f%s%x1f%b%x1e",
      baseRef ? `${baseRef}..HEAD` : "-n",
      ...(baseRef ? [] : ["20"]),
    ],
    true,
  );
  if (logRes.status !== 0) {
    throw new Error(
      `Failed to read git commit log${baseRef ? ` (${baseRef}..HEAD)` : ""}: ${(logRes.stderr || "").trim()}`,
    );
  }
  const records = (logRes.stdout || "")
    .split("\x1e")
    .map((r) => r.trim())
    .filter(Boolean);
  for (const rec of records) {
    const [sha = "", subject = "", body = ""] = rec.split("\x1f");
    const shortSha = sha.slice(0, 8) || "commit";
    if (subject && !CONVENTIONAL_COMMIT_RE.test(subject)) {
      violations.push({
        check: "commit-hygiene",
        file: `commit:${shortSha}`,
        detail: "Commit subject does not follow Conventional Commits format",
      });
    }
    scanPlainTextHygiene(
      "commit-hygiene",
      `commit:${shortSha}`,
      `${subject}\n${body}`,
      hashes,
      violations,
    );
  }
  return violations;
}

function checkStagedPacksDir(root, relOrAbsDir, hashes) {
  const violations = [];
  const targetDir = path.resolve(root, relOrAbsDir || ".local-packs");
  const dirLabel =
    path.relative(root, targetDir).replace(/\\/g, "/") || ".local-packs";
  const rootStat = fs.lstatSync(targetDir, { throwIfNoEntry: false });
  if (!rootStat) {
    violations.push({
      check: "stage-schema",
      file: dirLabel,
      detail: `Staged pack directory not found: ${dirLabel}`,
    });
    return violations;
  }
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    violations.push({
      check: "stage-schema",
      file: dirLabel,
      detail: `Staged pack path must be a real directory: ${dirLabel}`,
    });
    return violations;
  }

  const indexPath = path.join(targetDir, "index.json");
  const indexStat = fs.lstatSync(indexPath, { throwIfNoEntry: false });
  if (!indexStat || indexStat.isSymbolicLink() || !indexStat.isFile()) {
    violations.push({
      check: "stage-schema",
      file: `${dirLabel}/index.json`,
      detail: "Missing regular index.json in staged directory",
    });
    return violations;
  }

  let index;
  try {
    index = JSON.parse(fs.readFileSync(indexPath, "utf8"));
  } catch (err) {
    violations.push({
      check: "stage-schema",
      file: `${dirLabel}/index.json`,
      detail: `Invalid JSON: ${err.message}`,
    });
    return violations;
  }
  if (index?.schema !== "tcg-packs-index-1" || !Array.isArray(index?.packs)) {
    violations.push({
      check: "stage-schema",
      file: `${dirLabel}/index.json`,
      detail:
        'Expected schema "tcg-packs-index-1" with an array of staged packs',
    });
    return violations;
  }

  const seenIds = new Set();
  for (const entry of index.packs) {
    const packId = entry?.packId;
    const packVersion = entry?.packVersion;
    if (typeof packId !== "string" || !SAFE_STAGE_PACK_ID.test(packId)) {
      violations.push({
        check: "stage-schema",
        file: `${dirLabel}/index.json`,
        detail: `Invalid staged packId "${String(packId)}"`,
      });
      continue;
    }
    if (seenIds.has(packId)) {
      violations.push({
        check: "stage-schema",
        file: `${dirLabel}/index.json`,
        detail: `Duplicate staged packId "${packId}"`,
      });
      continue;
    }
    seenIds.add(packId);
    if (
      typeof packVersion !== "string" ||
      !STRICT_SEMVER_RE.test(packVersion)
    ) {
      violations.push({
        check: "stage-schema",
        file: `${dirLabel}/${packId}/manifest.json`,
        detail: `Invalid staged packVersion "${String(packVersion)}"`,
      });
    }
    if (
      entry?.contentSha256 !== undefined &&
      (typeof entry.contentSha256 !== "string" ||
        !/^[a-f0-9]{64}$/.test(entry.contentSha256))
    ) {
      violations.push({
        check: "stage-schema",
        file: `${dirLabel}/index.json`,
        detail: `Invalid contentSha256 for staged pack "${packId}"`,
      });
    }
    const packDir = path.join(targetDir, packId);
    try {
      const manifest = preflightDir(packDir);
      if (manifest.packId !== packId || manifest.packVersion !== packVersion) {
        violations.push({
          check: "stage-schema",
          file: `${dirLabel}/${packId}/manifest.json`,
          detail: `Index metadata (${packId}@${packVersion}) disagrees with manifest.json (${manifest.packId}@${manifest.packVersion})`,
        });
      }
    } catch (err) {
      violations.push({
        check: "stage-schema",
        file: `${dirLabel}/${packId}`,
        detail: err.message,
      });
      continue;
    }
    for (const fileName of [
      "manifest.json",
      "board.json",
      "catalog.json",
      "client-pack.json",
      "rules.es5.js",
    ]) {
      const fAbs = path.join(packDir, fileName);
      const txt = fs.readFileSync(fAbs, "utf8");
      scanPlainTextHygiene(
        "stage-schema",
        `${dirLabel}/${packId}/${fileName}`,
        txt,
        hashes,
        violations,
      );
    }
  }
  return violations;
}

export function runHygieneCheck(options = {}) {
  const root = path.resolve(options.root || DEFAULT_ROOT);
  const includeUntracked = options.includeUntracked === true;
  const baseRef = options.base || null;
  const linksScope = options.linksScope === "docs" ? "docs" : "all";
  const checkLinks = options.checkLinks !== false;
  const checkCommits = options.checkCommits === true;
  const checkStageSchema = options.checkStageSchema ?? null;
  const blocklistPath =
    options.blocklist || process.env.TCG_HYGIENE_BLOCKLIST || null;

  const { hashes } = loadBlocklistHashes(blocklistPath);
  const files = listFiles(root, includeUntracked);
  const violations = [];
  const headingCache = new Map();
  let checkedLinks = 0;
  let checkedUrls = 0;

  for (const rel of files) {
    const abs = path.join(root, rel);
    const stat = fs.lstatSync(abs, { throwIfNoEntry: false });
    if (!stat) continue;
    if (stat.isSymbolicLink()) {
      violations.push({
        check: "binary-asset",
        file: rel,
        detail: "Symlinks are not allowed in repository files",
      });
      continue;
    }
    if (!stat.isFile()) continue;

    if (rel.startsWith("packs/")) {
      const packName = rel.split("/")[1];
      if (packName && !ALLOWED_PACK_DIRS.has(packName)) {
        violations.push({
          check: "pack-allowlist",
          file: rel,
          detail: `Unexpected pack directory under packs/: ${packName}`,
        });
      }
    }

    const ext = path.extname(rel).toLowerCase();
    if (BINARY_EXTENSIONS.has(ext) && !ALLOWED_BINARY_FILES.has(rel)) {
      violations.push({
        check: "binary-asset",
        file: rel,
        detail: `Disallowed binary/media asset extension '${ext}'`,
      });
      continue;
    }

    const buf = fs.readFileSync(abs);
    if (buf.includes(0)) {
      violations.push({
        check: "binary-asset",
        file: rel,
        detail: "Unexpected binary NUL bytes in tracked text file",
      });
      continue;
    }

    const text = buf.toString("utf8");

    const skipUrlScan =
      URL_SKIP_FILES.has(rel) ||
      URL_SKIP_PREFIXES.some((prefix) => rel.startsWith(prefix));
    if (!skipUrlScan) {
      for (const rawUrl of extractUrls(text)) {
        checkedUrls++;
        if (!isAllowedUrl(rawUrl)) {
          violations.push({
            check: "url-allowlist",
            file: rel,
            detail: `Unapproved external URL: ${rawUrl}`,
          });
        }
      }
    }

    if (hashes.size > 0 && !URL_SKIP_FILES.has(rel)) {
      const digestHits = scanTextForHashes(text, hashes);
      for (const digest of digestHits) {
        violations.push({
          check: "blocklist-hash",
          file: rel,
          detail: `Matched salted hygiene digest ${digest}`,
        });
      }
    }

    if (isPrivateIpGuardTarget(rel)) {
      for (const ip of extractPrivateIpv4Literals(text)) {
        violations.push({
          check: "private-ip",
          file: rel,
          detail: `Disallowed RFC1918/CGNAT private IPv4 literal: ${ip}`,
        });
      }
    }

    if (
      ext === ".md" &&
      checkLinks &&
      (linksScope === "all" || isDocScopePath(rel))
    ) {
      const stripped = stripMarkdownCode(text);
      const mdDir = path.dirname(rel);
      for (const rawHref of extractMarkdownLinks(stripped)) {
        const withoutTitle = normalizeMarkdownHref(rawHref);
        const hashIdx = withoutTitle.indexOf("#");
        const targetWithQuery =
          hashIdx >= 0 ? withoutTitle.slice(0, hashIdx) : withoutTitle;
        const rawFrag = hashIdx >= 0 ? withoutTitle.slice(hashIdx + 1) : "";
        const target = targetWithQuery.split("?")[0];
        if (/^[a-z][a-z0-9+.-]*:/i.test(target)) continue;
        if (!target && !rawFrag) continue;
        const resolvedAbs = target ? path.resolve(root, mdDir, target) : abs;
        const relFromRoot = path
          .relative(root, resolvedAbs)
          .replace(/\\/g, "/");
        checkedLinks++;
        if (
          relFromRoot.startsWith("..") ||
          path.isAbsolute(relFromRoot) ||
          !pathExistsCaseExact(root, relFromRoot)
        ) {
          violations.push({
            check: "markdown-links",
            file: rel,
            detail: `Broken or case-mismatched relative link: ${rawHref}`,
          });
          continue;
        }
        if (rawFrag && path.extname(relFromRoot).toLowerCase() === ".md") {
          let decodedFrag;
          try {
            decodedFrag = decodeURIComponent(rawFrag).toLowerCase();
          } catch {
            violations.push({
              check: "markdown-links",
              file: rel,
              detail: `Malformed URI fragment in link: ${rawHref}`,
            });
            continue;
          }
          if (!headingCache.has(relFromRoot)) {
            const targetText = fs.readFileSync(resolvedAbs, "utf8");
            headingCache.set(
              relFromRoot,
              collectMarkdownHeadingSlugs(targetText),
            );
          }
          const headings = headingCache.get(relFromRoot);
          if (!headings.has(decodedFrag)) {
            violations.push({
              check: "markdown-links",
              file: rel,
              detail: `Missing markdown heading anchor '#${rawFrag}' in ${relFromRoot}`,
            });
          }
        }
      }
    }
  }

  if (checkLinks && files.includes("README.md")) {
    const readmeRaw = fs.readFileSync(path.join(root, "README.md"), "utf8");
    const readmeLinks = new Set(
      extractMarkdownLinks(stripMarkdownCode(readmeRaw)).map((href) =>
        normalizeMarkdownHref(href).split("#")[0].replace(/^\.\//, ""),
      ),
    );
    const adrNumbers = new Map();
    for (const rel of files) {
      if (rel.startsWith("docs/adr/") && rel.endsWith(".md")) {
        const base = path.basename(rel);
        const m = /^(\d{4})-[a-z0-9-]+\.md$/.exec(base);
        if (!m) {
          violations.push({
            check: "adr-hygiene",
            file: rel,
            detail: `ADR filename must match NNNN-slug.md: ${base}`,
          });
        } else {
          const num = Number.parseInt(m[1], 10);
          if (adrNumbers.has(num)) {
            violations.push({
              check: "adr-hygiene",
              file: rel,
              detail: `Duplicate ADR number ${m[1]} (already used by ${adrNumbers.get(num)})`,
            });
          } else {
            adrNumbers.set(num, rel);
          }
        }
        if (!readmeLinks.has(rel)) {
          violations.push({
            check: "adr-hygiene",
            file: rel,
            detail: `ADR file is not linked from README.md: ${rel}`,
          });
        }
      } else if (rel.startsWith("docs/ops/") && rel.endsWith(".md")) {
        if (!readmeLinks.has(rel)) {
          violations.push({
            check: "adr-hygiene",
            file: rel,
            detail: `Ops documentation file is not linked from README.md: ${rel}`,
          });
        }
      }
    }
    const sortedNums = Array.from(adrNumbers.keys()).sort((a, b) => a - b);
    for (let i = 0; i < sortedNums.length; i++) {
      const expected = i + 1;
      if (sortedNums[i] !== expected) {
        violations.push({
          check: "adr-hygiene",
          file: adrNumbers.get(sortedNums[i]) || "docs/adr/",
          detail: `ADR numbering gap: expected ${String(expected).padStart(4, "0")}, found ${String(sortedNums[i]).padStart(4, "0")}`,
        });
        break;
      }
    }
  }

  if (baseRef) {
    const numstat = git(root, ["diff", "--numstat", baseRef], true);
    if (numstat.status !== 0) {
      throw new Error(
        `Invalid --base ref '${baseRef}': ${(numstat.stderr || "").trim()}`,
      );
    }
    for (const line of (numstat.stdout || "").split("\n")) {
      if (!line.startsWith("-\t-\t")) continue;
      const diffFile = line.slice(4);
      if (!ALLOWED_BINARY_FILES.has(diffFile)) {
        violations.push({
          check: "binary-diff",
          file: diffFile,
          detail: `Binary diff detected against ${baseRef}`,
        });
      }
    }
    violations.push(...checkApiCompatibility(root, baseRef));
  }

  if (checkCommits) {
    violations.push(...checkCommitHistory(root, baseRef, hashes));
  }
  if (options.commitMsgFile) {
    const msgText = fs.readFileSync(
      path.resolve(root, options.commitMsgFile),
      "utf8",
    );
    const firstLine = msgText.split(/\r?\n/)[0] || "";
    if (!firstLine.trim() || !CONVENTIONAL_COMMIT_RE.test(firstLine.trim())) {
      violations.push({
        check: "commit-hygiene",
        file: options.commitMsgFile,
        detail: "Commit message title does not follow Conventional Commits",
      });
    }
    scanPlainTextHygiene(
      "commit-hygiene",
      options.commitMsgFile,
      msgText,
      hashes,
      violations,
    );
  }
  if (checkStageSchema !== null) {
    violations.push(...checkStagedPacksDir(root, checkStageSchema, hashes));
  }

  return {
    ok: violations.length === 0,
    filesScanned: files.length,
    checkedLinks,
    checkedUrls,
    violations,
  };
}

function parseCliArgs(argv) {
  const opts = {
    help: false,
    json: false,
    includeUntracked: false,
    base: null,
    root: null,
    blocklist: null,
    linksScope: "all",
    checkLinks: true,
    checkCommits: false,
    commitMsgFile: null,
    checkStageSchema: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") opts.help = true;
    else if (arg === "--json") opts.json = true;
    else if (arg === "--include-untracked") opts.includeUntracked = true;
    else if (arg === "--check-links") opts.checkLinks = true;
    else if (arg === "--check-commits") opts.checkCommits = true;
    else if (arg === "--check-stage-schema") {
      const next = argv[i + 1];
      if (next && !next.startsWith("-")) {
        opts.checkStageSchema = next;
        i++;
      } else {
        opts.checkStageSchema = ".local-packs";
      }
    } else if (arg.startsWith("--check-stage-schema=")) {
      opts.checkStageSchema = arg.slice(21) || ".local-packs";
    } else if (arg === "--links-scope") {
      const val = argv[++i];
      if (val !== "docs" && val !== "all") {
        throw new Error(
          `Invalid --links-scope '${String(val)}': expected docs or all`,
        );
      }
      opts.linksScope = val;
    } else if (arg.startsWith("--links-scope=")) {
      const val = arg.slice(14);
      if (val !== "docs" && val !== "all") {
        throw new Error(`Invalid --links-scope '${val}': expected docs or all`);
      }
      opts.linksScope = val;
    } else if (arg === "--commit-msg-file") {
      const val = argv[++i];
      if (!val || val.startsWith("-")) {
        throw new Error("Missing value for --commit-msg-file");
      }
      opts.commitMsgFile = val;
    } else if (arg.startsWith("--commit-msg-file=")) {
      opts.commitMsgFile = arg.slice(18);
    } else if (arg === "--base" || arg === "--root" || arg === "--blocklist") {
      const val = argv[++i];
      if (!val || val.startsWith("-")) {
        throw new Error(`Missing value for ${arg}`);
      }
      opts[arg.slice(2)] = val;
    } else if (arg.startsWith("--base=")) opts.base = arg.slice(7);
    else if (arg.startsWith("--root=")) opts.root = arg.slice(7);
    else if (arg.startsWith("--blocklist=")) opts.blocklist = arg.slice(12);
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return opts;
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  let opts;
  try {
    opts = parseCliArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`HYGIENE_CLI_ERROR: ${err?.message || err}`);
    process.exit(2);
  }
  if (opts.help) {
    console.log(
      "Usage: node scripts/check-ip-hygiene.mjs [--base <ref>] [--include-untracked] [--check-links] [--links-scope <docs|all>] [--check-commits] [--commit-msg-file <path>] [--check-stage-schema [dir]] [--blocklist <path>] [--root <dir>] [--json] [--help]\n" +
        "Runs allowlist-first binary/URL/pack gates, case-exact markdown relative link & heading-anchor checks, salted blocklist checks, optional staged-pack schema validation, and optional base-diff API/commit checks.",
    );
    process.exit(0);
  }
  try {
    const report = runHygieneCheck(opts);
    if (opts.json) {
      console.log(JSON.stringify(report, null, 2));
    } else if (report.ok) {
      console.log(
        `✔ IP-hygiene & link check passed (${report.filesScanned} files, ${report.checkedLinks} relative links, ${report.checkedUrls} URLs, 0 violations)`,
      );
    } else {
      console.error(
        `✖ IP-hygiene check failed with ${report.violations.length} violation(s):`,
      );
      for (const v of report.violations) {
        console.error(`  - [${v.check}] ${v.file}: ${v.detail}`);
      }
    }
    if (!report.ok) process.exitCode = 1;
  } catch (err) {
    console.error(`HYGIENE_CHECK_ERROR: ${err?.message || err}`);
    process.exitCode = 1;
  }
}
