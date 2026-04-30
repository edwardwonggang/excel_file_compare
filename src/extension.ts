import * as fs from 'fs/promises';
import * as path from 'path';
import * as vscode from 'vscode';
import { SheetNode, DropNode } from './types';
import { CompareTreeProvider } from './treeProvider';

let log: vscode.OutputChannel | undefined;
let logFilePath: string | undefined;

export function activate(context: vscode.ExtensionContext): void {
  const output = vscode.window.createOutputChannel('Excel Text Diff');
  log = output;
  logFilePath = path.join(context.globalStorageUri.fsPath, 'excel-text-diff.log');
  void fs.mkdir(context.globalStorageUri.fsPath, { recursive: true });
  output.appendLine('Excel Text Diff activated.');

  const provider = new CompareTreeProvider(context);
  const tree = vscode.window.createTreeView('excelTextDiff.panel', {
    treeDataProvider: provider,
    dragAndDropController: provider,
    showCollapseAll: true
  });

  context.subscriptions.push(
    output,
    tree,
    provider,
    vscode.commands.registerCommand('excelTextDiff.selectFirst', () => provider.pickFile('first')),
    vscode.commands.registerCommand('excelTextDiff.selectSecond', () => provider.pickFile('second')),
    vscode.commands.registerCommand('excelTextDiff.clear', () => provider.clearAll()),
    vscode.commands.registerCommand('excelTextDiff.compareSheet', (node: SheetNode) => provider.compareSheet(node.sheetName)),
    vscode.commands.registerCommand('excelTextDiff.selectSlot', (node: DropNode) => provider.pickFile(node.role)),
    vscode.workspace.onDidSaveTextDocument((document) => provider.handleCsvSave(document))
  );
}

export function deactivate(): Thenable<void> | undefined {
  return undefined;
}
