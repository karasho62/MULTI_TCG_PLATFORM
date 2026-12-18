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

function stripMarkdownCode(markdown) {
  const withoutFences = markdown.replace(
    /^(```|~~~)[^\n]*\n[\s\S]*?^\1[ \t]*$/gm,
    "",
  );
  return withoutFences.replace(/`[^`\n]*`/g, "");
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

export function runHygieneCheck(options = {}) {
  const root = path.resolve(options.root || DEFAULT_ROOT);
  const includeUntracked = options.includeUntracked === true;
  const baseRef = options.base || null;
  const blocklistPath =
    options.blocklist || process.env.TCG_HYGIENE_BLOCKLIST || null;

  const { hashes } = loadBlocklistHashes(blocklistPath);
  const files = listFiles(root, includeUntracked);
  const violations = [];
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

    if (ext === ".md") {
      const stripped = stripMarkdownCode(text);
      const mdDir = path.dirname(rel);
      for (const match of stripped.matchAll(/\[[^\]]+\]\(([^)]+)\)/g)) {
        const rawHref = match[1].trim();
        const withoutTitle = rawHref.split(/\s+/)[0] || "";
        const target = withoutTitle.split("#")[0].split("?")[0];
        if (!target || /^[a-z][a-z0-9+.-]*:/i.test(target)) continue;
        const resolvedAbs = path.resolve(root, mdDir, target);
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
        }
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
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") opts.help = true;
    else if (arg === "--json") opts.json = true;
    else if (arg === "--include-untracked") opts.includeUntracked = true;
    else if (arg === "--base" || arg === "--root" || arg === "--blocklist") {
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
      "Usage: node scripts/check-ip-hygiene.mjs [--base <ref>] [--include-untracked] [--blocklist <path>] [--root <dir>] [--json] [--help]\n" +
        "Runs allowlist-first binary/URL/pack gates, case-exact markdown relative link checks, salted blocklist checks, and optional base-diff API compatibility checks.",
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
