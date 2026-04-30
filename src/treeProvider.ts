import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { State, Role, Node, DropNode, FilePathNode, ExcelNode, SheetNode, MessageNode, DiffSession, ExcelState, CsvOwner } from './types';
import { isExcel, normalizeInputPath, readExcelSheets, createSheetCsv, writeCsvTextToExcel, safeName, excelExtensions } from './excelUtils';
import { buildDiffRowsFromLines, applyHunkToSession, splitLines } from './diffEngine';
import { renderDiffHtml } from './webviewHtml';

export class CompareTreeProvider implements vscode.TreeDataProvider<Node>, vscode.TreeDragAndDropController<Node>, vscode.Disposable {
  readonly dropMimeTypes = ['application/vnd.code.uri-list', 'text/uri-list', 'text/plain'];
  readonly dragMimeTypes: string[] = [];

  private readonly onDidChangeTreeDataEmitter = new vscode.EventEmitter<Node | undefined | null | void>();
  readonly onDidChangeTreeData = this.onDidChangeTreeDataEmitter.event;
  private state: State = { status: 'Drag files from Explorer onto First file or Second file.' };
  private tempRoot?: string;
  private warmupRun = 0;
  private watchers: vscode.FileSystemWatcher[] = [];
  private refreshTimer?: NodeJS.Timeout;
  private currentSheet?: string;
  private csvOwners = new Map<string, CsvOwner>();
  private suppressSourceRefresh = { value: false };
  private diffSession?: DiffSession;
  private diffSessionId = 0;

  constructor(private readonly context: vscode.ExtensionContext) {
    const firstPath = context.globalState.get<string>('firstPath');
    const secondPath = context.globalState.get<string>('secondPath');
    if (firstPath || secondPath) {
      this.state.firstPath = firstPath;
      this.state.secondPath = secondPath;
      this.state.status = 'Restoring last comparison...';
      this.refresh();
      void this.prepare();
    }
  }

  dispose(): void {
    this.onDidChangeTreeDataEmitter.dispose();
    this.disposeWatchers();
    if (this.refreshTimer) { clearTimeout(this.refreshTimer); }
    void this.clearGeneratedFiles();
  }

  getTreeItem(node: Node): vscode.TreeItem {
    if (node.kind === 'drop') {
      const item = new vscode.TreeItem(node.label, vscode.TreeItemCollapsibleState.Expanded);
      item.description = node.filePath ? path.basename(node.filePath) : 'drop file here';
      item.tooltip = node.filePath ? `${path.basename(node.filePath)}\n${path.dirname(node.filePath)}` : 'Drag a file from the VS Code Explorer here, or click to select.';
      item.iconPath = new vscode.ThemeIcon('file-add', new vscode.ThemeColor(node.role === 'first' ? 'charts.blue' : 'charts.orange'));
      item.contextValue = 'excelTextDiff.drop';
      item.command = { command: 'excelTextDiff.selectSlot', title: 'Select File', arguments: [node] };
      return item;
    }
    if (node.kind === 'filePath') {
      const item = new vscode.TreeItem(node.label, vscode.TreeItemCollapsibleState.None);
      item.description = node.description;
      item.tooltip = node.tooltip;
      item.iconPath = new vscode.ThemeIcon(node.icon, new vscode.ThemeColor(node.color));
      return item;
    }
    if (node.kind === 'excel') {
      const item = new vscode.TreeItem(node.label, vscode.TreeItemCollapsibleState.Expanded);
      item.description = '';
      item.tooltip = `${path.basename(node.excel.sourcePath)}\n${path.dirname(node.excel.sourcePath)}`;
      item.iconPath = new vscode.ThemeIcon('table', new vscode.ThemeColor(node.role === 'first' ? 'charts.blue' : 'charts.orange'));
      item.contextValue = 'excelTextDiff.excel';
      return item;
    }
    if (node.kind === 'sheet') {
      const item = new vscode.TreeItem(node.sheetName, vscode.TreeItemCollapsibleState.None);
      item.description = '';
      item.tooltip = node.role === 'first' ? `Compare sheet "${node.sheetName}" with the same sheet in the second file.` : `Sheet "${node.sheetName}" from the second file.`;
      item.iconPath = new vscode.ThemeIcon('file-code', new vscode.ThemeColor(node.role === 'first' ? 'charts.blue' : 'charts.orange'));
      if (node.role === 'first') {
        item.contextValue = 'excelTextDiff.sheet.first';
        item.command = { command: 'excelTextDiff.compareSheet', title: 'Compare Sheet', arguments: [node] };
      } else {
        item.contextValue = 'excelTextDiff.sheet.second';
      }
      return item;
    }
    const item = new vscode.TreeItem(node.message, vscode.TreeItemCollapsibleState.None);
    item.iconPath = new vscode.ThemeIcon(node.icon, new vscode.ThemeColor(node.color));
    item.tooltip = node.message;
    return item;
  }

  getChildren(node?: Node): Node[] {
    if (!node) {
      return [
        new DropNode('first', this.state.firstPath),
        new DropNode('second', this.state.secondPath),
        new MessageNode(this.state.status, 'info', 'descriptionForeground'),
        ...this.excelRoots()
      ];
    }
    if (node.kind === 'drop') {
      return [
        new FilePathNode('Name', node.filePath ? path.basename(node.filePath) : 'No file selected', 'symbol-file', node.role === 'first' ? 'charts.blue' : 'charts.orange'),
        new FilePathNode('Path', node.filePath ? path.dirname(node.filePath) : 'Drop a file or click this area to select', 'folder', 'descriptionForeground')
      ];
    }
    if (node.kind === 'excel') {
      return node.excel.sheets.map((sheetName) => new SheetNode(node.role, sheetName));
    }
    return [];
  }

  async handleDrop(target: Node | undefined, dataTransfer: vscode.DataTransfer): Promise<void> {
    const filePaths = await readDroppedPaths(dataTransfer);
    if (!filePaths.length) {
      void vscode.window.showWarningMessage('No file path was found in the dropped data. Drag a file from the VS Code Explorer or use the file button.');
      return;
    }
    const role = target?.kind === 'drop' ? target.role : this.state.firstPath ? 'second' : 'first';
    await this.setFile(role, filePaths[0]);
  }

  async pickFile(role: Role): Promise<void> {
    const textExts = ['.txt', '.csv', '.tsv', '.json', '.jsonc', '.xml', '.html', '.htm', '.css', '.scss', '.less', '.js', '.jsx', '.ts', '.tsx', '.md', '.markdown', '.yaml', '.yml', '.ini', '.conf', '.cfg', '.log', '.sql', '.py', '.java', '.c', '.cpp', '.h', '.hpp', '.cs', '.go', '.rs', '.php', '.rb', '.sh', '.bat', '.ps1', '.toml', '.properties'];
    const selected = await vscode.window.showOpenDialog({
      canSelectFiles: true, canSelectFolders: false, canSelectMany: false,
      filters: {
        'Supported files': [...excelExtensions, ...textExts].map((ext) => ext.slice(1)),
        'Excel files': [...excelExtensions].map((ext) => ext.slice(1)),
        'Text files': textExts.map((ext) => ext.slice(1)),
        'All files': ['*']
      }
    });
    if (selected?.[0]) {
      await this.setFile(role, selected[0].fsPath);
    }
  }

  async clearAll(): Promise<void> {
    await this.clearGeneratedFiles();
    this.currentSheet = undefined;
    await this.context.globalState.update('firstPath', undefined);
    await this.context.globalState.update('secondPath', undefined);
    this.state = { status: 'Drag files from Explorer onto First file or Second file.' };
    this.disposeWatchers();
    this.refresh();
  }

  async compareSheet(sheetName: string): Promise<void> {
    this.currentSheet = sheetName;
    const first = this.state.firstExcel;
    const second = this.state.secondExcel;
    if (!first || !second) {
      void vscode.window.showWarningMessage('Please select two Excel files first.');
      return;
    }
    if (!second.sheets.includes(sheetName)) {
      this.state.status = `Sheet "${sheetName}" does not exist in both Excel files.`;
      this.refresh();
      void vscode.window.showWarningMessage(this.state.status);
      return;
    }
    this.state.status = `Creating CSV for sheet "${sheetName}"...`;
    this.refresh();
    const left = await this.ensureSheetCsv(first, sheetName, 'first');
    const right = await this.ensureSheetCsv(second, sheetName, 'second');
    await this.openCustomDiff(sheetName, first, second, left, right);
    this.state.status = `Opened interactive diff for sheet "${sheetName}".`;
    this.refresh();
  }

  async handleCsvSave(document: vscode.TextDocument): Promise<void> {
    if (document.uri.scheme !== 'file') { return; }
    const owner = this.csvOwners.get(path.normalize(document.uri.fsPath));
    if (!owner) { return; }
    try {
      await writeCsvTextToExcel(owner.excel, owner.sheetName, document.getText(), this.suppressSourceRefresh);
      owner.excel.csvBySheet.set(owner.sheetName, document.uri.fsPath);
      this.state.status = `Saved ${owner.sheetName} back to ${path.basename(owner.excel.sourcePath)}.`;
      this.refresh();
      void vscode.window.showInformationMessage(this.state.status);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      void vscode.window.showErrorMessage(`Failed to save CSV back to Excel: ${message}`);
    }
  }

  private excelRoots(): ExcelNode[] {
    const roots: ExcelNode[] = [];
    if (this.state.firstExcel) { roots.push(new ExcelNode('first', 'First Excel', this.state.firstExcel)); }
    if (this.state.secondExcel) { roots.push(new ExcelNode('second', 'Second Excel', this.state.secondExcel)); }
    return roots;
  }

  private async setFile(role: Role, filePath: string): Promise<void> {
    const normalized = normalizeInputPath(filePath);
    await fs.stat(normalized);
    if (role === 'first') {
      this.state.firstPath = normalized;
      this.state.firstExcel = undefined;
      await this.context.globalState.update('firstPath', normalized);
    } else {
      this.state.secondPath = normalized;
      this.state.secondExcel = undefined;
      await this.context.globalState.update('secondPath', normalized);
    }
    await this.prepare();
  }

  private async prepare(): Promise<void> {
    const firstPath = this.state.firstPath;
    const secondPath = this.state.secondPath;
    await this.clearGeneratedFiles();
    this.disposeWatchers();
    if (!firstPath || !secondPath) {
      this.state.status = 'Select the other file, or drag it onto the matching slot.';
      this.refresh();
      return;
    }
    const firstIsExcel = isExcel(firstPath);
    const secondIsExcel = isExcel(secondPath);
    if (firstIsExcel && secondIsExcel) {
      this.tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'vscode-excel-text-diff-'));
      this.state.status = 'Reading sheet names...';
      this.refresh();
      this.state.firstExcel = await readExcelSheets(firstPath);
      this.state.secondExcel = await readExcelSheets(secondPath);
      this.state.status = 'Sheet names are ready. Click a sheet under First Excel to compare.';
      this.refresh();
      this.createWatchers(firstPath, secondPath);
      return;
    }
    if (!firstIsExcel && !secondIsExcel) {
      this.state.status = 'Opening VS Code diff for text files...';
      this.refresh();
      await vscode.commands.executeCommand('vscode.diff', vscode.Uri.file(firstPath), vscode.Uri.file(secondPath), `${path.basename(firstPath)} \u2194 ${path.basename(secondPath)}`, { preview: true });
      this.state.status = 'Text diff opened in the editor.';
      this.refresh();
      this.createWatchers(firstPath, secondPath);
      return;
    }
    this.state.status = 'Please select two text files or two Excel files. Mixed comparison is not supported.';
    this.refresh();
    void vscode.window.showWarningMessage(this.state.status);
  }

  private async ensureSheetCsv(excel: ExcelState, sheetName: string, role: Role): Promise<string> {
    const cached = excel.csvBySheet.get(sheetName);
    if (cached) { return cached; }
    const pending = excel.pendingCsvBySheet.get(sheetName);
    if (pending) { return pending; }
    const task = createSheetCsv(excel, sheetName, role, this.tempRoot!, this.csvOwners);
    excel.pendingCsvBySheet.set(sheetName, task);
    try { return await task; }
    finally { excel.pendingCsvBySheet.delete(sheetName); }
  }

  private startCsvWarmup(): void {
    const run = ++this.warmupRun;
    const first = this.state.firstExcel;
    const second = this.state.secondExcel;
    if (!first || !second) { return; }
    void (async () => {
      const sharedSheets = first.sheets.filter((s) => second.sheets.includes(s));
      for (const sheetName of sharedSheets) {
        if (run !== this.warmupRun) { return; }
        if (this.currentSheet !== sheetName && sharedSheets.length > 2) { continue; }
        await this.ensureSheetCsv(first, sheetName, 'first');
        await new Promise<void>((r) => setTimeout(r, 0));
        await this.ensureSheetCsv(second, sheetName, 'second');
        await new Promise<void>((r) => setTimeout(r, 0));
      }
      if (run === this.warmupRun) {
        this.state.status = 'CSV files are ready. Click a sheet under First Excel to compare.';
        this.refresh();
      }
    })().catch((error) => {
      const message = error instanceof Error ? error.message : String(error);
      if (run === this.warmupRun) {
        this.state.status = `Background CSV preparation failed: ${message}`;
        this.refresh();
      }
    });
  }

  private createWatchers(firstPath: string, secondPath: string): void {
    this.disposeWatchers();
    for (const filePath of [firstPath, secondPath]) {
      const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(path.dirname(filePath), path.basename(filePath)));
      watcher.onDidChange(() => this.scheduleSourceRefresh(filePath));
      watcher.onDidCreate(() => this.scheduleSourceRefresh(filePath));
      watcher.onDidDelete(() => this.scheduleSourceRefresh(filePath));
      this.watchers.push(watcher);
    }
  }

  private disposeWatchers(): void {
    for (const watcher of this.watchers) { watcher.dispose(); }
    this.watchers = [];
  }

  private scheduleSourceRefresh(filePath: string): void {
    if (this.suppressSourceRefresh.value) { return; }
    if (this.refreshTimer) { clearTimeout(this.refreshTimer); }
    this.state.status = `Source file changed: ${path.basename(filePath)}. Refreshing...`;
    this.refresh();
    this.refreshTimer = setTimeout(() => { void this.refreshFromSources(); }, 800);
  }

  private async refreshFromSources(): Promise<void> {
    this.refreshTimer = undefined;
    const sheetToReopen = this.currentSheet;
    try {
      await this.prepare();
      if (sheetToReopen && this.state.firstExcel && this.state.secondExcel) {
        if (this.state.firstExcel.sheets.includes(sheetToReopen) && this.state.secondExcel.sheets.includes(sheetToReopen)) {
          await this.compareSheet(sheetToReopen);
        } else {
          this.state.status = `Sheet "${sheetToReopen}" changed or is missing.`;
          this.refresh();
        }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.state.status = `Refresh failed: ${message}`;
      this.refresh();
    }
  }

  private async clearGeneratedFiles(): Promise<void> {
    if (!this.tempRoot) { return; }
    const target = this.tempRoot;
    this.tempRoot = undefined;
    this.warmupRun++;
    await fs.rm(target, { recursive: true, force: true });
    this.state.firstExcel?.csvBySheet.clear();
    this.state.secondExcel?.csvBySheet.clear();
    this.state.firstExcel?.pendingCsvBySheet.clear();
    this.state.secondExcel?.pendingCsvBySheet.clear();
    this.csvOwners.clear();
  }

  private refresh(): void {
    this.onDidChangeTreeDataEmitter.fire();
  }

  private async openCustomDiff(sheetName: string, first: ExcelState, second: ExcelState, leftCsvPath: string, rightCsvPath: string): Promise<void> {
    const leftText = await fs.readFile(leftCsvPath, 'utf8');
    const rightText = await fs.readFile(rightCsvPath, 'utf8');
    const panel = this.diffSession?.panel ?? vscode.window.createWebviewPanel(
      'excelTextDiff.diff', `${sheetName}.csv`, vscode.ViewColumn.One,
      { enableScripts: true, retainContextWhenHidden: true }
    );
    panel.title = `${sheetName}.csv`;
    panel.webview.html = renderDiffHtml(panel.webview);
    const id = ++this.diffSessionId;
    const leftLines = splitLines(leftText);
    const rightLines = splitLines(rightText);
    const rows = buildDiffRowsFromLines(leftLines, rightLines);
    this.diffSession?.messageDisposable?.dispose();
    this.diffSession = { panel, id, sheetName, first, second, leftCsvPath, rightCsvPath, originalLeftText: leftText, originalRightText: rightText, leftText, rightText, leftLines, rightLines, rows };
    panel.onDidDispose(() => {
      if (this.diffSession?.panel === panel) { this.diffSession = undefined; }
    });
    this.diffSession.messageDisposable = panel.webview.onDidReceiveMessage((message) => this.handleDiffMessage(message));
    await panel.webview.postMessage({
      type: 'render', sessionId: id, sheetName,
      leftName: path.basename(first.sourcePath),
      rightName: path.basename(second.sourcePath),
      rows,
      zoomPercent: this.context.globalState.get<number>('diffZoomPercent', 110)
    });
  }

  private async handleDiffMessage(message: { type: string; sessionId?: number; hunkId?: number; direction?: 'leftToRight' | 'rightToLeft'; anchorRatio?: number; zoomPercent?: number; name?: string; duration?: number; rows?: number; extra?: unknown }): Promise<void> {
    const session = this.diffSession;
    if (!session || message.sessionId !== session.id) { return; }
    if (message.type === 'perf') { return; }

    if (message.type === 'zoom' && typeof message.zoomPercent === 'number' && Number.isFinite(message.zoomPercent)) {
      const zoom = Math.max(75, Math.min(220, Math.round(message.zoomPercent / 5) * 5));
      await this.context.globalState.update('diffZoomPercent', zoom);
      return;
    }

    if (message.type === 'apply' && message.hunkId !== undefined && message.direction) {
      applyHunkToSession(session, message.hunkId, message.direction);
      session.lastAppliedHunkId = message.hunkId;
      session.lastAppliedAnchorRatio = Number.isFinite(message.anchorRatio) ? Math.min(1, Math.max(0, Number(message.anchorRatio))) : undefined;
      await session.panel.webview.postMessage({
        type: 'render', sessionId: session.id, sheetName: session.sheetName,
        leftName: path.basename(session.first.sourcePath),
        rightName: path.basename(session.second.sourcePath),
        rows: session.rows,
        zoomPercent: this.context.globalState.get<number>('diffZoomPercent', 110),
        focusHunkId: session.lastAppliedHunkId,
        focusAnchorRatio: session.lastAppliedAnchorRatio
      });
      return;
    }

    if (message.type === 'save') {
      try {
        await writeCsvTextToExcel(session.first, session.sheetName, session.leftText, this.suppressSourceRefresh, session.originalLeftText);
        await writeCsvTextToExcel(session.second, session.sheetName, session.rightText, this.suppressSourceRefresh, session.originalRightText);
        session.originalLeftText = session.leftText;
        session.originalRightText = session.rightText;
        session.first.csvBySheet.set(session.sheetName, session.leftCsvPath);
        session.second.csvBySheet.set(session.sheetName, session.rightCsvPath);
        await session.panel.webview.postMessage({ type: 'saveResult', ok: true });
        void vscode.window.showInformationMessage(`Saved ${session.sheetName} back to both Excel files.`);
      } catch (error) {
        const errMsg = error instanceof Error ? error.message : String(error);
        await session.panel.webview.postMessage({ type: 'saveResult', ok: false, error: errMsg });
        void vscode.window.showErrorMessage(`Failed to save: ${errMsg}`);
      }
    }
  }
}

async function readDroppedPaths(dataTransfer: vscode.DataTransfer): Promise<string[]> {
  const values: string[] = [];
  for (const mime of ['application/vnd.code.uri-list', 'text/uri-list', 'text/plain']) {
    const item = dataTransfer.get(mime);
    if (item) { values.push(String(await item.asString())); }
  }
  return values.flatMap(parsePathList).filter(Boolean);
}

function parsePathList(value: string): string[] {
  return value.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#')).map(normalizeInputPath).filter(Boolean);
}
