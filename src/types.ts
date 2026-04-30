import * as vscode from 'vscode';

export type Role = 'first' | 'second';
export type Node = DropNode | FilePathNode | ExcelNode | SheetNode | MessageNode;

export interface ExcelState {
  sourcePath: string;
  workbook?: import('xlsx').WorkBook;
  sheets: string[];
  csvBySheet: Map<string, string>;
  pendingCsvBySheet: Map<string, Promise<string>>;
}

export interface CsvOwner {
  excel: ExcelState;
  sheetName: string;
  role: Role;
}

export interface DiffSession {
  panel: vscode.WebviewPanel;
  id: number;
  messageDisposable?: vscode.Disposable;
  sheetName: string;
  first: ExcelState;
  second: ExcelState;
  leftCsvPath: string;
  rightCsvPath: string;
  originalLeftText: string;
  originalRightText: string;
  leftText: string;
  rightText: string;
  leftLines: string[];
  rightLines: string[];
  rows: DiffRow[];
  lastAppliedHunkId?: number;
  lastAppliedAnchorRatio?: number;
}

export interface State {
  firstPath?: string;
  secondPath?: string;
  firstExcel?: ExcelState;
  secondExcel?: ExcelState;
  status: string;
}

export interface DiffRow {
  id: number;
  hunkId?: number;
  kind: 'same' | 'change' | 'leftOnly' | 'rightOnly';
  leftIndex?: number;
  rightIndex?: number;
  leftNo: number | '';
  rightNo: number | '';
  left: string;
  right: string;
}

export interface LineOp {
  kind: 'same' | 'change' | 'leftOnly' | 'rightOnly';
  leftIndex?: number;
  rightIndex?: number;
}

export class DropNode {
  readonly kind = 'drop';
  constructor(readonly role: Role, readonly filePath?: string) {}
  get label(): string {
    return this.role === 'first' ? 'Drop zone: First file' : 'Drop zone: Second file';
  }
}

export class FilePathNode {
  readonly kind = 'filePath';
  constructor(readonly label: string, readonly description: string, readonly icon: string, readonly color: string) {}
  get tooltip(): string {
    return `${this.label}: ${this.description}`;
  }
}

export class ExcelNode {
  readonly kind = 'excel';
  constructor(readonly role: Role, readonly label: string, readonly excel: ExcelState) {}
}

export class SheetNode {
  readonly kind = 'sheet';
  constructor(readonly role: Role, readonly sheetName: string) {}
}

export class MessageNode {
  readonly kind = 'message';
  constructor(readonly message: string, readonly icon: string, readonly color: string) {}
}
