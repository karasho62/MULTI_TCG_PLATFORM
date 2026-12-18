## Summary

- Concise summary of the changes included in this pull request.

## Linked Issues

- Closes #
- Related to #10

## Verification Checklist

- [ ] `npm run format:check`
- [ ] `npm run ci:fast` (typechecks, workspace unit tests, Studio build, Nakama ES5 bundle `< 1.5 MB`)
- [ ] `node scripts/check-ip-hygiene.mjs --base origin/main --check-commits`
- [ ] `node scripts/check-ip-hygiene.mjs --check-stage-schema .local-packs`
- [ ] `node --check scripts/*.mjs scripts/test/*.mjs && npm run test:scripts`
- [ ] `docker compose config --quiet`
- [ ] `PERF_BUDGET_MULTIPLIER=1.5 node scripts/run-perf-bench.mjs --require-all`
- [ ] `GODOT_BIN=~/.local/bin/godot43 npm run test:godot`

## IP & Repository Hygiene

- [ ] Confirmed zero restricted third-party names, external pack assets, binary leaks, or unapproved external URLs appear in code, tests, docs, commits, or PR text.
