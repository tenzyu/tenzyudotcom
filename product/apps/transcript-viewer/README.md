# Local transcript viewer

Run from the repository root after installing workspace dependencies:

    bun install --frozen-lockfile
    node product/apps/transcript-viewer/src/cli.mjs ~/Transcripts

Bun builds the local browser bundle at server startup. The server binds to loopback and reads existing JSON archives without modifying them. It polls for new observations every two seconds. The merged view joins only overlapping ordered provider-message IDs; disconnected observations and revisions remain available as original paths. The latest observed content wins within an overlapping span. This is a derived view, not evidence that history is complete.

Search across the archive or within the selected path. Filter messages, tool events, activity, and attachment references. Inspect individual JSON records, expand activity, and download the exact original archive bytes. Markdown uses the workspace's existing GFM parser; archived HTML is inert text and links never navigate. Attachments show observed names, MIME types, and sizes. Download returns archived bytes when available. Automatic attachment-byte capture is not yet implemented. To associate a downloaded local file, open its Metadata inspector and use the displayed digest, message ID, and part index:

    node product/apps/transcript-viewer/src/attach.mjs ~/Transcripts DIGEST MESSAGE_ID PART_INDEX /path/to/file

The importer checks observed size when available, stores bytes by SHA-256, and refuses to replace a conflicting association. The viewer never fetches remote files.

Existing JSON is supported. New automatic observations use a local SQLite database with compressed, deduplicated message bodies. To compact legacy JSON, run `node product/apps/transcript-viewer/src/compact.mjs ~/Transcripts ~/Transcripts-legacy-backup`. This explicitly moves verified originals to a separate backup directory; conflicts and invalid files stay in place. No automatic deletion. Node 22.13 or later is required. The file-identity index avoids rereading unchanged files. The selected conversation projection is reused when observations append in capture order. Deletions and earlier insertions rebuild it. A 128 MiB merge budget limits derived data; larger conversations can still open their original observations. The retained projection is capped by a 32 MiB serialized-size threshold. Large archive performance and real browser interaction need separate acceptance tests.

The React viewer groups consecutive tool events in collapsed activity groups. The default view shows the newest 60 timeline rows. Load older rows without jumping the reading position. Reading mode hides tool events and commentary; tools and file filters remain available. Search in the archive and in the selected path are independent. The viewer does not follow the end while you read older rows.

Attachment cards offer Download archived file, Open original conversation, and Attach local file. The last action sends only the explicitly selected file to the local viewer, checks the observed size, and stores content by SHA-256. Limit: 64 MiB per file. The viewer does not issue provider download requests; missing bytes require downloading in the original ChatGPT UI and selecting that file. No automatic attachment download occurs.

Interaction reference: T3 Code (https://github.com/pingdotgg/t3code/tree/d09e11ab9e34d303a690f5d15114604a14cdca07), docs/user/activity-log.md and ReadOnlyThreadTimeline.tsx. No upstream code was copied.

Groups, tags, and sidebar width are stored in the archive database. Assign a group and comma-separated tags from Organize conversation, then filter the sidebar. Drag the separator or use the arrow keys. Attachment cards can open ChatGPT, preview supported archived media without a Downloads copy, or find a matching file in Downloads and explicitly move it into the archive. The directory defaults to `~/Downloads`; set `TRANSCRIPT_DOWNLOADS_DIR` if necessary. A candidate must match the observed name and size (when known). The original is removed only after a durable archive association is verified and the selected file has not changed. No provider download automation is implemented.

Storage in the sidebar reports apparent and allocated bytes separately for the database, legacy JSON, attachments and other files, plus observation and unique message counts. This is an on-demand scan, not part of the loading path. Backups outside the archive are not included.
