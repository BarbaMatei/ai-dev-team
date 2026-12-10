# review

Proven code review for Claude Code: a review finding counts only when a failing test proves it, and every fix keeps that test as its regression test. Plain Node (>= 22), no dependencies. Config lives in `<project>/.claude/ai-dev-team.json`; every key is optional.

## The pieces

| Piece | What it does | Config keys it reads |
|---|---|---|
| `review-bolt` skill | When a branch's code is done: simplify, at most two proven review rounds, fixes, mutate-check, the PR body | `tests`, `triggers`, `areas`, `rulesDir`, `decisions`, `bugs` |
| `sweep-area` skill | Owner-started bug sweep of one area of the default branch; files proven bugs as issues | `areas`, `rulesDir`, `tests`, `bugs` |
| `prove-findings` skill | Keeps only findings a fresh subagent's failing test proves | `tests`, `areas`, `rulesDir` |
| `fix-findings` skill | Fixes proven bugs with the owner, one at a time: checks each on the running app (browser plugin) or with its failing test, edits only after the owner's word, ends with `review-bolt --ask` | `tests`, `browser`, `fix` |
| `design-critic` agent | One adversarial pass over a design before coding a trigger-area change | `rulesDir` |
| `areas.mjs` | Touched areas and trigger, files of an area, areas of a file, the same bug shape nearby, globs that match no file, files in no area | `rulesDir`, `areas`, `triggers`, `unownedIgnore` |
| `decisions.mjs` | Matches a finding to past owner decisions | `decisions` |
| `mutate-check.mjs` | Breaks one line, requires the test to fail, restores the file | `tests` |
| `fix-setup.mjs` | Prints the settings a fix session needs, the container engine and each outside service's state, with what to do instead for each missing one | `tests`, `browser`, `fix` |

A bolt is one unit of work on its own branch, reviewed as one PR. An area is a rule file in `rulesDir` (default `.claude/rules`) with its `paths:` globs, plus each `areas` entry; in `areas`, a glob starting with `!` excludes the files it matches, and an exclusion in a config area merged into a rule area applies to that rule area too. `fix` (all optional; strings except `services`): `accounts` (where the test accounts are), `dataQuery` (a read-only query command with `{sql}`), `logs` (where the server log goes), `apiCopy` (starts an own server copy on `{port}`), `mail` (the email catcher's address), `callers` (a command with `{symbol}`). `services` is an object mapping a name to a check command (`"payment keys": "node scripts/check-keys.mjs"`): exit 0 = ready, and the command prints a status, never a key.

```json
{
  "tests": { "unit": { "command": "dotnet test App.Tests --filter \"FullyQualifiedName~{filter}\"", "cwd": "src", "buildError": "error CS\\d{4}|Build FAILED" } },
  "areas": { "web": ["src/app/**"] },
  "triggers": ["payments", "auth"],
  "decisions": "docs/decisions.md",
  "bugs": { "label": "bug" },
  "fix": { "accounts": "docs/test-accounts.md", "dataQuery": "node scripts/db-query.mjs \"{sql}\"", "apiCopy": "npm run api -- --port {port}" }
}
```

## How a change flows

1. Before coding a change in a trigger area, `design-critic` attacks its technical design.
2. Code test-first until the branch's tests pass; then `review-bolt` runs `simplify`.
3. Round 1: `code-review high` on the whole diff (plus `security-review` on trigger areas) → `prove-findings` → fix each proven bug; the same bug nearby is fixed too, elsewhere it becomes an issue.
4. Round 2, only if round 1 changed code: `code-review medium` on the fix lines → prove → fix. No round 3: the rest goes under "Needs owner".
5. `mutate-check` each regression test, attach past decisions, write the PR body; the owner reviews and merges.

The PR body is written to `review-bolt-pr-<branch>.md` in the session's scratchpad (else the OS temp folder), never inside `.git` or the working tree: Claude Code asks permission for files in `.git`, which stalls a headless run. `--no-pr` stops there; `--no-review` skips the review rounds. `--ask` (what `fix-findings` uses): each proven bug's fix is shown to the owner and kept only on a yes; simplify's tidy-ups still commit on their own.

## Scripts

```
node scripts/areas.mjs touched [--base <ref>] | files <area> | of <file>... | rules <file>... | nearby --pattern <regex> [--max <n>] [--base <ref>] | check | unowned [--ext <ext,...>]
node scripts/decisions.mjs --path <file> --text "<finding>"
node scripts/mutate-check.mjs --file <path> --line <n> [--replace <text> | --replace-file <path>] --kind <tests key> --test <filter> [--test-name <name>]
node scripts/fix-setup.mjs
```

`of` prints `<file><TAB><area>,<area>` (`-` when none); `rules` prints `<rule file><TAB><file>` for each rule file whose area holds the file; `nearby --max <n>` prints nothing and exits 3 above `<n>` sites, so a too-broad pattern is narrowed. A claim that is what the spec asks for becomes `by-design` in prove-findings and lands under Risks. `check` prints `<area><TAB><glob>` for each glob that matches no file (an `!` exclusion too) and `trigger: <name> (no such area)` for each `triggers` name no area defines; `unowned` prints each file in no area, only the `--ext` extensions when given, minus the top-level `unownedIgnore` globs. Both read tracked and untracked files but never ignored ones, so moved and new files count before they are staged, and exit 1 when they print anything.

For compiled languages set `tests.<kind>.buildError` (a regex of your compiler's error lines): without it a mutant that fails to compile reads as `GUARDED`, and mutate-check adds a `note:` line saying so.

review-bolt and sweep-area file proven bugs (with repro and the proving test) as GitHub issues; on a public repo those issues are public, so use a private repo, or a label your private tracker picks up, if that matters. mutate-check prints `GUARDED` (exit 0), or `NOT GUARDED` / `INVALID: <reason>` (exit 1), as its last line, and always restores the file. `INVALID: no test ran` means the run's test total, summed over every test project's summary, was 0, or, with no summary, a no-test line such as vitest's all-skipped count. Bad arguments or invalid config: one line on stderr, exit 2.
Optional `tests.<kind>` keys: `nameArg` (appended for `--test-name`, holds `{name}`), `env` (strings added to the test's environment), `format` (`dotnet` or `vitest`: a failing baseline names its failing tests). `.claude/ai-dev-team.local.json` overrides any of them on this machine (objects merge, other values replace; add it to `.gitignore`).

## Does `/code-review` see `.claude/rules`?

Not reliably (Claude Code 2.1.292, tested 2026-10-28 with a canary rule and three headless runs): a path-scoped rule attaches only when the reviewer Reads a matching file (it often reads `git diff` instead), and an attached rule is treated as untrusted tool output and ignored. So `prove-findings` starts with a Rule checklist: a cheap subagent checks every added line against the touched areas' rule files. Re-test after a Claude Code upgrade before dropping it.
