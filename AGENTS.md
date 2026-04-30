# Project Rules

## Diff Rendering

- Do not use DOM elements to render the comparison area.
- Render the comparison area with `canvas`.
- Render CSV-format content in a left/right side-by-side comparison layout.
- Keep text crisp and readable, including correct device-pixel-ratio scaling and stable font rendering.
- Excel sheets are split to CSV and rendered as synchronized left/right CSV previews.
- Vertical mouse-wheel scrolling must be smooth and keep the left/right preview panes synchronized.
- The bottom-right zoom buttons must synchronously zoom both left and right preview content.
- `Ctrl` + mouse wheel must zoom both preview panes around the pointer position.
- Mouse-wheel zoom and the bottom-right zoom control must stay linked: any zoom action updates the bottom-right percentage, and wheeling over the control also zooms the preview.
- Horizontal scrolling must keep line numbers fixed; only CSV content scrolls horizontally.
- CSV preview text must support read-only pointer selection and copy without enabling manual text editing.
- While selecting text, dragging near the preview edges must auto-scroll horizontally or vertically as needed.
- Selection-driven horizontal auto-scroll must update the same shared horizontal offset as the bottom scrollbar, keeping both panes and the bottom scrollbar synchronized.
- Zoom must use a stable editor-font baseline, not the previously zoomed canvas/body font size.
- Line numbers must be fully visible at all supported zoom levels.
- The left and right preview panes must have a clear vertical divider between them.
- Diff content may only be applied through explicit arrow controls: left-side differences use a right arrow to insert/apply into the right side, and right-side differences use a left arrow to insert/apply into the left side.
- Clicking a diff row must not apply or synchronize content by itself; it only selects the diff for inspection.
- Selecting a diff row must show a compact bottom top/bottom comparison view with highlighted changed text.
- The bottom comparison view must only be visible after a diff row is selected and must not leave empty reserved space when no diff is selected.

## Packaging

- After any code change, bump the extension patch version and build a new latest `.vsix` package.
- To install the latest local build into VS Code, run `npm run install:vscode`; it packages the current version and force-installs the matching `.vsix`.
- After installing a VSIX over an already-loaded extension, reload VS Code with `Developer: Reload Window`; VS Code does not automatically reload just because a newer `.vsix` exists in the project folder.
