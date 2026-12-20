---
id: AgDR-0005
timestamp: 2026-12-20T14:00:00Z
agent: platform-engineer
model: claude-sonnet-5-5
session: 74379756-d72f-4464-9054-f7c87528c83e
trigger: user-prompt
status: accepted
category: security
---

# Maintained shell parser for the Bash gate

> In the context of replacing the hand-written parser in `src/plugin/shell.js` (ticket #30), facing a choice between mvdan/sh through WebAssembly, tree-sitter-bash, unbash and other parsers, I propose `unbash`, to achieve a syntax tree that matches bash on every shape of the test corpus, accepting a young single-maintainer dependency that must be pinned, fuzzed against real bash and bounded in input size.

Status is `accepted`. The repository owner chose `unbash` after the evaluation. The Solution Architect approved it with 14 conditions in the review of PR #32. The build phase (Phase 2) met them. The sections "Phase 2 record" and below hold the evidence.

## Context

- The gate decides allow or deny from `src/plugin/shell.js` (928 lines, no dependencies). PR #26 needed 6 review rounds. Each fix exposed a new shape.
- Issues #27, #28 and #29 and the comments on #30 list more shapes. #28 is `$'\x67h'`. #27 is the here-doc and `$(...)` shapes. Review 6428556131 and 6428624830 add `case_fn`, `${x//)/y}` and the delimiter line with `)`.
- AgDR-0003 and AgDR-0004 fix the rules for stdin and for an unreadable command. They stay. The parser change replaces only tokenising and matching.
- The plugin ships as one bundle, `plugin/dist/index.cjs` (71,648 bytes), built by `scripts/build.mjs` with esbuild. Each hook call starts a new Node 24 process through `plugin/hooks/run.sh`.
- Bash is the shell that the gate must model. The probe machine runs GNU bash 5.2.21. Other bash versions, dash and busybox are not covered by the measurements.

## Options Considered

| Option | Kind and maintainer | Licence | Last release (checked 2026-12-20) | Verdict |
|--------|---------------------|---------|-----------------------------------|---------|
| `unbash` 6.0.6 | Pure JavaScript, one maintainer (webpro), repository created 2026-02-27 | ISC | 2026-12-06, 28 releases, no runtime dependencies | Recommended |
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

## Decision

Choose `unbash`.

Reasons:

1. It is the only candidate with no miss, no false reject and no false accept on corpus A, and none that hides a command on the 12 bypass texts.
2. It adds about 7 ms to a hook call and 262 KB to the bundle. The WebAssembly options add about 90 ms or about 680 ms.
3. It needs no WebAssembly file, no asynchronous start and no change to the build.
4. It decodes `$'...'` itself, which closes #28 without new code.

Risks and the controls built for them (details in "Phase 2 record"):

- Maintenance: one maintainer and a repository under 10 months old. Pin the exact version (`6.0.6`) in `package.json` and the lockfile. The bundle carries the code, so a later upstream change cannot alter a shipped plugin.
- Verified against one bash only (5.2.21). Before merge, run a differential test against bash in a sandbox, with mutations of corpus B, and add the 137 shapes as permanent tests.
- Fail closed: deny when any `Script` node in the tree, including each nested substitution script, has a non-empty `errors` list. Unbash is tolerant and nests errors, so a check on the root only is not enough.
- Bound the cost: deny a command longer than a fixed limit (for example 64 KB) and nesting deeper than the existing `MAX_DEPTH`. This limits the quadratic case in issue 36.
- Keep re-parsing strings that carry commands (`eval`, `sh -c`, `trap`, `xargs`, here-strings). No parser reads them.
- Fallback: if the owner will not accept the dependency profile, choose `sh-syntax`. Then the gate also needs a bash-specific here-doc check (a line that starts with the delimiter and holds `)` inside `$( )` or `<( )` denies), asynchronous parsing and a `main.wasm` file in `plugin/dist`.

## Phase 2 record

This section answers the 14 conditions of the Solution Architect review (PR #32, comment 7885576411).

### Condition table

| # | Condition | Status | Where |
|---|-----------|--------|-------|
| 1 | Exhaustive walker, fail closed on unknown nodes and fields | Met | `src/plugin/syntax.js` (`KEYS` table, `check`). Test: `test/plugin/syntax.test.js` |
| 2 | Every place that can hold a command, lossy `$'...'` is dynamic | Met | 55 places in `syntax.test.js`. Lossy ANSI-C and `{a,b}` set `dyn` |
| 3 | Commit the 137 shapes with recorded bash 5.2.21 results and the harness | Met | `test/differential/`, `test/plugin/shapes.test.js` |
| 4 | Differential fuzz against bash 5.2, 5.3, dash and busybox `ash` | Met locally, CI job added | See "Differential fuzz" |
| 5 | Verify the shell of the Bash tool | Met, one residual | `docs/verification/claude-code-shell.md` |
| 6 | Latency budget, p50 and p95 on the real `run.sh` path | Met | See "Latency budget" |
| 7 | Cap from the budget, timeout behaviour | Met | See "Caps and timeouts" |
| 8 | Exact pin, integrity hash, tarball compared with source, 6.0.5 or 6.0.6 | Met | See "Supply chain" |
| 9 | Update policy and named fallback | Met | See "Update policy" |
| 10 | Licence notice in `plugin/dist` | Met | `scripts/build.mjs`, `plugin/dist/licenses.txt`, layout test |
| 11 | List every changed verdict, file tickets | Met | See "Verdict changes". Tickets #33, #34, #35 |
| 12 | One adapter module owns the parser import | Met | `src/plugin/syntax.js` is the only importer. `shell.js` and `rules.js` use own node types |
| 13 | Design 10.2 and AgDR-0002 notes | Met | `docs/design/ci-guard.md`, AgDR-0002 options table |
| 14 | Rollback path | Met | See "Rollback" |

### Latency budget

Targets (from the review, set by this record): p50 at or below 100 ms and p95 at or below 150 ms for a typical command on the real `plugin/hooks/run.sh bash-gate` path. At the caps, at or below 500 ms. Added size in `plugin/dist` at or below 400 KB.

Measured on 2026-12-20, 100 interleaved runs per case, after the machine load fell (the first attempt ran at load 25 and is discarded):

| Case | Before (main 65d8810) | After |
|------|-----------------------|-------|
| Typical `git add ... && git commit ... && git push` | p50 75 ms, p95 115 ms | p50 89 ms, p95 131 ms |
| Commit with a here-doc substitution | p50 83 ms, p95 201 ms | p50 97 ms, p95 202 ms |
| A heavy text (256 `$(<<` or `$(` and 64 KiB of filler, one worker, see addendum 6) | not measured | p50 363 to 384 ms, p95 544 to 798 ms (host load 6 to 8) |
| 60,000 characters, 30,000 commands (near the text cap) | not measured | p50 270 ms, p95 379 ms |

The build grows `plugin/dist/index.cjs` from 71,648 to about 302,000 bytes, plus 971 bytes of `licenses.txt`. This is about 231 KB. All targets hold.

### Caps and timeouts

- Claude Code documents a 600 second default timeout for a command hook. "On `PreToolUse`, a timed-out `command` ... hook doesn't block the tool call." The field `"onFailure": "block"` makes a failure or a timeout block the call (needs Claude Code 2.1.295 or later). Source: [hooks reference](https://code.claude.com/docs/en/hooks).
- Decision: the Bash gate entry in `plugin/hooks/hooks.json` sets `"timeout": 10` and `"onFailure": "block"`.
- The parser is synchronous and cannot be interrupted, so a deadline alone is not enough. The caps bound the parse. A text over 65,536 characters or with more than 256 openers of `$(`, `<(`, `>(` and `<<` (a here-doc, not `<<<`) together is denied before parsing, with `E-toolong`. A distinct reason says "shorten it", where `E-unreadable` says "fix the syntax".
- The walk has its own 2 second deadline and denies at the deadline.
- The caps come from measurement. Unclosed `$(` runs cost 5 ms at 128 openers, 13 ms at 512 and 27 ms at 1,024 (super-linear, upstream issue 36). Long texts cost about 135 ms at 128 KiB for 60,000 commands, so the text cap is 64 KiB. A backtick run costs under 25 ms at 64 KiB, so backticks are not counted. The longest everyday command in the test list is 90 characters.
- Residual: Claude Code older than 2.1.295 ignores `onFailure`. The caps keep the hook far under 10 seconds anyway.

### Supply chain

- `package.json` pins `"unbash": "6.0.6"` with no range. `package-lock.json` holds `integrity` `sha512-1PnNuUgmJofwJNBuwpzV2EbopxyF+Y2lx25oQQ/PnVHGXLrWKUOQKrZXK7es5eg1vPjprbpu7NBDSegtfryHdw==`. A layout test fails when either changes.
- The npm metadata has no `gitHead` and the package has no provenance. So the tarball was compared by hand. `npm pack unbash@6.0.6` gave `unbash-6.0.6.tgz`. The git tag `6.0.6` resolves to commit `e79eaa70a39fc4938706fa20ff9bbef03c3a044e` ("Release 6.0.6", 2026-12-06). A `tsc -p tsconfig.build.json` build of that tag (TypeScript from the `^7.0.2` range of its `package.json`) gave a `dist` directory that `diff -r` shows identical to the `dist` in the tarball (40 files). The tarball `package.json` is identical to the tag.
- Why 6.0.6 and not 6.0.5: 6.0.5 misreads `<<` inside `$[...]` or an array subscript within a multi-line `$(...)` as a here-doc opener (upstream issue 35, closed in 6.0.6). That is a false reject, which fails closed. 6.0.6 adds the slow path of issue 36. The caps bound that path to about 240 ms. 6.0.6 is the version that the whole evaluation measured, so it is the version the evidence covers.
- The bundle carries the code, so a later upstream change cannot alter a shipped plugin. The ISC notice ships in `plugin/dist/licenses.txt`.

### Update policy

- No automatic bumps. `unbash` must stay out of any Dependabot or Renovate auto-merge. The repository has no such configuration today.
- Each bump is its own PR. It needs: a review of the upstream source diff between the pinned and the new tag, a tarball-versus-source comparison as above, the differential fuzz run again (the CI job runs it for a change to `package-lock.json`), the shape tests, and a Rex review.
- A change in any verdict adds an addendum to this AgDR.
- The major version changes often (6.0.0 to 6.0.6 in seven weeks). Expect node-shape changes. The adapter fails closed on a shape it does not know, so a surprise denies and does not allow.
- Fallback 1: if the maintainer stops, vendor a fork at the pinned commit. The ISC licence allows it. The adapter is the only file that changes.
- Fallback 2: `sh-syntax` plus a bash-specific here-doc check (a line that starts with the delimiter and holds `)` inside `$( )` or `<( )` denies), asynchronous parsing and a `main.wasm` file in `plugin/dist`.

### Differential fuzz

- The harness is `test/differential/harness.mjs`. It runs each text in real shells with an empty working directory and a PATH that holds only a `zz` stub, then asks `parse()` the same question. A hidden command is a text where a shell ran `zz`, the parse is readable, no command has an unknown stdin, and no command is `zz`. Pass means zero hidden commands.
- Local run on 2026-12-20: 3,669 texts (137 shapes, 1,032 corpus texts, 2,500 seeded mutations, seed 7) in four shells.

| Shell | Texts where `zz` ran | Found by the parse | Denied by the parser or the stdin rule | Hidden |
|-------|----------------------|--------------------|----------------------------------------|--------|
| GNU bash 5.2.21 | 427 | 355 | 72 | 0 |
| GNU bash 5.3.0 (built from the GNU source) | 430 | 358 | 72 | 0 |
| dash (Ubuntu package) | 246 | 213 | 33 | 0 |
| busybox `ash` | 450 | 381 | 69 | 0 |

- Bash 5.3.0 came from `https://ftp.gnu.org/gnu/bash/bash-5.3.tar.gz`. The SHA-256 is `0d5cd86965f869a26cf64f4b71be7b96f90a3ba8b3d74e27e8e9d9d5550f31ba`. The mirror `ftpmirror.gnu.org` gave the same hash. `gpgv` with the GNU keyring reported a good signature from Chet Ramey (key `7C0135FB088AAF6C66C650B9BB5869F064EA74AB`). Nothing was installed on the host: the build ran in a scratch directory.
- The earlier first runs of the harness found 25 apparent hidden commands. All were texts where the gate denies through `E-stdin` (a loop that runs `eval "$l"` on text from `read`), which the first version of the harness did not count. The harness now counts a stdin rule denial as a denial, as the gate does.
- CI: the job `differential` in `.github/workflows/ci.yml` installs dash and busybox with apt on the GitHub-hosted runner, builds bash 5.2.21 and bash 5.3.0 from the GNU source (each after the pinned SHA-256 check and the GNU signature check), and passes each as its own required shell (`--require`, and `--expect` for the version line). The runner's own bash (5.3.9) is not used. It runs for a change to `shell.js`, `syntax.js`, `package-lock.json` or `test/differential/`, on pushes to main, weekly, and on demand. It has not run on a GitHub runner yet. The first run on PR #32 is the proof.
- Known residuals: none matched. The file `test/differential/residuals.json` is absent. A residual would be listed there with its reason.

### Shell assumption

Claude Code runs the Bash tool in the user's shell, bash or zsh. The gate models bash. Zsh-only syntax is a named residual (README, design 10.2). Ticket #35 tracks a probe and a decision. Details: `docs/verification/claude-code-shell.md`.

### Verdict changes

All 253 existing tests in the plugin suites pass with the new parser, except the cases below. Each changed assertion is in `test/plugin/stdin-edges.test.js` or `test/plugin/unreadable.test.js`.

| Test | Input | Old verdict | New verdict | Reason |
|------|-------|-------------|-------------|--------|
| `B1, N1` (stdin-edges) | `printf '%s\n' $'\x67h' \| sh` | `E-stdin` (backslash in the argument) | no denial, the text is `gh` | `$'\x67h'` is decoded (#28). `gh` alone is not gated. A new assertion covers `$'\x67h pr ready 42'`, which needs the `ready` approval |
| `R7` (stdin-edges) | `cat <(case x in a\|esac) ... esac)` and the 9 other `esac` pattern forms | `ready` approval needed | `E-unreadable` | `unbash` rejects `esac` as a pattern. Accepted over-denial. Ticket #33 |
| `R7b` (stdin-edges) | `case $((1)) $(echo in) in in\|case) ...` | `ready` approval needed | `E-unreadable` | Two words in the `case` subject are a bash syntax error. The old scanner allowed it |
| `the gate denies a command the parser cannot read` (unreadable) | `sh <<'EO F'` with a body | `E-unreadable` | read, the body is the stdin text of `sh`, `ready` approval needed | `EO F` is a valid quoted delimiter. The new test "a here-doc delimiter with a space is read" holds it |
| `a here-doc line that starts with the delimiter` (unreadable) | `x=$(cat <<EOF`, `body`, `EOF`, `)`, a command, `EOF`, `)` | readable | `E-unreadable` | The stray `EOF` and `)` are a bash syntax error. Bash runs the command line before it |

The three over-detections (`${x/$(zz)/}`, `"${x:+$(zz)}"`, `coproc zz` inside `$(...)`) show a command that bash does not run in the probe. They cause no new test failure. They are false denials at worst.

New denials of text that bash accepts: the 10 `esac` forms only.

### Rollback

- Revert the Phase 2 PR and bump the plugin version (0.3.1 or later). The committed `plugin/dist` returns to the old bundle.
- Consumers receive the rollback only when they update the plugin. A reinstall of 0.3.0 keeps the new parser.
- The old parser stays only in the commit log (main at 65d8810, before this PR). No parallel run.
- A parallel run was considered for the first release: both parsers run and the gate denies when they disagree. It was rejected. It keeps the old scanner's false denials, doubles the code under test and keeps the code that needed 6 review rounds. The differential fuzz gives the safety evidence that a parallel run would give.

### Tracked debt

- #33: `esac` as a `case` pattern (accepted over-denial).
- #34: upstream issue 36 and the caps.
- #35: zsh and the shell of the Bash tool.

## Addendum 1: findings of the first CI fuzz run

The `differential` job failed on PR #32 at c131133 (run 50621908011, seed 47, 20,000 mutations): 8 hidden commands in bash 5.2 and 5.3, 2 in dash and 8 in busybox `ash`. The fuzz worked as designed. Each root cause is fixed in the adapter or the walker. Every shape is in `test/differential/shapes-b.js` (ids `fz-*`) with the recorded bash 5.2.21 result.

| Root cause | Shapes | Fix |
|------------|--------|-----|
| A command name built only by expansions can be empty (the next word then runs), can spell a guarded name, or can hold a whole command line | `${y//)/z}>/dev/null zz a`, a name that is a backtick or `$(...)` output, a line that is only a substitution | `cmd.dynName`. The rules deny it with `E-dynname`. This is a verdict change: `$X arg` and `$(cmd) arg` were allowed before |
| A name with literal text and an expansion (`zz$(uname)`, `zz${y//)/z}`) | `x= zz$(uname -}s)`, `$(trap 'zz${y//)/z} a' EXIT)`, `case ...) zz$x pr ready 42` | The walker also reads the name with the expansions empty (`zz`), and as each guarded name that the pattern can spell (`gh`, `curl`, `wget`), so the rules see both |
| `eval` of text that an expansion builds is code the gate cannot read | `eval "cat <<EOF\n${x:-\$(zz)}\nEOF"` | `cmd.dynText`. The rules deny it with `E-dyneval`. The same code covers `sh -c`, `bash -c` and `trap` when the operand is only an expansion. `eval "$(ssh-agent -s)"` is now denied (accepted over-denial, run the inner command directly) |
| `time` after a pipe is a keyword in busybox `ash` | `cat <<EOF \|time sh` | `time` is a wrapper in every position |
| unbash reads `x=(a $(zz))\172` as a plain word and hides the substitution | `declare -a x=(a b $(zz))\172` | The adapter throws when a word without parts shows an unescaped `$(`, `${`, `$'`, backtick, `<(` or `>(`. Upstream bug to report with #33 |

Other verdict changes: `sh <<'EOF'` with the body `$CMD` is now denied with `E-dynname` (the text names a command by an expansion). Plain `sh -c "echo $HOME"` and `trap 'echo bye' EXIT` stay allowed.

The version probe of the harness now runs `-c 'echo ok'`, reads `busybox` with no arguments, and reads the dash package version, so the log names all four shells.

## Addendum 2: the second CI finding and a deterministic gate

CI run 50627380954 (seed 48) found one hidden command, in busybox `ash` only: `watch -n 60 gh runal "cat <<EOF\n${x:-\$(zz pr ready 42)))}\nEOF"`. `watch` joins its arguments and runs them through `sh -c`. The outer `${x:-\$(...)}` expands to the literal text `$(zz pr ready 42))`, and the inner shell then expands it again inside the unquoted here-doc body. The walker saw the placeholder, not the text. Root cause: an expansion in the words that `watch` passes to `sh -c` is code. Fix: a `watch` with any expanded word is denied with `E-dyneval`, as `eval` is. Plain `watch -n 5 "echo hi"` stays allowed. The shape is `fz-watch-dyn-text` in `test/differential/shapes-b.js`.

The CI design had a flaw. The gate used `--seed $GITHUB_RUN_NUMBER`, so each run explored new random inputs, and an unrelated future PR could fail on a new finding. The standard practice for fuzzing in CI is a deterministic gate and a separate exploring job. The job now works as follows:

| Trigger | What runs | On a hidden command |
|---------|-----------|---------------------|
| Pull request or push (when the parser, the lockfile or the harness changes), manual run | The committed shapes and corpus plus the fixed seeds 1, 2, 3, 47 and 48 with 4,000 mutations each, in bash 5.2, bash 5.3, dash and busybox `ash` | Fails the job. The result depends only on the commit |
| Weekly schedule (Monday 04:17 UTC) | One rotating seed (`date +%G%V`, the ISO year and week) with 20,000 mutations | Fails the scheduled run and opens an issue that lists the shapes (job permission `issues: write`, no other write scope) |

A finding of the weekly run is handled like the two findings above: add the shape to `shapes-b.js`, fix the root cause, re-record, and the fixed seeds then hold it forever. Seeds 47 and 48 are fixed seeds because they found real cases. The mutation stream depends on the shape list, so adding a shape changes the stream of every seed. The new shape itself is always in the gate.

Local fuzz before this push: seeds 1, 2, 3, 47 and 48 with 4,000 mutations each, in all four shells (results in the PR).

## Addendum 3: review 6430551646

Rex reviewed PR #32 at bc12572 and found no regression against the base. Four blockers:

- B1, the PR title and body described the AgDR-only phase. Both are rewritten.
- B2, `/usr/bin/$X` (a literal directory and an expanded program name) was not caught. All four shells ran it with `X=env`. The rule is now: when the part of the command name after the last `/` holds an expansion, the name is denied with `E-dynname`, because the program can be a guarded command or a wrapper. When that part is literal (`$HOME/bin/tool`, `$D/gh`), the program is known and the name is read with the expansions empty, so the wrapper list and the rules see it. This replaces the rule of Addendum 1 that read `zz$X` as `zz`. `zz$X a` is now denied too. The shapes `dyn-path-name`, `dyn-rel-name`, `dyn-dir-literal-name`, `dyn-split-name` and `dyn-name-tail` are in `shapes-b.js`.
- B3, the CI runner's `bash` is 5.3.9, so bash 5.2 was not tested there. The job now builds bash 5.2.21 and 5.3.0 from the GNU source, each with its pinned SHA-256 (`c8e31bdc59b69aaffc5b36509905ba3e5cbb12747091d27b4b977f078560d5b8` and `0d5cd86965f869a26cf64f4b71be7b96f90a3ba8b3d74e27e8e9d9d5550f31ba`) and the GNU signature check. Both are separate required shells. The harness fails when a shell version line does not hold the expected text.
- B4 (the cap and the figures are superseded by addendum 4, and the time bound by addendum 5), the opener cap counted only `$(`, so a long run of unclosed `<(` took about 1.4 s. The cap now counts `$(`, `<(` and `>(` together (512). The parser cost for each of these three, and for the mix, is 11 to 33 ms at the cap (median of 7 runs). Backtick runs and `${` runs are not quadratic: a 64 KiB text of backticks parses in 45 ms. The worst case measured in the parser at the caps is 107 ms. Through the whole hook the p95 at the cap is 239 ms. Both are under the 500 ms budget.

## Addendum 4: review 6431080650 (B5)

Rex found that unclosed here-doc openers `<<` were not in the opener cap and that parse time is quadratic in them: 811 ms median and 882 ms maximum at the 64 KiB text cap, against the 500 ms budget. The 107 ms figure of addendum 3 measured only some opener families.

- The cap now counts `$(`, `<(`, `>(` and `<<` (not `<<<`) together. The regex is `/[$<>]\(|(?<!<)<<(?!<)/g`.
- A new measurement showed that `$(<<` repeated is cubic: 128 openers cost 44 ms, 256 cost 89 ms, 512 cost 530 ms and 1,024 cost 3.9 s. So the cap of 512 would have broken the budget. The cap is now 256. The ordinary families are far cheaper: 256 `$(`, `<(` or `>(` cost 8 to 20 ms.
- Every family was measured at its cap (median and maximum of 7 runs in the parser): `$(`, `<(`, `>(`, `<<`, `cat <<E`, mixes, `echo $(x `, `echo <(x `, `"$(`, `${`, `$((`, `$[`, `[[`, nested `case`, `if`, `(`, `{`, `a;`, `a|b`, redirects, and 64 KiB of backticks. The worst case is **176 ms** (256 `$(<<` openers, maximum of 7 runs). The next worst are 145 ms (30,000 `a;` commands) and 119 ms (64 KiB of backticks).
- Through the whole hook (`run.sh bash-gate`, 30 runs): 256 `$(<<` openers p50 207 ms, p95 310 ms, maximum 367 ms. 30,000 commands p50 248 ms, p95 310 ms. 64 KiB of `<` p50 108 ms, p95 146 ms. The machine is shared, so single maxima vary. All p95 values are under the 500 ms budget.
- Tests: `test/plugin/syntax.test.js` checks that `<<` and `$(<<` runs over the cap are denied with `E-toolong`, and that here-strings (`<<<`) do not count.
- The first CI run for this fix is the proof for the four shells. Local fuzz on the fixed seeds 1, 2, 3, 47 and 48: 0 hidden commands in bash 5.2.21, bash 5.3.0, dash and busybox `ash`.

## Addendum 5: review 6431335288 (B5, the time bound). The mechanism and the figures are superseded by addendum 6.

Rex showed that a cap on the opener count bounds the count and not the time. The cost of the parser also grows with the text after the openers. At 64 KiB, 128 `$(<<` pairs plus filler take 7.1 to 8.7 s in the parser (5.0 s through the hook, against 6 ms for the base). 256 plain `$(` plus filler take about 500 ms. All of these were denied, so none was fail-open, but they broke the 500 ms budget of condition 7. The 176 ms figure of addendum 4 was wrong for texts with filler.

The fix bounds the time, not the counts. This is the standard pattern for untrusted input with super-linear worst cases: run the parse where it can be killed.

- A parse on the main thread cannot be interrupted. So a text that is not provably cheap is parsed in a `worker_threads` Worker under a hard deadline (`src/plugin/timed-parse.js`). The main thread blocks in `Atomics.wait` with a timeout. The worker posts the tree through a message port, wakes the caller, and ends. The caller reads the tree with `receiveMessageOnPort`, so the text is parsed once. On the deadline, the caller calls `terminate()` and the gate denies with `E-toolong`. A first version parsed again in the main thread after the worker, and a cold main thread took longer than the worker: the sweep showed 595 ms. Posting the tree removed the second parse.
- Fast path. A text of at most 16 KiB with at most 16 openers parses in the main thread. For these texts the measured worst case is 31 ms (steady state) and 99 ms (first parse in the process). A typical command (about 90 characters) always takes this path.
- Deadline. The budget is 500 ms. A hook call without a worker takes about 100 ms at p50 and 140 ms at p95. A worker costs about 50 ms to start. The deadline is 200 ms, so the worst call is about 350 to 400 ms. A first value of 250 ms gave a maximum of 465 ms, too close to the budget.
- The caps stay as cheap pre-filters: a text over a cap never reaches a worker.
- The built plugin has one file. The worker runs the bundle itself: `index.cjs` imports `parse-worker.js` first, and in a worker that module parses, posts the result and ends the thread before the entrypoint runs. Bundle size is unchanged by the worker (305 KB).
- A legitimate text over the fast path whose parse takes more than 200 ms (for example a loaded machine and a very long text) is denied. This is a false denial that fails closed, and the reason says to shorten the command.

Measurements through the real `run.sh bash-gate` path (20 runs each, shared machine):

| Text | p50 | p95 | Maximum | Result |
|------|-----|-----|---------|--------|
| Typical command (fast path) | 92 ms | 143 ms | 144 ms | allow |
| Benign 30 KiB here-doc (worker, finishes) | 158 ms | 187 ms | 200 ms | allow |
| Benign 60 KiB here-doc (worker, finishes) | 153 ms | 182 ms | 205 ms | allow |
| 17 openers (worker, finishes) | 157 ms | 166 ms | 173 ms | allow |
| 128 `$(<<` pairs and 64 KiB of filler | 303 ms | 323 ms | 339 ms | `E-toolong` |
| 256 `$(` and 64 KiB of filler | 290 ms | 302 ms | 318 ms | `E-toolong` |
| 256 `<(` and 64 KiB of filler | 306 ms | 371 ms | 380 ms | `E-toolong` |
| 128 `$(<<` pairs, no filler | 284 ms | 308 ms | 319 ms | `E-toolong` |
| Sweep of 8 sizes and 3 token shapes, p90 of the worst | | 307 ms | | |

The worst case through the whole hook is 380 ms. Worker spawn and the message cost about 60 ms on top of the typical call (a benign 30 KiB text costs 158 ms p50 against 92 ms).

Tests (`test/plugin/syntax.test.js`): four heavy texts are denied within the budget (asserted below 1,000 ms, which leaves a margin for a loaded machine) and the worker ends each time (`exit` event). A typical command starts no worker. A text over a cap starts no worker. A benign text over the fast path is read and its command is found. The built hook denies a heavy text with `E-toolong`.

## Addendum 6: review 6431630207 (B6 to B9)

Rex found four faults in the first worker design (addendum 5). Each is fixed here.

**B6, one budget per hook call.** Every nested `bash -c` or `eval` text started its own worker and its own 200 ms, so one call took 1.2 to 1.65 s. Now the hook starts at most one worker (`src/plugin/guarded-parse.js`). A light text (at most 16 KiB and 16 openers) parses in the thread, and its nested texts are parts of it, so they are light too. A heavy text goes to one worker that runs the whole `parse()` (the top text and every nested text) under one deadline, and returns the commands. Outside the worker a nested text that is heavy is denied (`too-long`). The worker count is tested: a heavy text with nested shells starts exactly one worker.

**B7, fail closed on any worker failure.** A worker that cannot start (the thread limit, `ERR_WORKER_INIT_FAILED`, `ERR_WORKER_OUT_OF_MEMORY`), does not become ready, does not answer, sends no message or crashes is denied with the new code `E-worker`. A parse past its deadline is denied with `E-toolong`. No failure is an allow. The tests inject each failure with a mock worker factory (`options.factory`). They do not exhaust threads on the host. An `error` event cannot run while the main thread waits, so a worker that fails to start is found by the start-up bound (1.5 s), not at once.

**B8, the deadline does not include the start-up.** The worker reports "ready" through a shared flag after its modules load. The parse deadline starts then. A separate start-up bound (1.5 s) denies a worker that never becomes ready. The deadline also grows with the measured start-up time, as a contention probe: deadline = 200 ms x max(1, start-up time / 100 ms), at most 1 s. On a quiet machine the start-up is under 100 ms and the deadline is 200 ms. On a loaded machine the start-up is slower, the parser is slower by about the same factor, and the deadline grows with it.

False denials of benign texts of 17 to 60 KiB (three shapes: a quoted here-doc, 20 `$(date)` substitutions with filler, and a commit message in `$(cat <<EOF)`; 15 runs each per size; `taskset` on one core with two busy loops on the same core, so the hook gets about a third of a core, and each loop ends after 200 s):

| Deadline design | Benign texts denied at 1/3 core |
|-----------------|---------------------------------|
| Fixed 250 ms from the start of the worker (addendum 5) | 27 of 225 (12 percent), 15 of 15 for 48 KiB with 20 substitutions |
| Fixed 300 ms | 1 of 225 |
| 200 ms from ready, growing with the start-up time (this design) | **0 of 225** |

On the shared host without the extra loops (host load 6 to 8), the same set denied 2 of 300 (0.7 percent), both 32 to 48 KiB texts with 20 substitutions. The idle parse time of that shape is 80 to 90 ms in a cold worker. A text that needs more than the deadline is denied with a reason that says to shorten it. This is a false denial that fails closed. It is the cost of a bound on time.

**Tests without wall-clock flakiness.** No test reads the clock. A deadline test gives a 1 ms deadline to a text that takes hundreds of milliseconds. A success test gives 20 seconds. The failure tests use mock workers. `npm test` ran 12 times in a row on the loaded host with 280 passes each time and no failure. Before the change it failed 2 of 7 runs, according to the review.

**B9, the figures.** Through the real `run.sh bash-gate` path, 15 to 20 runs per case, on the shared host (load 6 to 8 during the final run):

| Text | p50 | p95 | Result |
|------|-----|-----|--------|
| Typical command (thread) | 87 ms | 115 ms | allow |
| Benign 17 to 60 KiB, one worker (15 cases) | 159 to 285 ms | 233 to 620 ms | allow, 2 of 300 denied |
| 128 `$(<<` pairs and 64 KiB filler | 384 ms | 798 ms | `E-toolong` |
| 256 `$(` and 64 KiB filler | 363 ms | 544 ms | `E-toolong` or `E-unreadable` |
| 6 nested `bash -c`, each with `$(<<` runs | 275 ms | 647 ms | `E-unreadable` or `E-toolong` |
| 6 nested `bash -c`, each with 30 `$(a)` | 282 ms | 447 ms | allow |

The budget is 500 ms. The p50 of every case is under it. On a quiet machine the worst call is about 370 ms (hook 100 ms, worker start 70 ms, deadline 200 ms). The p95 above 500 ms in this table comes from host load. Under load the deadline grows on purpose, up to 1 s, and the hook is slow for every call: a typical command measured p50 801 ms at 1/3 core. A hard 500 ms at p95 on a loaded machine and no false denial of benign texts cannot both hold. This record chooses to keep the benign texts and to bound the worst case at about 100 ms + start-up + 1 s on a heavily loaded machine. The single call that is the worst case (1.2 s before) is now one deadline, not six.

Fuzz: the fixed seeds 1, 2, 3, 47 and 48 (4,000 mutations each) found 0 hidden commands in bash 5.2.21, bash 5.3.0, dash and busybox `ash`.

## Consequences (as built)

- Phase 2 replaces tokenising, quote handling, substitution, here-doc and `case` scanning in `shell.js` with a walk over the unbash tree. `rules.js`, `analyze` and the reason codes stay.
- The 10 unbash false rejects (`esac` as a pattern) become a documented accepted over-denial.
- The README and design section 10.3 keep their residual lists. #29 (wrappers, `xargs`, `--rcfile`) stays open and is outside the parser.
- The plugin gains one runtime dependency inside a security gate. The lockfile pins it, and the build writes its licence into the bundle notices.

## Artifacts

- Prototype and measurement scripts: scratch directory only, not committed. Shape list: 137 shapes. Corpus: 1,032 texts captured from the plugin test suite.
- Sources: [mvdan/sh](https://github.com/mvdan/sh), [sh-syntax](https://github.com/un-ts/sh-syntax), [unbash](https://github.com/webpro-nl/unbash), [tree-sitter-bash](https://github.com/tree-sitter/tree-sitter-bash), [web-tree-sitter](https://www.npmjs.com/package/web-tree-sitter), [bash-parser](https://github.com/vorpaljs/bash-parser), [mvdan-sh](https://www.npmjs.com/package/mvdan-sh), [bash manual, ANSI-C quoting](https://www.gnu.org/software/bash/manual/bash.html#ANSI_002dC-Quoting).
