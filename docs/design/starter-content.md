# A starter record people can edit, keep or delete

[Design notes](README.md) · [Desktop examples](desktop-examples.md) · December 20, 2026

Can Kiroku open directly on a fictional record that belongs to the user? We reviewed documentation and product text. We did not test a fresh Mac installation.

## Notion shows starter templates at signup

[Notion selects sidebar templates](https://www.notion.com/help/start-with-a-template) from the answers given during signup. People can add a template to their workspace and customize it, or delete it from the sidebar. Browsing Marketplace is optional. [Desktop startup preferences](https://www.notion.com/help/account-settings) let returning users reopen tabs or a default page. Neither guide specifies a universal first page after installing the Mac app.

[Notion stores pages in the cloud](https://www.notion.com/help/back-up-your-data). Its [desktop and mobile apps](https://www.notion.com/help/use-pages-offline) let people edit downloaded pages offline and sync changes later. Notion uses [local SQLite storage](https://www.notion.com/blog/how-we-made-notion-available-offline) for those pages. Its [Mac reset instructions](https://www.notion.com/help/reset-notion) identify `~/Library/Application Support/Notion` as local app data.

[Deleted pages normally remain in Trash for 30 days](https://www.notion.com/help/back-up-your-data). The same guide describes Markdown and CSV exports and warns that uploading an export cannot immediately recreate the workspace.

## Obsidian opens a welcome note in a new vault

On [first launch](https://obsidian.md/help/vault), people can name a new vault and choose its location or open an existing folder. [Desktop 1.5.0 early access](https://obsidian.md/changelog/2023-11-20-desktop-v1.5.0/) documented a `welcome.md` file for **Create new vault**. [Desktop 1.8.9](https://obsidian.md/changelog/2025-03-05-desktop-v1.8.9/) documented opening that file after **Quick start**. Neither release specifies the current Quick start folder on macOS. The [Sync migration guide](https://obsidian.md/help/sync/switch) recommends a vaults folder under the Mac user's home directory for that migration.

The [welcome text](https://raw.githubusercontent.com/obsidianmd/obsidian-translations/master/translations/zh.txt#:~:text=interface.starter-content.welcome-file-content) invites readers to delete the note when ready. [Markdown files in the vault](https://obsidian.md/help/data-storage) remain editable in other editors. Vault preferences live in `.obsidian` and global Mac settings in `~/Library/Application Support/obsidian`. [Deleting a note](https://obsidian.md/help/manage-notes) sends it to the system Trash by default. [Removing a vault from the list](https://obsidian.md/help/manage-vaults) leaves its files available to move and reopen.

The optional [sandbox vault](https://obsidian.md/help/sandbox) opens separately on desktop. A Mac user can also [choose an iCloud Drive folder](https://obsidian.md/help/sync-notes) for a vault.

## One flow to test in Kiroku

The [first-launch design](workspace.md#first-launch) calls for a personal copy that opens by default and stays under the [owner's control](../adr/0001-keep-workspaces-local.md). Phase 0 supplies the [fictional collection](../../examples/records-v1/README.md). The steps below describe a later desktop experiment.

1. On first launch without a chosen source, copy the bundled [Records v1](../standards/records/v1/README.md#source-and-identity) example into a new collection with its own source ID. Open the [fictional calendar record](../standards/records/v1/record-template.md#fictional-example) immediately. Label it as an example and offer **Open existing folder**. Leave connected folders untouched.
2. Try `~/Kiroku/records/` on macOS. Show the location and offer **Show in Finder** and **Change location**. If the folder already exists or creation fails, let the owner choose another location. Keep [Electron settings and caches](https://www.electronjs.org/docs/latest/api/app#appgetpathname) separate. A user's Documents folder can already [sync edits and deletions through iCloud](https://support.apple.com/en-us/109344). Check access under the chosen [Mac distribution model](https://www.electronjs.org/docs/latest/tutorial/mac-app-store-submission-guide) before settling on a path.
3. Edit the reminder title in Kiroku, [refresh](workspace.md#refresh-and-privacy), rebuild the index and reopen after an update. Make sure that `record.md` retains the edit. Disconnect the folder and make sure that the files remain. Before deletion, list the files that will move to Trash and protect work the owner added. Leave deleted examples absent on relaunch. Offer a fresh copy only on request.

The default location and editor remain open. Supporting edits to the personal copy extends the [read-only first build](README.md#what-is-left-before-a-first-build). Opening an existing folder remains read-only under [ADR 0005](../adr/0005-keep-the-records-standard-in-kiroku.md).
