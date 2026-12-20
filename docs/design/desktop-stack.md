# Choosing a desktop stack for Kiroku

[Design overview](README.md) · [Desktop examples](desktop-examples.md) · [Import](workspace.md)

**Provisional choice.** Start with Electron and TypeScript. The current preference is React for the interface. Keep Tauri 2 as the alternative if package size matters more than using Node.js for local work. The first workflow remains a read-only Records browser on macOS. This is a documentation and source study. No applications were built or benchmarked.

## Start with the work

A user opens a folder, sees the projects and any import problems, follows a record to its evidence and returns after a skill updates the files elsewhere. The same flow must work offline and in a plain folder with no Git metadata. Private records can contain links, HTML, images and examples of commands. Reading one must never execute any of them or contact a host named by the record.

Use generated fixtures of different sizes when benchmarking. Measure time to the first usable record separately from background indexing. Load large attachments on demand.

The [record format](../standards/records/v1/README.md) determines what a reader can infer. Keep parsing and evidence rules independent of the window framework.

## Compare the same workflow

| Criterion | Electron | Tauri 2 | SwiftUI |
| --- | --- | --- | --- |
| Reading and parsing | A Node.js host can read files and run the TypeScript reader off the UI thread. | A Rust host or scoped plugins can read files. The same TypeScript parsing rules can run in a web worker. | A Swift host can own file access and native views. A separate strategy is needed to share a TypeScript reader. |
| Rendering records | Bundled Chromium gives the team a common engine across desktop targets. | The OS supplies the webview. Test macOS WebKit and later WebView2 and WebKitGTK as targets are added. | Strong fit for a native Mac interface. Windows or Linux would need another UI strategy. |
| Handling private data | Keep privileged operations behind a small, validated bridge. The team ships Chromium and Node updates. | Capabilities can limit plugin permissions per window. Custom commands still need review. | Native APIs integrate with the Mac. The same checks on paths, content and outgoing requests apply. |
| Distribution | Bundling the runtime has a packaging cost. Check for versions separately from downloading them. | No bundled browser engine. Its updater exposes separate check, download and installation steps. | Revisit if the product becomes Apple-only and platform-specific interaction is the main goal. |

These trade-offs follow the [Electron runtime](https://www.electronjs.org/docs/latest/), [process model](https://www.electronjs.org/docs/latest/tutorial/process-model) and [support policy](https://www.electronjs.org/docs/latest/tutorial/electron-timelines), Tauri's [process model](https://v2.tauri.app/concept/process-model/), [platform webviews](https://v2.tauri.app/reference/webview-versions/), [capabilities](https://v2.tauri.app/security/capabilities/) and [updater](https://v2.tauri.app/plugin/updater/), and [Apple's SwiftUI introduction](https://developer.apple.com/tutorials/develop-in-swift/welcome-to-swiftui).

**Why start with Electron?** The hard part of this reader is following Markdown structure, file references, versioned evidence and optional local CLI results. A small team could use one TypeScript toolchain across the reader, the Node.js host and the React interface. Bundled Chromium also reduces the number of rendering engines to test. Tauri can reuse the React interface and pure parsing rules. Its strongest case here is distribution size. It adds a Rust build and makes the boundary between the webview and the host a separate integration choice. We have no evidence yet that either option meets a specific memory, latency or energy target.

## Suggested components

| Responsibility | First candidate | Rationale |
| --- | --- | --- |
| Views | [React and TypeScript](https://react.dev/learn/typescript) | Use React for project lists, record detail and source references. Nothing in the data model depends on a UI framework. |
| Desktop builds | [electron-vite](https://electron-vite.org/guide/) with Vite and [electron-builder](https://electron-vite.org/guide/distribution) for packaging | One configuration for the main process, preload and renderer. Electron [recommends Forge](https://www.electronjs.org/docs/latest/tutorial/application-distribution). Its [Vite plugin](https://www.electronforge.io/config/plugins/vite) is documented as experimental. Verify a signed build before settling the packaging choice. |
| Reading Markdown | [remark](https://remark.js.org/) and [remark-gfm](https://github.com/remarkjs/remark-gfm) | Inspect headings, nested lists, tables and links with a syntax tree. Carry source locations into diagnostics. Use only plugins bundled with Kiroku. |
| Local data | In-memory index, with preferences in [application data](https://www.electronjs.org/docs/latest/api/app#appgetpathname) | Keep all workspace state outside the records repository. Consider a disposable SQLite index only if measured reopen or search costs justify storing private derived data. |
| External edits | Folder notifications, manual refresh and reconciliation on reopen | [Node documents watcher gaps](https://nodejs.org/api/fs.html#caveats) when paths are replaced. Treat a notification as a reason to re-read. Keep the previous valid view during an incomplete save. |
| Git and GitHub | No dependency for initial import | A future authorized integration can read the locally installed `gh` with fixed arguments. A missing CLI, unavailable login or failed request must leave local browsing intact. Follow [the synchronization design](sync.md). |

## Follow a click through Electron

1. The main process opens a [native directory picker](https://www.electronjs.org/docs/latest/api/dialog#dialogshowopendialogwindow-options). Keep a private binding between a workspace ID and the selected root. Resolve links within that root and reject escaping paths or symlinks. Recheck when opening evidence.
2. A background worker parses a bounded set of files. Return small summaries, locations and diagnostics. Load record details on demand. Keep CPU-heavy parsing and synchronous disk work away from the [main process](https://www.electronjs.org/docs/latest/tutorial/performance). Ignore stale results after a workspace is disconnected.
3. A sandboxed renderer receives structured results through a [narrow preload bridge](https://www.electronjs.org/docs/latest/tutorial/context-isolation). Allow operations such as listing projects and opening a known evidence ID. Validate the sender and arguments. Never expose a generic path reader, shell, raw IPC channel or access to Node.js in the page.
4. Render supported Markdown elements as data. Disable raw HTML execution, arbitrary navigation and automatic remote image loading. Restrict local assets to validated evidence. The [Electron security guidance](https://www.electronjs.org/docs/latest/tutorial/security) and [sandbox model](https://www.electronjs.org/docs/latest/tutorial/sandbox) inform these choices. The [VS Code example](desktop-examples.md#vs-code-previews-markdown) explains why a private reader needs its own network policy.
5. Display the cases, evidence and any unresolved questions. Keep the same interpretation when the window runs offline.

## Checking for an update without downloading it

[ADR 0002](../adr/0002-separate-release-checks-from-github-access.md) requires independent version checks. Electron's built-in [`autoUpdater.checkForUpdates()`](https://www.electronjs.org/docs/latest/api/auto-updater#autoupdatercheckforupdates) downloads an available update automatically. A downloaded update can be applied on the next launch. The default [update helper](https://www.electronjs.org/docs/latest/tutorial/updates#using-updateelectronjsorg) also downloads in the background.

For the first distributed release, check Kiroku's [public release metadata](https://docs.github.com/en/rest/releases/releases#get-the-latest-release) on a schedule and on request. No repository login is needed for public information. Compare versions locally, show the release notes and offer a user-initiated download. Do not send workspace identifiers, source paths, record text or GitHub credentials. A failed check should leave the reader usable. Keep installation a separate choice. Test the signed and [notarized macOS distribution](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution) before public release.

## What would change the recommendation?

Test the packaged app on the same Mac and the same input. Record the download and installed sizes, time to a usable project list, time to first record, idle memory across all processes, peak memory during import, idle CPU and recovery after a folder move. Repeat with a larger synthetic collection. Separate cold launch from warm reopen. Verify no source writes, no unexpected network requests and no lost edits after rapid saves.

If packaging costs or background resource use are the deciding constraint, compare a Tauri build on that workload. If the main cost is parsing or eager attachment loading, fix the reader and repeat the measurements before changing frameworks. An official framework feature list cannot settle either question.
