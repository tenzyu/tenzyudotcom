# Transcript viewer

Browse and organize a local conversation archive.

## Open the archive

Use Node.js 22.13 or later and Bun. Run from the repository root.

```sh
bun install --frozen-lockfile
node product/apps/transcript-viewer/src/cli.mjs ~/Transcripts
```

Open the loopback URL printed by the command. Use the same archive directory as the [exporter](../transcript-exporter/README.md).

## Resolve a database lock

The first start after a schema change converts observation references before serving the viewer. Full-text indexing resumes in a separate worker after startup; browse conversations while it runs. Search is unavailable until indexing completes. If startup reports a database lock, stop the receiver and other viewers, then start one viewer. After it starts, restart the receiver. Do not delete the database, WAL, or shared-memory files.

## Live sync

Keep the userscript and receiver running. Select a conversation from either sidebar section. Saved history and new identified messages share one timeline. A saved message takes precedence over a provisional message with the same provider ID. Rendered browser text without provider IDs is shown only after a unique match to the last two plain-text messages; it is not saved as a message. If alignment fails, the viewer reports that content is not aligned. Historical observation paths do not receive live updates. Live frames expire after 90 seconds without a heartbeat; disconnecting does not select a different conversation. Completed visible plain-text stream messages are saved as partial observations; full GET observations define the conversation graph.

## Rich content

Archived rich layouts and resolved static diagrams render locally. Diagrams with unresolved geometry are not rendered as partial figures. Interactive controls and unavailable media are shown as read-only representations; open the source conversation for the original interaction.

## Organize conversations

Open a conversation and expand **Organize conversation**. Enter a group and comma-separated tags, then select **Save**. Filter the sidebar by group, tag, or search text. Drag the sidebar separator to resize it.

## Manage attachments

- Select **ChatGPT** to open the source conversation and locate the message with the installed userscript.
- Select **Open local** to open archived bytes. Browser support depends on the file type.
- Select **Find download** after downloading a file in ChatGPT. Choose the matching file and select **Move into archive**. The viewer removes the Downloads copy only after it verifies the archive association and checks that the source file has not changed.

Set `TRANSCRIPT_DOWNLOADS_DIR` before starting the viewer if your Downloads directory is not `~/Downloads`.

## Compact existing JSON archives

Existing JSON must be imported before the viewer can display it. Stop the viewer and receiver before migration. Choose a backup directory outside the archive, on the same filesystem.

```sh
systemctl --user stop transcript-receiver.service
node product/apps/transcript-viewer/src/compact.mjs \
  ~/Transcripts ~/Transcripts-legacy-backup
systemctl --user start transcript-receiver.service
```

The command moves verified originals to the backup directory. Inspect the reported `retained` and `invalid` counts before removing any backup. Open the viewer again and select **Storage** to inspect archive usage.

## Set storage budgets

Set `TRANSCRIPT_DATABASE_MAX_BYTES` for the receiver and viewer to change the default 4 GiB SQLite page budget. Writes fail when the budget is exhausted. Existing observations are retained. Set `TRANSCRIPT_ATTACHMENT_MAX_BYTES` to change the default 8 GiB allocation budget for CAS objects and references. Existing attachments are retained. Both budgets exclude temporary files and backups; the database budget also excludes its WAL.

## Back up the archive

Stop the receiver and viewer before copying the entire archive directory. Include hidden files and directories. Keep the archive outside Git.

## Verify

```sh
bun nx run transcript-viewer:verify
```

See [Firefox acceptance](../../../.github/workflows/firefox-runtime.yml) for browser tests. The [viewer](src/viewer.jsx), [server](src/server.mjs), and [storage package](../../packages/transcript-storage/src/index.mjs) define runtime behavior.
