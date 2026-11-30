# Local transcript viewer

Run from the repository root after installing workspace dependencies:

    bun install --frozen-lockfile
    node product/apps/transcript-viewer/src/cli.mjs ~/Transcripts

Bun builds the local browser bundle at server startup. The server binds to loopback and reads existing JSON archives without modifying them. It polls for new observations every two seconds. The merged view joins only overlapping ordered provider-message IDs; disconnected observations and revisions remain available as original paths. The latest observed content wins within an overlapping span. This is a derived view, not evidence that history is complete.

Search across the archive or within the selected path. Filter messages, tool events, activity, and attachment references. Inspect individual JSON records, expand activity, and download the exact original archive bytes. Markdown uses the workspace's existing GFM parser; archived HTML is inert text and links never navigate. Attachments show observed names, MIME types, and sizes. Download returns archived bytes when available. Automatic attachment-byte capture is not yet implemented. To associate a downloaded local file, open its Metadata inspector and use the displayed digest, message ID, and part index:

    node product/apps/transcript-viewer/src/attach.mjs ~/Transcripts DIGEST MESSAGE_ID PART_INDEX /path/to/file

The importer checks observed size when available, stores bytes by SHA-256, and refuses to replace a conflicting association. The viewer never fetches remote files.

No database migration is needed. The file-identity index avoids rereading unchanged files. The selected conversation projection is reused when observations append in capture order. Deletions and earlier insertions rebuild it. A 128 MiB merge budget limits derived data; larger conversations can still open their original observations. The retained projection is capped by a 32 MiB serialized-size threshold. Large archive performance and real browser interaction need separate acceptance tests.
