# Testing Kiroku

Run commands from the repository root. Use the Node.js version in [`.node-version`](.node-version) and the pnpm version in [`package.json`](package.json). Start with `pnpm install --frozen-lockfile`. For the native reader and Electron tests, follow the [macOS setup](README.md#run-on-macos).

## Choose a check

| What changed    | First check                                                                                                                   | What to look for                                            |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| Records parsing | `node --test packages/records/test/parser.test.ts`                                                                            | An invalid ID still points to its source.                   |
| GitHub status   | `node --test packages/github-sync/test/status.test.ts`                                                                        | Check how the client reads issue and pull request states.   |
| Reader search   | `pnpm exec vp test run --project portable apps/desktop/src/renderer/src/search.test.ts`                                       | Check which records and passages match.                     |
| File watching   | `pnpm --filter @kiroku/desktop build:native` then `pnpm exec vp test run --project macos apps/desktop/src/main/watch.test.ts` | Check refresh and cancellation when the collection changes. |
| Translations    | `pnpm check:i18n`                                                                                                             | Check both catalogs and their message uses.                 |
| CI selection    | `node --test .github/scripts/desktop-scope.test.mjs`                                                                          | Check portable paths, native changes and missing history.   |

To run a whole library, use `pnpm --filter @kiroku/records test`, `pnpm --filter @kiroku/github-sync test` or `pnpm --filter @kiroku/notification-rules test`. On Ubuntu or macOS, `pnpm test:portable` runs all three libraries and the portable desktop project. On macOS, `pnpm test:macos` builds the native reader and runs the suites listed in [`nativeTests`](vite.config.ts).

## Check the running app

Run `pnpm run ci` on macOS to check the source, run the unit tests and build the app. Rebuild after changing code or switching branches. The Electron tests load the files in `apps/desktop/out/` and use temporary profiles.

- Run `pnpm test:e2e` for the window, collection and profile tests.
- Run `pnpm test:e2e:native` for Calendar, focus and full-screen restoration. This suite opens visible windows and enters full screen.

Use the [checkout checklist](README.md#verify-a-checkout) to check for unexpected files. A working tree that already had edits will still list them.

## Read a failed CI run

Open the **Desktop checks** summary on the [CI run](https://github.com/SaKaNa-Y/Kiroku/actions/workflows/ci.yml). The required `desktop` job checks the results of `portable` and `macos`.

- If Ubuntu failed, open the first failed step in `portable`. macOS depends on the bundle that Ubuntu builds.
- An intentional macOS skip is valid only when Ubuntu passes and the [selector](.github/scripts/desktop-scope.mjs) reports `macos=false`. A missing base or unreadable test list requests macOS.
- If macOS reports a failed test stage, run the matching command above. A failed window or collection test runs as part of `pnpm test:e2e`.
- If macOS was required but returned no results, inspect the job annotations. A missing result cannot satisfy a required run. If GitHub did not assign a runner, send the run link to a maintainer.

The [Security workflow](.github/workflows/security.yml) checks the lockfile and workflow files separately. Run `pnpm audit` to reproduce the dependency check.

### How maintainers retry a macOS job

Maintainers need [write access to the repository](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/re-run-workflows-and-jobs) to retry the same revision. The `portable` job uploads `desktop-bundle` for macOS and keeps it for seven days.

- If `desktop-bundle` is still available, select **Re-run failed jobs**.
- If the bundle expired or is missing, select **Re-run all jobs** so that `portable` rebuilds it.
