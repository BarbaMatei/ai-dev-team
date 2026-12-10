# Next to another release tool

A repository whose root app releases with another tool (for example semantic-release, with `v{version}` tags and the root CHANGELOG.md) can release the packages inside it with this plugin. For a project with one version, the other tool alone is the usual choice.

## Tags

Start this plugin's `tag` with `{name}` (for example `{name}-v{version}`) and never keep its default `v{version}` next to another tool.

- semantic-release reads only tags matching its `tagFormat` (`^v(.+)` plus a valid version, from semantic-release 25 `lib/branches/get-tags.js`), so `a-v1.0.0` is never its tag.
- This plugin reads only tags matching its template for each package name, so `v1.4.0` is never its tag.
- A clash stops this plugin with "tag ... already exists".

## Folders and changelogs

List only package folders in `packages`, never `.`. Each package's `changelog` sits in its folder; the root CHANGELOG.md stays the other tool's.

## Shared commits

A commit counts for every tool whose rules match. The other tool usually counts every commit on the branch; this plugin counts it for each package folder it touches. Each tool makes its own release commit and tags.

## Release commits

- This plugin never counts subjects starting with `chore(release)`. This is fixed; there is no config key.
- semantic-release's release commit starts that way by default (`chore(release): ${nextRelease.version} [skip ci]`, the @semantic-release/git `message`).
- Another tool's release commit with a different subject counts for a package only when it touches the package folder and its type bumps (`chore` bumps only with `patch: "any"`).
- The usual semantic-release presets treat this plugin's `chore(release)` commits as "no release".

## Latest badge

Set the action's `latest: false` so the packages' GitHub releases never take the repository's "Latest" badge from the app's releases.

## One workflow, two jobs

- The other tool's job runs first, then this plugin's job with `needs:`. Both run under the workflow's `concurrency` group, and each checks out `ref: main` with `fetch-depth: 0`, so the second job starts from the first job's release commit. Two jobs pushing at once would make one push fail.
- Both skip `chore(release)` head commits; the second one through `needs`.
- Two separate workflow files also work when both use the same `concurrency.group` with `queue: max`. With the default queue, a newer queued run cancels the other file's queued run, and that release waits for the next push (GitHub docs, "Control the concurrency of workflows and jobs").

```yaml
on:
  push: { branches: [main] }
concurrency: { group: release, cancel-in-progress: false }
permissions:
  contents: write
jobs:
  app:
    if: ${{ !startsWith(github.event.head_commit.message, 'chore(release)') }}
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with: { ref: main, fetch-depth: 0 }
      - run: npx semantic-release
        env:
          GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}
  packages:
    needs: app
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with: { ref: main, fetch-depth: 0 }
      - uses: BarbaMatei/ai-dev-team/plugins/release@release-v<version>
        with: { latest: "false" }
```

## Config keys

- This plugin: `release.packages`, `release.tag`, `release.changelog`, `release.versionFile`, `release.patch`, and the action input `latest`.
- semantic-release: `tagFormat`, the `@semantic-release/changelog` `changelogFile`, and the `@semantic-release/git` `message`.
