<p align="center">
  <img src="https://github.com/user-attachments/assets/8df95c5e-7175-4e28-b9ad-6f7aa37c9320" width="96" height="96" alt="Kiroku logo">
</p>

<h1 align="center">Kiroku</h1>

<p align="center">A desktop workspace for engineering records, GitHub notifications and pull request reviews.</p>

Kiroku is in development. You can read local engineering records offline without a GitHub account or open GitHub work without a Records collection.

The planned GitHub Inbox and pull request reviews will work without a Records collection. For example, you can open a review request in your Inbox and inspect the diff. If a local record links to that pull request, you can also see why the change matters and what to test next.

## Read a local collection

Choose **Open Existing Collection** and select the folder that contains `records.json`. Try the [Calendar example](examples/records/records/). Kiroku opens a single project directly. For larger collections, search by project name or folder and press Enter to open a match. Choose **Import report** to see counts, warnings and skipped items.

In Calendar, choose **Findings** and open **002** to read the record. Choose **Archived** to browse the two archived records. In a collection with several projects, select the project name in the sidebar to switch projects.

Kiroku reads Records v1 files offline and leaves them unchanged. If a record changes after import, reopen the collection to read the latest version. Links and images in Markdown appear as text.

If you cancel an import or the folder fails validation, the previous collection stays open.

Open **Settings** to change the language or appearance. Both follow your system by default. You can select English or Simplified Chinese and use light or dark mode. Kiroku remembers your language and appearance choices across launches.

## Find work on GitHub

Connect a GitHub.com account in **Settings** using GitHub CLI or a personal access token. Choose **GitHub workspace** on the launch screen or **GitHub** in the toolbar. Opening the workspace requests your open PRs, incoming review requests and assigned issues. You can load more for each list. Search and repository filters apply to the items already loaded.

Select a result, paste a GitHub issue or PR link, or enter `owner/repo#123`. Kiroku reads the description and up to ten recent conversation comments. Choose **Open on GitHub** for the full discussion. These reads leave notifications, subscriptions and Records unchanged.

The overview groups each item once under **My turn**, **Waiting on others** or **Other work**. Use the role buttons to narrow the list. Open a PR to see its review decision, checks for the current commit, merge status and your access. **Ready to merge** describes the latest check. Choose **Check merge options** to see the account, branches, commits and available methods before confirming. If Kiroku cannot verify the conditions, open the PR on GitHub.

On a merged PR, choose **Check remote branch** to review a separate deletion. To rerun failed jobs, open **Jobs and steps** for the failed check and choose **Review failed jobs**. Each action needs its own confirmation. If the result is uncertain, check GitHub before trying again.

Open an item in the overview and choose **Wait for a reply**. When you reload the item, a newer update appears as **New activity**. A comment or label change can trigger it. Review requests and required changes take priority. Choose **Clear wait** to return to the current GitHub status. Direct links outside the loaded lists have no wait button.

Recent visits and wait markers last for the session. For a remembered account, Kiroku can reopen the workspace after a restart. It saves the account binding and an optional conversation ID. Choose **Resume conversation** to check access before displaying the content.

### Follow and save conversations

Choose **Follow on this device** on an issue or PR. **Library** shows what changed since your last read. Kiroku checks followed items while the window is active. Following leaves GitHub subscriptions and Records waits unchanged.

For offline access, choose **Save for offline reading** and optionally **Include available file changes**. Open the encrypted copy under **Library** → **Offline copies**. Each copy includes the description and published discussion. Logs, drafts and attachments stay out. The limits are 8 MiB per copy and 32 MiB per account. You can delete a copy and keep following the conversation.

Kiroku cannot detect permission changes while disconnected. A remembered personal access token can reopen a copy after restart if the same credential is available in the system vault. GitHub CLI and session-only connections require fresh verification after restart. If access is denied, the title and text stay hidden until you verify access. Signing out lets you remove copies and follows separately.

## Run on macOS

Use Node.js 26.15.1 from [`.node-version`](.node-version) and pnpm 12.21.0 from [`package.json`](package.json). Install the Xcode Command Line Tools or Xcode. The reader uses Clang and the headers in the Node.js distribution to build a native module for read-only folder access.

Run these commands from the repository root. The first install needs network access to download dependencies and the Electron runtime.

```sh
pnpm install --frozen-lockfile
pnpm dev
```

Quit the app with **Command-Q**. Run `pnpm build` to write the app to `apps/desktop/out/`. Run `pnpm preview` to rebuild and open the local files without a development server.

Development and preview use separate profiles named `Kiroku Dev` and `Kiroku Preview` under the macOS Application Support directory. To use a disposable profile, set `KIROKU_DATA_DIR` to an empty directory with an absolute path. Electron writes its cache and logs there.

## Verify a checkout

The [testing guide](TESTING.md) maps changes to focused commands and explains the CI results.

```sh
pnpm skills:install
pnpm run ci
pnpm test:e2e
git status --porcelain
```

The first command restores the three translation skills from the installed `@x18n/cli` package using [`skills-lock.json`](skills-lock.json). It writes project links under `.agents/skills/`. Running the app does not require an agent. After changing a skill provider, use `pnpm skills:sync` and review the sources, versions and hashes before committing both lockfiles.

`pnpm run ci` checks formatting, lint, types, translations and unused code, runs tests and builds the app. The final Git command should print nothing in a clean checkout.

After `pnpm run ci` or `pnpm build`, run `pnpm test:e2e` to exercise the built app with hidden windows and temporary profiles. The tests check the preload API, keyboard controls and navigation restrictions. They replace the native folder picker with fixed selections and import disposable copies of the examples. After reading both 001 records, the tests control the order of replies to check that older responses cannot replace the current record.

- `pnpm test:e2e:headed` shows the same workflows for debugging.
- `pnpm test:e2e:native` opens visible windows and enters full screen. It checks Calendar creation and reconnection with native focus, then verifies full-screen restoration after a restart.

CI runs both suites in stages. Ubuntu checks the source, runs `pnpm test:portable`, builds the Electron bundle and runs the profile tests under Xvfb. After those checks pass, macOS uses that bundle, builds the native file reader once with `pnpm test:macos`, and runs the collection and native suites. Only GitHub-hosted runners repeat the copy tests with the system clipboard. Local runs use a test clipboard.

Desktop unit tests run on Ubuntu by default. Add suites that need the macOS file reader to `nativeTests` in [vite.config.ts](vite.config.ts). The required `desktop` check combines both jobs. The [job selector](.github/scripts/desktop-scope.mjs) reads the list of portable Vitest suites. Changes limited to those suites and the listed documentation, tooling and library or profile tests can finish on Ubuntu alone. If CI cannot read the base commit or list the suites, it requests macOS.

| Command           | Purpose                                                                                                   |
| ----------------- | --------------------------------------------------------------------------------------------------------- |
| `pnpm format`     | Format source files. Preserve the [Records examples](examples/records/README.md) exactly as written.      |
| `pnpm lint`       | Check React, UnoCSS and imports across the Electron process boundaries.                                   |
| `pnpm typecheck`  | Check the tools, desktop host and preload, renderer and library. Both desktop projects check shared code. |
| `pnpm check:i18n` | Check both local translation catalogs and message uses.                                                   |
| `pnpm knip`       | Find unused files, exports and dependencies.                                                              |
| `pnpm test`       | Run all three library suites in Node.js and the desktop unit tests in Vitest.                             |

### Inspect unit test coverage

Run `pnpm test:coverage` on macOS. Node.js reports coverage for GitHub Sync, Notification Rules and Records. Vitest prints a separate desktop summary and writes `coverage/index.html`. Both reports include source files that the tests never import. They exclude Electron end-to-end tests and the native C++ reader.

Run `pnpm test:coverage:packages` to inspect only the libraries on Ubuntu or macOS. Use `pnpm test:coverage:desktop` for the desktop report on macOS. Coverage does not affect the required CI checks.

### Check staged changes

Use `pnpm staged` to check formatting and lint on staged files. To run it before each commit in a checkout without an existing hook setup, run `git config --local core.hooksPath .githooks`. If you already use hooks, call `pnpm staged` from your current pre-commit hook.
