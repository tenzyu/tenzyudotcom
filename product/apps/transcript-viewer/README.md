# Local transcript viewer

Run from the repository root with Node.js 22 or later:

    node product/apps/transcript-viewer/src/cli.mjs ~/Transcripts

Open the printed loopback URL. The viewer reads validated v1 JSON snapshots recursively, groups by provider and conversation ID, and sorts by source update time, creation time, then export time. Search covers titles and text parts. The page polls for archive changes. The running viewer keeps a rebuildable file-identity index: unchanged snapshots are not repeatedly read, decoded or hashed. Search text is cached up to an approximate 64 MiB UTF-16 budget; searches still read uncached files when needed. It does not fetch remote assets or execute transcript markup.

The current renderer presents Markdown source as text, not rendered Markdown. Browser automation, large archive indexing performance, offline asset fidelity, and Firefox export integration remain unverified. Use a directory dedicated to transcripts.
