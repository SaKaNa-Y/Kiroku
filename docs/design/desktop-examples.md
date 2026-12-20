# What happens when a desktop app opens a folder?

[Design notes](README.md) · [Desktop stack](desktop-stack.md) · December 19, 2026

These examples suggest checks for the [read-only Records browser](README.md#what-is-left-before-a-first-build). They come from documentation and source review. We did not run the apps or measure resource use. The [provisional choice](desktop-stack.md) is Electron with TypeScript and a preference for React.

## Obsidian opens Markdown in place

[Obsidian for desktop uses Electron](https://obsidian.md/help/updates). Users can [open an existing folder as a vault](https://obsidian.md/help/manage-vaults). Obsidian picks up external edits and lets users rebuild its metadata cache. It also [stores settings in the vault](https://obsidian.md/help/data-storage). Opening a note updates layout files under `.obsidian`.

**Try in Kiroku.** Open a read-only records folder, select a record and reopen it after moving the folder. Keep the last selection and search index in local app data. Check that browsing creates no hidden files in the source.

## GitHub Desktop reads Git status

[GitHub Desktop uses Electron, TypeScript and React](https://github.com/desktop/desktop/blob/562197e57fb7aba8451a734a0a11ad19fe5f51f7/README.md#L3-L5). It accepts [local repositories hosted anywhere](https://docs.github.com/en/desktop/adding-and-cloning-repositories/adding-a-repository-from-your-local-computer-to-github-desktop). Its [status query](https://github.com/desktop/desktop/blob/562197e57fb7aba8451a734a0a11ad19fe5f51f7/app/src/lib/git/status.ts#L207-L225) runs `git --no-optional-locks status`. By default, [Git can write the refreshed index](https://git-scm.com/docs/git-status#_background_refresh) and compete for a lock with another process.

**Try in Kiroku.** Read the same records from a checkout and a plain folder without invoking Git. Include an uncommitted edit. The reader should show the text on disk and leave the Git index untouched.

## VS Code previews Markdown

[VS Code desktop uses Electron](https://github.com/microsoft/vscode/blob/4689225ffc257761d749d79f21ab11bc201f4a65/package.json#L6-L12). Its [default Strict preview](https://code.visualstudio.com/docs/languages/markdown#_markdown-preview-security) blocks scripts embedded in Markdown and images over HTTP. The [preview policy](https://github.com/microsoft/vscode/blob/4689225ffc257761d749d79f21ab11bc201f4a65/extensions/markdown-language-features/src/preview/documentRenderer.ts#L275-L277) still permits HTTPS images.

**Try in Kiroku.** Put a local screenshot and an HTTPS image in one record. Display the screenshot if it stays inside the selected source. Show a placeholder for the remote image and verify that opening the record sends no request to its host. Keep [release checks](../adr/0002-separate-release-checks-from-github-access.md) separate.

## GitButler watches the active project

GitButler’s [TypeScript interface](https://github.com/gitbutlerapp/gitbutler/blob/20d584a375dc97930c6ff77865fdfcd479109ec6/apps/desktop/src/lib/project/projectEndpoints.ts#L43-L61) adds a project by path and activates it by ID. In its [Tauri app](https://github.com/gitbutlerapp/gitbutler/blob/20d584a375dc97930c6ff77865fdfcd479109ec6/crates/gitbutler-tauri/src/projects.rs#L44-L84), Rust [ties a background file watcher to the project and window](https://github.com/gitbutlerapp/gitbutler/blob/20d584a375dc97930c6ff77865fdfcd479109ec6/crates/gitbutler-tauri/src/window.rs#L144-L187).

**Try in Kiroku.** Connect two sources, disconnect one and edit both externally. Refresh the remaining source. The disconnected source should stay absent even if a delayed notification arrives. Keep [manual refresh](workspace.md#refresh-and-privacy) available when a watcher misses a change.
