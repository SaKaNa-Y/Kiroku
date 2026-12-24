# Kiroku

Kiroku is a desktop app for reading engineering records offline. Choose **Open Existing Collection** and select the folder that contains `records.json`. Try the [Calendar example](examples/records/records/). The import report shows the projects, the number of records in each category, warnings and skipped items.

Kiroku leaves the files unchanged. If you cancel an import or the folder fails validation, the previous collection stays open. This build supports Records v1. Reading an individual record and checking GitHub status come later.

Choose English or Simplified Chinese and a light, dark or system appearance. Both choices reset when you close the window.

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

```sh
pnpm skills:install
pnpm run ci
pnpm test:e2e
git status --porcelain
```

The first command restores the three translation skills from the installed `@x18n/cli` package using [`skills-lock.json`](skills-lock.json). It writes project links under `.agents/skills/`. Running the app does not require an agent. After changing a skill provider, use `pnpm skills:sync` and review the sources, versions and hashes before committing both lockfiles.

`pnpm run ci` checks formatting, lint, types, translations and unused code, runs tests and builds the app. The last test opens the built window in a temporary profile, checks the preload API, keyboard controls and navigation restrictions, and imports disposable copies of the examples. It replaces the native folder picker with fixed selections. Run it after a build. The final Git command should print nothing in a clean checkout.

| Command           | Purpose                                                                                                   |
| ----------------- | --------------------------------------------------------------------------------------------------------- |
| `pnpm format`     | Format source files. Preserve the [Records examples](examples/records/README.md) exactly as written.      |
| `pnpm lint`       | Check React, UnoCSS and imports across the Electron process boundaries.                                   |
| `pnpm typecheck`  | Check the tools, desktop host and preload, renderer and library. Both desktop projects check shared code. |
| `pnpm check:i18n` | Check both local translation catalogs and message uses.                                                   |
| `pnpm knip`       | Find unused files, exports and dependencies.                                                              |
| `pnpm test`       | Load the private library in Node.js and run desktop unit tests.                                           |

Use `pnpm staged` to check formatting and lint on staged files. To run it before each commit in a checkout without an existing hook setup, run `git config --local core.hooksPath .githooks`. If you already use hooks, call `pnpm staged` from your current pre-commit hook.
