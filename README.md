# Kiroku

Kiroku is a desktop app for reading engineering records offline. This first build opens a window where you can switch between English and Simplified Chinese and try light, dark or system appearance. Both choices reset when you close the window. Opening a Records folder and checking GitHub status come later.

## Run on macOS

Use Node.js 26.15.1 from [`.node-version`](.node-version) and pnpm 12.21.0 from [`package.json`](package.json). Run these commands from the repository root. The first install needs network access to download dependencies and the Electron runtime.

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

`pnpm run ci` checks formatting, lint, types, translations and unused code, runs tests and builds the app. The last test opens the built window in a temporary profile, checks the preload API, keyboard controls and navigation restrictions, then closes it. Run it after a build. The final Git command should print nothing in a clean checkout.

| Command           | Purpose                                                                                                   |
| ----------------- | --------------------------------------------------------------------------------------------------------- |
| `pnpm format`     | Format source files. Preserve the [Records examples](examples/records/README.md) exactly as written.      |
| `pnpm lint`       | Check React, UnoCSS and imports across the Electron process boundaries.                                   |
| `pnpm typecheck`  | Check the tools, desktop host and preload, renderer and library. Both desktop projects check shared code. |
| `pnpm check:i18n` | Check both local translation catalogs and message uses.                                                   |
| `pnpm knip`       | Find unused files, exports and dependencies.                                                              |
| `pnpm test`       | Load the private library in Node.js and run desktop unit tests.                                           |

Use `pnpm staged` to check formatting and lint on staged files. To run it before each commit in a checkout without an existing hook setup, run `git config --local core.hooksPath .githooks`. If you already use hooks, call `pnpm staged` from your current pre-commit hook.
