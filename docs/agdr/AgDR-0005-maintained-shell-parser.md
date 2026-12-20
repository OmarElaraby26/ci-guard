---
id: AgDR-0005
timestamp: 2026-12-20T14:00:00Z
agent: platform-engineer
model: claude-sonnet-5-5
session: 74379756-d72f-4464-9054-f7c87528c83e
trigger: user-prompt
status: proposed
category: security
---

# Maintained shell parser for the Bash gate

> In the context of replacing the hand-written parser in `src/plugin/shell.js` (ticket #30), facing a choice between mvdan/sh through WebAssembly, tree-sitter-bash, unbash and other parsers, I propose `unbash`, to achieve a syntax tree that matches bash on every shape of the test corpus, accepting a young single-maintainer dependency that must be pinned, fuzzed against real bash and bounded in input size.

Status is `proposed`. The repository owner decides before the build phase. No code changes with this record.

## Context

- The gate decides allow or deny from `src/plugin/shell.js` (928 lines, no dependencies). PR #26 needed 6 review rounds. Each fix exposed a new shape.
- Issues #27, #28 and #29 and the comments on #30 list more shapes. #28 is `$'\x67h'`. #27 is the here-doc and `$(...)` shapes. Review 6428556131 and 6428624830 add `case_fn`, `${x//)/y}` and the delimiter line with `)`.
- AgDR-0003 and AgDR-0004 fix the rules for stdin and for an unreadable command. They stay. The parser change replaces only tokenising and matching.
- The plugin ships as one bundle, `plugin/dist/index.cjs` (71,648 bytes), built by `scripts/build.mjs` with esbuild. Each hook call starts a new Node 24 process through `plugin/hooks/run.sh`.
- Bash is the shell that the gate must model. The probe machine runs GNU bash 5.2.21. Other bash versions, dash and busybox are not covered by the measurements.

## Options Considered

| Option | Kind and maintainer | Licence | Last release (checked 2026-12-20) | Verdict |
|--------|---------------------|---------|-----------------------------------|---------|
| `unbash` 6.0.6 | Pure JavaScript, one maintainer (webpro), repository created 2026-02-25 | ISC | 2026-12-06, 28 releases, no runtime dependencies | Recommended |
| `sh-syntax` 0.8.7 | mvdan/sh compiled to WebAssembly, third party, one npm maintainer (JounQin) | MIT | 2026-11-15 | Runner-up |
| `tree-sitter-bash` 0.25.1 with `web-tree-sitter` 0.27.3 | WebAssembly, tree-sitter organisation | MIT | grammar 2025-12-02, runtime 2026-12-14 | Rejected |
| `bash-parser` 0.5.0 | Pure JavaScript | MIT | 2017-06-22 tag, npm 2022-06-13 | Rejected |
| `mvdan-sh` 0.10.1 | GopherJS build of mvdan/sh | BSD-3-Clause | 2025-04-10, deprecated | Rejected |
| Keep the hand-written parser | In repository | MIT | n/a | Rejected by the owner on 2026-12-18 |

Facts behind the table:

- mvdan/sh is the most established grammar implementation. Its README names `sh-syntax` as the JavaScript route and calls `mvdan-sh` archived ([README](https://github.com/mvdan/sh#javascript), [issue 1145](https://github.com/mvdan/sh/issues/1145)). `sh-syntax` is not maintained by mvdan. The `go.mod` on its main branch pins mvdan/sh `v3.14.1-0.20261114222558-6f0102cc00b2` while mvdan/sh released v3.15.0 on 2026-12-01 ([sh-syntax](https://github.com/un-ts/sh-syntax), [npm](https://www.npmjs.com/package/sh-syntax)). It has npm provenance (SLSA v1).
- `unbash` states "Currently at Bash v5.3", is tolerant, and returns `errors` with positions ([repository](https://github.com/webpro-nl/unbash), [npm](https://www.npmjs.com/package/unbash)). Open issue 36 reports a 100-fold slowdown on runs of unclosed `$(` since 6.0.6 ([issue 36](https://github.com/webpro-nl/unbash/issues/36)). `npm view` shows no provenance attestation for it.
- `tree-sitter-bash` has 107 open issues and its last commit on the default branch is dated 2025-12-02 ([repository](https://github.com/tree-sitter/tree-sitter-bash), [web-tree-sitter](https://www.npmjs.com/package/web-tree-sitter)). Its native install needs `node-gyp-build`. The WebAssembly route avoids that.
- `bash-parser` has no GitHub release since 2017-06-22 and no npm publish since 2022-06-13 ([repository](https://github.com/vorpaljs/bash-parser)).
- No open security advisory exists for mvdan/sh or sh-syntax (GitHub security advisories API returned an empty list on 2026-12-20). This check was not run for the other repositories.

## Method

Scratch directory outside the repository. Versions as in the table. Node 24.22.1. GNU bash 5.2.21 as ground truth.

1. Corpus A: 137 shapes in three groups. They cover #27, #28, the PR 31 review shapes, `case` inside `$(...)` and `<(...)`, `coproc`, arithmetic, here-docs with continuation, `time`, `select`, extglob and negative cases. Each shape holds a stub command `zz`. Real bash runs the shape with `zz` as a function that writes to a log. The log says whether bash ran `zz`. Candidates parse the same text, and a walker lists every simple command name that a candidate tree holds.
2. Corpus B: the 1,032 unique command texts that the plugin test suite passes to `parse()`. It holds the stdin, stdin-edges, repeat, alias, unreadable and everyday-command suites. Each text goes through `bash -n` and through each candidate.
3. Bypass check: the 12 corpus B texts that candidates accept and `bash -n` rejects (the PR 31 shapes). Each text runs in real bash with `gh pr ready 42` replaced by `zz pr ready 42`.
4. ANSI-C check: 39 `$'...'` bodies, compared with `printf %s $'...'` in bash.
5. Timing: cold process time, warm parse time and bundle size. The cold times use esbuild bundles of a small entry per candidate (the build settings of `scripts/build.mjs`). Each number is the median of 40 runs, interleaved, on a shared machine with noisy load.

## Results

### Correctness on corpus A (137 shapes)

"Miss" means bash ran `zz` and the tree has no `zz` command. "False reject" means bash accepts and the parser reports an error. "False accept" means bash rejects and the parser reports none. Three shapes (`eval 'zz'`, `bash -c 'zz'`, `trap 'zz' EXIT`) hold the command in a string. Every parser misses them, so the rule layer keeps re-parsing such strings. The table excludes them.

| Candidate | Agrees with bash | Miss | False reject | False accept |
|-----------|------------------|------|--------------|--------------|
| unbash | 131 of 134 | 0 | 0 | 0 |
| sh-syntax | 121 of 134 | 0 | 8 | 2 |
| tree-sitter-bash | 110 of 134 | 7 | 12 | 2 |
| bash-parser | 76 of 134 | 11 | 41 | 0 |

The three shapes that unbash does not match are over-detections. They are `${x/$(zz)/}`, `"${x:+$(zz)}"` and `coproc zz` inside `$(...)`, where bash does not run `zz` in the probe. An over-detection can cause a false denial but never a bypass.

Findings per candidate:

- unbash gives a correct tree for `$'\x7az'`, `case` inside `$(...)` and `<(...)`, `coproc`, `time`, here-docs (quoted, `<<-`, nested, with backslash continuation), `$((cmd); cmd)` read as a substitution, and `${x//)/y}`.
- sh-syntax rejects `$((cd /; zz) | cat)` and `$((echo a); zz)`, which bash reads as substitutions (the mvdan/sh issue 686 class). It rejects `a[1]=b zz`. It rejects, with an error, the five here-doc shapes where bash 5.2 ends a here-doc on a line such as `EOF)`.
- tree-sitter-bash returns no error and a wrong tree for `coproc zz`, `coproc N { zz; }`, `time zz`, `time -p zz`, `z\<newline>z a` and nested backticks. The gate would allow a command that bash runs. It reports an error on `${x//)/y}`, `cat <<EOF; zz a`, two here-docs on one line, `select`, and `;&` in `case`.
- bash-parser fails on `$'...'`, `<(...)`, here-strings, `case` inside `$(...)` and `|&`. It is out.

### The here-doc bypass in sh-syntax (corpus B)

Bash 5.2.21 ends a here-doc inside `$( )` or `<( )` on a line such as `EOF)`. POSIX reads that line as body text ([bash manual, here documents](https://www.gnu.org/software/bash/manual/bash.html#Here-Documents), [POSIX 2.7.4](https://pubs.opengroup.org/onlinepubs/9699919799/utilities/V3_chap02.html#tag_18_07_04)). A text can therefore parse cleanly in mvdan/sh and hide a command that bash runs. These 12 texts come from the PR 31 shapes. Example: `x=$(cat <<EOF`, `body`, `EOF)`, `zz pr ready 42`, `EOF`, `)` on separate lines.

| Candidate | Texts that bash runs `zz` in | Parser accepts and tree has no `zz` | Parser reports an error or shows `zz` |
|-----------|------------------------------|-------------------------------------|----------------------------------------|
| sh-syntax | 12 of 12 | 12 | 0 |
| tree-sitter-bash | 12 of 12 | 5 | 7 |
| unbash | 12 of 12 | 0 | 12 (error set and `zz` in the tree) |

dash and busybox sh did not run `zz` for any of these texts in the probe (they read `EOF)` as body). The gate targets the shell that Claude Code uses, which is bash. Bash 5.3 changed the parsing of command substitutions. This record does not test bash 5.3.

### Correctness on corpus B (1,032 texts, `bash -n` as reference)

| Candidate | Both accept | Both reject | False reject | False accept |
|-----------|-------------|-------------|--------------|--------------|
| unbash | 993 | 29 | 10 | 0 |
| sh-syntax | 1,001 | 17 | 2 | 12 |
| tree-sitter-bash | 972 | 23 | 31 | 6 |
| bash-parser | 784 | 28 | 219 | 1 |

- All 10 unbash false rejects use `esac` as a `case` pattern inside `<( )` (`a|esac)`). They are denials of a rare valid command, so they fail closed.
- The 12 sh-syntax false accepts are the bypass texts above.
- A parser false reject is a denial. A parser false accept is a risk only when the tree also lacks the command.

### ANSI-C quoting (issue 28)

- unbash decodes `$'...'` in its `value` field. It matched bash on 33 of 39 bodies. The six differences are bytes above 0x7f (`\xff`, `\377`, `\777`, `\xe9`, a lone surrogate), which a JavaScript string cannot hold, and `\<newline>`, which bash keeps and unbash drops.
- No difference can turn a non-gated word into a gated one. A word equal to a gated name uses ASCII only.
- sh-syntax and tree-sitter-bash return the raw text. The consumer must decode it (about 30 lines).

### Cost per hook call

Cold time per call is the median of 40 interleaved runs of `node` on a bundle, with one parse of `git add ... && git commit -m ... && git push ...`. The "hook" row runs the current `plugin/hooks/run.sh bash-gate` with the same command.

| Measure | Current hook | unbash | sh-syntax | tree-sitter-bash |
|---------|--------------|--------|-----------|------------------|
| Empty `node` process (baseline) | 59 ms | 59 ms | 59 ms | 59 ms |
| Median cold process with one parse | 82 ms (whole hook) | 65 ms | 150 ms | 739 ms |
| Added to a hook call | 0 | about +7 ms | about +91 ms | about +680 ms |
| Warm parse, typical command | n/a | 0.03 ms | 0.22 ms | 0.05 ms |
| Warm parse, 200-line script | n/a | 0.96 ms | 7.9 ms | 3.9 ms |
| Added size in `plugin/dist` | 0 | 262,144 bytes inlined in `index.cjs` | 79,723 bytes inlined plus `main.wasm` 4,137,001 bytes | 185,285 bytes inlined plus 212,756 and 1,358,224 bytes of WebAssembly |

- The expected hook time after the change is about 89 ms with unbash, 173 ms with sh-syntax and 763 ms with tree-sitter-bash. The machine was loaded, so treat the numbers as ratios. The build phase repeats the measurement on the real hook.
- The unbash tree is lazy. The warm figure includes a full walk with `forEachChild`.
- Worst case on unclosed `$(`: unbash takes 84 ms for 1,000 openers and 237 ms for `echo $(x ` repeated 2,000 times (issue 36). sh-syntax takes 34 and 46 ms. tree-sitter-bash takes under 7 ms. A cap on command length bounds this cost.

### Packaging

- unbash is pure JavaScript. esbuild inlines it with no change to `scripts/build.mjs`. The licence notice (ISC) must go to a third-party notice file, as the action bundles do through `licenseText`.
- sh-syntax needs a separate `main.wasm` file next to `index.cjs`. The `sh-syntax/sync` entry reads `../../main.wasm` relative to the bundle, which fails in `plugin/dist`. The workable route is the async `getProcessor(bytes)` from the main entry, which makes `parse` asynchronous. The `parse` of `shell.js` is synchronous today.
- tree-sitter-bash needs two WebAssembly files and an asynchronous initialisation (`Parser.init`, `Language.load`).

## Decision (proposed)

Choose `unbash`.

Reasons:

1. It is the only candidate with no miss, no false reject and no false accept on corpus A, and none that hides a command on the 12 bypass texts.
2. It adds about 7 ms to a hook call and 262 KB to the bundle. The WebAssembly options add about 90 ms or about 680 ms.
3. It needs no WebAssembly file, no asynchronous start and no change to the build.
4. It decodes `$'...'` itself, which closes #28 without new code.

Risks and conditions for the build phase:

- Maintenance: one maintainer and a repository under 10 months old. Pin the exact version (`6.0.6`) in `package.json` and the lockfile. The bundle carries the code, so a later upstream change cannot alter a shipped plugin.
- Verified against one bash only (5.2.21). Before merge, run a differential test against bash in a sandbox, with mutations of corpus B, and add the 137 shapes as permanent tests.
- Fail closed: deny when any `Script` node in the tree, including each nested substitution script, has a non-empty `errors` list. Unbash is tolerant and nests errors, so a check on the root only is not enough.
- Bound the cost: deny a command longer than a fixed limit (for example 64 KB) and nesting deeper than the existing `MAX_DEPTH`. This limits the quadratic case in issue 36.
- Keep re-parsing strings that carry commands (`eval`, `sh -c`, `trap`, `xargs`, here-strings). No parser reads them.
- Fallback: if the owner will not accept the dependency profile, choose `sh-syntax`. Then the gate also needs a bash-specific here-doc check (a line that starts with the delimiter and holds `)` inside `$( )` or `<( )` denies), asynchronous parsing and a `main.wasm` file in `plugin/dist`.

## Consequences

- Phase 2 replaces tokenising, quote handling, substitution, here-doc and `case` scanning in `shell.js` with a walk over the unbash tree. `rules.js`, `analyze` and the reason codes stay.
- The 10 unbash false rejects (`esac` as a pattern) become a documented accepted over-denial.
- The README and design section 10.3 keep their residual lists. #29 (wrappers, `xargs`, `--rcfile`) stays open and is outside the parser.
- The plugin gains one runtime dependency inside a security gate. The lockfile pins it, and the build writes its licence into the bundle notices.

## Artifacts

- Prototype and measurement scripts: scratch directory only, not committed. Shape list: 137 shapes. Corpus: 1,032 texts captured from the plugin test suite.
- Sources: [mvdan/sh](https://github.com/mvdan/sh), [sh-syntax](https://github.com/un-ts/sh-syntax), [unbash](https://github.com/webpro-nl/unbash), [tree-sitter-bash](https://github.com/tree-sitter/tree-sitter-bash), [web-tree-sitter](https://www.npmjs.com/package/web-tree-sitter), [bash-parser](https://github.com/vorpaljs/bash-parser), [mvdan-sh](https://www.npmjs.com/package/mvdan-sh), [bash manual, ANSI-C quoting](https://www.gnu.org/software/bash/manual/bash.html#ANSI_002dC-Quoting).
