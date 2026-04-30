# Excel Text Diff

VS Code extension for comparing two files:

- Text files open directly in VS Code's native side-by-side diff editor.
- Excel files are split into temporary CSV files, one CSV per sheet.
- The first Excel file is shown above the second one in the extension view.
- Clicking a sheet from the first Excel file opens a CSV diff against the same sheet name in the second Excel file.
- If the matching sheet is missing, the extension prompts the user to select files again.
- Temporary CSV files are removed when the extension view is hidden, and regenerated when the view is opened again with the same selected Excel files.

Supported Excel extensions include `.xlsx`, `.xlsm`, `.xlsb`, `.xls`, `.xltx`, `.xltm`, and `.xlt`.

Formula cells are exported as formulas, for example `=A1+B1`, instead of cached calculated values.

## Development

```powershell
npm install
npm run compile
```

Open this folder in VS Code, then run the `Run Extension` launch configuration.

| Task | Command |
| --- | --- |
| Build and package | `npm run package` |
| Build, package, and force-install into VS Code | `npm run install:vscode` |

After force-installing a VSIX, reload the VS Code window to load the updated extension host code.
