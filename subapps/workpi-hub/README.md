# WorkPi Hub

WorkPi Hub is a local SubApp for tracking WorkPi's implemented capabilities, architecture, and roadmap.

## Data and access

- Project, feature, architecture, and roadmap records live in the SubApp's installation-scoped SQLite storage through `storage.records`.
- Roadmap items are the single source of truth for unfinished work. Each item may reference an architecture ID; the architecture view and phase view render the same stored item.
- The document browser reads Markdown from the current workspace's `docs/` directory. Its `workspace.read` scope is limited to `docs/`; the app has no write permission for source files.
- Feature and architecture seed records were checked against the current workspace on 2026-12-21. Status notes retain documented verification limits.

## Source layout

- `manifest.json` declares the storage models and minimum capabilities.
- `service/` seeds the initial inventory and performs conditional roadmap writes.
- `ui/` contains the white, monochrome workspace and read-only Markdown viewer.

Build and install through WorkPi's SubApp authoring flow. Installation and capability grants remain subject to the host's review.
