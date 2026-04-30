import * as fs from 'fs/promises';
import * as path from 'path';
import * as vscode from 'vscode';
import * as XLSX from 'xlsx';
import { ExcelState, Role, CsvOwner } from './types';
import { writeCsvTextWithWps } from './wpsWriter';

export const excelExtensions = new Set(['.xlsx', '.xlsm', '.xlsb', '.xls', '.xltx', '.xltm', '.xlt']);

export function isExcel(filePath: string): boolean {
  return excelExtensions.has(path.extname(filePath).toLowerCase());
}

export function normalizeInputPath(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) { return ''; }
  if (/^file:/i.test(trimmed)) { return vscode.Uri.parse(trimmed).fsPath; }
  return path.normalize(trimmed);
}

export async function readExcelSheets(filePath: string): Promise<ExcelState> {
  const workbook = XLSX.readFile(filePath, { bookSheets: true, cellFormula: true, cellDates: true, raw: true });
  return {
    sourcePath: filePath,
    sheets: workbook.SheetNames,
    csvBySheet: new Map(),
    pendingCsvBySheet: new Map()
  };
}

export async function createSheetCsv(
  excel: ExcelState, sheetName: string, role: Role,
  tempRoot: string, csvOwners: Map<string, CsvOwner>
): Promise<string> {
  const cached = excel.csvBySheet.get(sheetName);
  if (cached) { return cached; }

  let workbook = excel.workbook;
  if (!workbook) {
    workbook = XLSX.readFile(excel.sourcePath, { cellFormula: true, cellDates: true, raw: true, bookVBA: false });
    excel.workbook = workbook;
  }
  const sheet = workbook.Sheets[sheetName];
  if (!sheet) {
    throw new Error(`Sheet "${sheetName}" was not found in ${excel.sourcePath}.`);
  }

  const outputDir = path.join(tempRoot, `${role}-${safeName(path.basename(excel.sourcePath))}-${safeName(path.dirname(excel.sourcePath))}`);
  await fs.mkdir(outputDir, { recursive: true });
  const csvPath = path.join(outputDir, `${safeName(sheetName)}.csv`);
  const csv = sheetToCsv(sheet);
  await fs.writeFile(csvPath, csv, 'utf8');
  excel.csvBySheet.set(sheetName, csvPath);
  csvOwners.set(path.normalize(csvPath), { excel, sheetName, role });
  return csvPath;
}

export async function writeCsvTextToExcel(
  excel: ExcelState, sheetName: string, csvText: string,
  suppressRef: { value: boolean }, originalCsvText?: string
): Promise<void> {
  const workbook = excel.workbook ?? XLSX.readFile(excel.sourcePath, { cellFormula: true, cellDates: true, raw: true, bookVBA: false });
  excel.workbook = workbook;
  const sheet = workbook.Sheets[sheetName];
  if (!sheet) { throw new Error(`Sheet "${sheetName}" was not found in ${excel.sourcePath}.`); }
  const beforeText = originalCsvText ?? sheetToCsv(sheet);

  suppressRef.value = true;
  try {
    await writeCsvTextWithWps(excel.sourcePath, sheetName, beforeText, csvText);
    excel.workbook = undefined;
  } finally {
    setTimeout(() => { suppressRef.value = false; }, 1200);
  }
}

function sheetToCsv(sheet: XLSX.WorkSheet): string {
  const range = sheet['!ref'] ? XLSX.utils.decode_range(sheet['!ref']) : undefined;
  if (!range) { return ''; }
  const rows: string[] = [];
  const columns: string[] = [];
  for (let col = range.s.c; col <= range.e.c; col++) {
    columns.push(XLSX.utils.encode_col(col));
  }
  for (let row = range.s.r; row <= range.e.r; row++) {
    const values: string[] = [];
    const rowNo = row + 1;
    for (let col = 0; col < columns.length; col++) {
      const address = columns[col] + rowNo;
      const cell = sheet[address] as XLSX.CellObject | undefined;
      values.push(csvEscape(cellToRawText(cell)));
    }
    rows.push(values.join(','));
  }
  return rows.join('\n');
}

function cellToRawText(cell: XLSX.CellObject | undefined): string {
  if (!cell) { return ''; }
  if (cell.f) { return `=${cell.f}`; }
  if (cell.v === undefined || cell.v === null) { return ''; }
  if (cell.v instanceof Date) { return cell.v.toISOString(); }
  return String(cell.v);
}

function csvEscape(value: string): string {
  if (/[",\r\n]/.test(value)) { return `"${value.replace(/"/g, '""')}"`; }
  return value;
}

export function safeName(value: string): string {
  const sanitized = value.replace(/[<>:"/\\|?*\x00-\x1F]+/g, '_').replace(/\s+/g, ' ').trim();
  return sanitized.slice(0, 100) || 'unnamed';
}
