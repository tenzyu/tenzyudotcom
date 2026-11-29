# Transcript core

The provider-independent snapshot validator and ChatGPT response assembler perform no network or filesystem I/O. Pass ordinary, already observed responses to the adapter with a single tab and acquisition epoch. A complete cursor chain means observed path coverage, not proof of freshness, all revisions, or asset availability.

Run tests from the repository root:

    node --test product/packages/transcript-core/tests/*.test.mjs

The JSON schema uses immutable local message entities and explicit ordered paths. It retains Markdown source and supported text widgets. Only allowlisted user and final assistant content is projected. Unavailable attachments, citations, and unsupported widgets are explicitly marked. No opaque provider metadata or internal tool data is copied.

This is the first implementation unit. Firefox acquisition, full content fidelity, persistence, the viewer, and real end-to-end verification remain separate acceptance obligations. Do not use this adapter to issue private API requests. Synthetic tests contain no private conversation data.
