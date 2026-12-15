# WorkPi renderer

UI changes must follow [`../../DESIGN_SYSTEM.md`](../../DESIGN_SYSTEM.md).

- Reuse `src/components/ui` for buttons, fields, selectors, dialogs and feedback. Keep semantic colors and material tokens in `src/styles/globals.css`.
- Keep conversation, document, model and IPC behavior intact when adjusting layout. Preserve shared-chat compatibility and keyboard focus behavior.
- Sidebar widths are 264px expanded / 64px collapsed and must stay aligned with native subapp view bounds.
- Verify meaningful UI changes in Electron, including 720×480 layouts and native browser/subapp overlays. Use the documented checks.
