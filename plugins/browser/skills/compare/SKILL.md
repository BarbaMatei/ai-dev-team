---
name: compare
description: Use when two sets of screenshots must be compared, for example to prove that a code move changed no page. Compares the PNGs of a before and an after folder by file name, pixel by pixel, lists the pages that differ with a diff image each, and says when all are identical. Args - <before-dir> <after-dir> [--tolerance <percent>].
---

# Compare

You compare two folders of screenshots and hand back which pages differ. You change no project files.

- **Args:** `<before-dir> <after-dir>` (folders of PNGs, for example two `browser:capture` runs) and optional `--tolerance <percent>` (default 0: every pixel must match).
- **Scripts:** `<scripts>` = `<base directory of this skill>/../../scripts` (Claude Code prints "Base directory for this skill: ..." when this skill loads). Run them from the project root.
- **Temp files:** `<tmp>` = the session's scratchpad directory if Claude Code lists one, else the OS temp folder (`node -e "console.log(require('os').tmpdir())"`); never inside `.git` or the working tree.

## Steps

1. `node "<scripts>/compare.mjs" "<before>" "<after>" --out "<tmp>/compare-<yyyymmdd-hhmmss>" [--tolerance <p>]` (use the current local date and time, with seconds).
2. Exit 0: all identical. Exit 1: at least one line is `differs`, `size`, `missing` or `new`, see the list. Exit 2: show stderr and stop.

The default tolerance 0 is the proof: never raise it to make a proof pass. Capture the same routes, viewports and session in both folders. A page that differs between two captures of unchanged code is noisy (animation, clock, random data): fix its state (for example faked replies in a `browser:drive` run), do not raise the tolerance.

## Reply

The script's stdout exactly (lines `same`, `within`, `differs`, `size`, `missing`, `new`, then `compared ...`), then the diff folder's full path when a `differs` line exists.
