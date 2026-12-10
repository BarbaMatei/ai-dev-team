# browser

Start the app, take screenshots of its pages and drive it like a person. Other plugins (`e2e`, `ui-review`) use its skills instead of carrying their own browser code. Zero dependencies: Node 22 or newer, plus a Chrome, Edge or Chromium already on the machine.

## What is in it

- `app.mjs up|down|status` starts the app's parts in order (for example the API, then the web server), waits until each answers, and stops them again with everything they started. A part that already runs is reused and left alone.
- `shots.mjs` takes one PNG per page and screen size with a headless browser, using the DevTools protocol, so phone viewport widths are exact. One browser profile is shared across the shots of a run. `--session <name> [--keep-session] [--allow-redirect <route>]` shoots signed in from a saved session; a signed-in page that lands on another path fails the run unless its route is allowed. `BROWSER_START_TIMEOUT_MS` (default 15000) is for tests only.
- `drive.mjs <steps.json> <out-dir>` runs a steps file (go, wait, click, type, press, upload, eval, shot, save-session) with real mouse and keyboard events and prints the page's console errors, exceptions, failed requests and API responses. A failed step saves `fail-<n>.png` and exits 1. After a `go` and before a `shot`, drive checks for a dev-server error overlay: it reloads once, then fails the step if the overlay stays. A top-level `fake` list answers chosen requests with made-up replies (JSON, text or a file), so a page can be shown with rare or large data without touching real data.
- `compare.mjs <before-dir> <after-dir> [--tolerance <percent>] [--out <dir>]` compares the PNGs of two folders by name, exact by default, and writes a diff image per differing page. Exit 0 identical, 1 differences, 2 errors.
- Skill `browser:app` runs `app.mjs`. Arg: `up|down|status`.
- Skill `browser:capture` boots the app, takes the screenshots and returns the folder. Args: `<route>... [--viewports 390x844,1280x800] [--wait <ms>] [--keep] [--session <name>] [--allow-redirect <route>]...`.
- Skill `browser:drive` boots the app, runs a steps file and returns the log. Args: `<steps.json> [--keep]`. The skill lists every step.
- Skill `browser:compare` compares two screenshot folders. Args: `<before-dir> <after-dir> [--tolerance <percent>]`.

## Settings

In `<project>/.claude/ai-dev-team.json`. Set at least `baseUrl`.

```json
{
  "browser": {
    "baseUrl": "http://localhost:3000",
    "timeoutSec": 120,
    "boot": [
      { "name": "api", "command": "npm run api", "cwd": "server", "ready": "http://localhost:5000/health", "env": { "PORT": "5000" } },
      { "name": "web", "command": "npm start", "ready": "http://localhost:3000/" },
      { "name": "db", "ready": "tcp://localhost:5432" }
    ],
    "exe": "C:/Program Files/Google/Chrome/Application/chrome.exe"
  }
}
```

- `boot[].ready`: an `http(s)://` address that answers with any status below 400, or `tcp://host:port` that accepts a connection. Without a `command` the part must already run.
- `timeoutSec`: how long to wait for each part (default 120).
- `stepTimeoutMs`: the default wait for every drive step (default 10000); the first `go` of a run waits at least 60000 ms unless a `timeoutMs` is set.
- `exe`: a path, or a list `[exe, ...args]`. A path that does not exist is an error. Unset: the `CHROME_PATH` variable, then the usual install places, then `google-chrome`, `chromium`, `msedge` on the PATH.

A `browser` object in `.claude/ai-dev-team.local.json` overrides these keys on this machine only (for example another port); add it to `.gitignore`.

An invalid setting prints one line and exits 2.

## Good to know

- State and logs live in `<temp folder>/ai-dev-team-browser/<project id>/`. `up` prints the last 20 log lines when a part does not start.
- `down` stops only what `up` started.
- Saved sessions live in `<temp folder>/ai-dev-team-browser/<project id>/sessions/` and hold credentials. The file is readable by the user only on Linux and macOS (mode 600); on Windows it relies on the user-private temp folder. A session expires after 12 hours and is deleted after a capture unless `--keep`.
- The old `e2e` key no longer configures the app; move `baseUrl`, `boot`, `timeoutSec` and `browser` into `browser` (`browser` becomes `exe`).
