import * as cp from 'child_process';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import Papa from 'papaparse';
import { buildDiffRowsFromLines, splitLines } from './diffEngine';

interface CellValue {
  col: number;
  kind: 'blank' | 'formula' | 'number' | 'string';
  value: string | number;
}

type WpsOperation =
  | { type: 'delete'; row: number }
  | { type: 'insert'; row: number; cells: CellValue[] }
  | { type: 'update'; row: number; cells: CellValue[] };

interface WpsPlan {
  filePath: string;
  sheetName: string;
  maxColumns: number;
  progIds: string[];
  operations: WpsOperation[];
}

export async function writeCsvTextWithWps(filePath: string, sheetName: string, originalCsvText: string, targetCsvText: string): Promise<void> {
  const plan = buildWpsPlan(filePath, sheetName, originalCsvText, targetCsvText);
  if (plan.operations.length === 0) { return; }

  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'excel-text-diff-wps-'));
  const planPath = path.join(tempDir, 'plan.json');
  const scriptPath = path.join(tempDir, 'write-wps.ps1');
  await fs.writeFile(planPath, JSON.stringify(plan), 'utf8');
  await fs.writeFile(scriptPath, wpsComScript, 'utf8');

  try {
    await runPowerShell(scriptPath, planPath);
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
}

function buildWpsPlan(filePath: string, sheetName: string, originalCsvText: string, targetCsvText: string): WpsPlan {
  const originalLines = splitLines(originalCsvText);
  const targetLines = splitLines(targetCsvText);
  const originalRows = parseCsv(originalCsvText);
  const targetRows = parseCsv(targetCsvText);
  const diffRows = buildDiffRowsFromLines(originalLines, targetLines);
  const operations: WpsOperation[] = [];
  const maxColumns = Math.max(maxCols(originalRows), maxCols(targetRows), 1);
  let currentRow = 1;

  for (const row of diffRows) {
    if (row.kind === 'same') {
      currentRow++;
    } else if (row.kind === 'change') {
      const before = row.leftIndex === undefined ? [] : originalRows[row.leftIndex] ?? [];
      const after = row.rightIndex === undefined ? [] : targetRows[row.rightIndex] ?? [];
      const cells = changedCells(before, after, maxColumns);
      if (cells.length > 0) { operations.push({ type: 'update', row: currentRow, cells }); }
      currentRow++;
    } else if (row.kind === 'leftOnly') {
      operations.push({ type: 'delete', row: currentRow });
    } else if (row.kind === 'rightOnly') {
      const after = row.rightIndex === undefined ? [] : targetRows[row.rightIndex] ?? [];
      operations.push({ type: 'insert', row: currentRow, cells: rowCells(after, maxColumns) });
      currentRow++;
    }
  }

  return {
    filePath,
    sheetName,
    maxColumns,
    progIds: ['KET.Application', 'KET.Application.9', 'ET.Application', 'Excel.Application'],
    operations
  };
}

function parseCsv(text: string): string[][] {
  const parsed: Papa.ParseResult<string[]> = Papa.parse<string[]>(text, { delimiter: ',', skipEmptyLines: false });
  return parsed.data.filter((row: string[], index: number) => row.length > 1 || row[0] !== '' || index < parsed.data.length - 1 || text.endsWith(','));
}

function maxCols(rows: string[][]): number {
  return rows.reduce((max, row) => Math.max(max, row.length), 0);
}

function changedCells(before: string[], after: string[], maxColumns: number): CellValue[] {
  const cells: CellValue[] = [];
  for (let index = 0; index < maxColumns; index++) {
    if ((before[index] ?? '') !== (after[index] ?? '')) {
      cells.push(toCellValue(index + 1, after[index] ?? ''));
    }
  }
  return cells;
}

function rowCells(row: string[], maxColumns: number): CellValue[] {
  const cells: CellValue[] = [];
  for (let index = 0; index < maxColumns; index++) {
    cells.push(toCellValue(index + 1, row[index] ?? ''));
  }
  return cells;
}

function toCellValue(col: number, value: string): CellValue {
  if (value === '') { return { col, kind: 'blank', value: '' }; }
  if (value.startsWith('=')) { return { col, kind: 'formula', value }; }
  const dateSerial = isoDateToExcelSerial(value);
  if (dateSerial !== undefined) { return { col, kind: 'number', value: dateSerial }; }
  if (isSafeNumericValue(value)) { return { col, kind: 'number', value: Number(value) }; }
  return { col, kind: 'string', value };
}

function isoDateToExcelSerial(value: string): number | undefined {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(value)) { return undefined; }
  const time = Date.parse(value);
  if (!Number.isFinite(time)) { return undefined; }
  return time / 86400000 + 25569;
}

function isSafeNumericValue(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed === '' || !/^[+-]?(?:\d+|\d+\.\d+|\.\d+)(?:e[+-]?\d+)?$/i.test(trimmed)) { return false; }
  const unsigned = trimmed.replace(/^[+-]/, '');
  if (/^0\d/.test(unsigned)) { return false; }
  if (/^\d{12,}$/.test(unsigned)) { return false; }
  return Number.isFinite(Number(trimmed));
}

function runPowerShell(scriptPath: string, planPath: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = cp.spawn('powershell.exe', [
      '-NoProfile',
      '-ExecutionPolicy', 'Bypass',
      '-File', scriptPath,
      '-PlanPath', planPath
    ], { windowsHide: true });

    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    child.stdout.on('data', (chunk: Buffer) => stdout.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => stderr.push(chunk));
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) {
        resolve();
      } else {
        const output = Buffer.concat(stderr.length ? stderr : stdout).toString('utf8').trim();
        reject(new Error(output || `WPS automation exited with code ${code}.`));
      }
    });
  });
}

const wpsComScript = String.raw`
param([Parameter(Mandatory=$true)][string]$PlanPath)
$ErrorActionPreference = 'Stop'

function Release-ComObjectIfNeeded($Value) {
  if ($null -ne $Value -and [System.Runtime.InteropServices.Marshal]::IsComObject($Value)) {
    [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($Value)
  }
}

function Open-SpreadsheetApp($ProgIds) {
  foreach ($progId in @($ProgIds)) {
    try {
      $app = [System.Runtime.InteropServices.Marshal]::GetActiveObject([string]$progId)
      return @{ App = $app; Created = $false; ProgId = $progId }
    } catch {
    }
  }
  foreach ($progId in @($ProgIds)) {
    try {
      $app = New-Object -ComObject ([string]$progId)
      return @{ App = $app; Created = $true; ProgId = $progId }
    } catch {
    }
  }
  throw 'WPS Spreadsheet COM is not available. Expected KET.Application.'
}

function Find-Workbook($App, [string]$FullPath) {
  $count = [int]$App.Workbooks.Count
  for ($index = 1; $index -le $count; $index++) {
    $book = $App.Workbooks.Item($index)
    try {
      $bookPath = [System.IO.Path]::GetFullPath([string]$book.FullName)
      if ([string]::Equals($bookPath, $FullPath, [System.StringComparison]::OrdinalIgnoreCase)) {
        return $book
      }
    } catch {
    }
  }
  return $null
}

function Find-Worksheet($Workbook, [string]$SheetName) {
  $count = [int]$Workbook.Worksheets.Count
  for ($index = 1; $index -le $count; $index++) {
    $sheet = $Workbook.Worksheets.Item($index)
    if ([string]::Equals([string]$sheet.Name, $SheetName, [System.StringComparison]::Ordinal)) {
      return $sheet
    }
  }
  throw ('Sheet not found: ' + $SheetName)
}

function Set-CellValue($Cell, $Item) {
  $kind = [string]$Item.kind
  if ($kind -eq 'blank') {
    $Cell.ClearContents() | Out-Null
  } elseif ($kind -eq 'formula') {
    $Cell.Formula = [string]$Item.value
  } elseif ($kind -eq 'number') {
    $Cell.Value2 = [double]$Item.value
  } else {
    $Cell.Value2 = [string]$Item.value
  }
}

function Cell-ToValue($Item) {
  $kind = [string]$Item.kind
  if ($kind -eq 'blank') { return $null }
  if ($kind -eq 'number') { return [double]$Item.value }
  return [string]$Item.value
}

function Apply-Cells($Worksheet, [int]$Row, $Cells) {
  $items = @($Cells | Sort-Object { [int]$_.col })
  $index = 0
  while ($index -lt $items.Count) {
    $start = $items[$index]
    if ([string]$start.kind -eq 'formula') {
      Set-CellValue ($Worksheet.Cells.Item($Row, [int]$start.col)) $start
      $index++
      continue
    }

    $end = $index
    while (
      $end + 1 -lt $items.Count -and
      [string]$items[$end + 1].kind -ne 'formula' -and
      [int]$items[$end + 1].col -eq ([int]$items[$end].col + 1)
    ) {
      $end++
    }

    $count = $end - $index + 1
    if ($count -eq 1) {
      Set-CellValue ($Worksheet.Cells.Item($Row, [int]$start.col)) $start
    } else {
      $values = New-Object 'object[,]' (1, $count)
      for ($offset = 0; $offset -lt $count; $offset++) {
        $values[0, $offset] = Cell-ToValue $items[$index + $offset]
      }
      $range = $Worksheet.Range($Worksheet.Cells.Item($Row, [int]$start.col), $Worksheet.Cells.Item($Row, [int]$items[$end].col))
      $range.Value2 = $values
    }
    $index = $end + 1
  }
}

$json = [System.IO.File]::ReadAllText($PlanPath, [System.Text.UTF8Encoding]::new($false, $true))
$plan = $json | ConvertFrom-Json
$targetPath = [System.IO.Path]::GetFullPath([string]$plan.filePath)
$appInfo = Open-SpreadsheetApp $plan.progIds
$app = $appInfo.App
$createdApp = [bool]$appInfo.Created
$openedBook = $false
$oldAlerts = $null
$oldScreenUpdating = $null
$workbook = $null
$worksheet = $null

try {
  try { $oldAlerts = $app.DisplayAlerts; $app.DisplayAlerts = $false } catch {}
  try { $oldScreenUpdating = $app.ScreenUpdating; $app.ScreenUpdating = $false } catch {}

  $workbook = Find-Workbook $app $targetPath
  if ($null -eq $workbook) {
    $workbook = $app.Workbooks.Open($targetPath)
    $openedBook = $true
  }
  $worksheet = Find-Worksheet $workbook ([string]$plan.sheetName)

  foreach ($op in @($plan.operations)) {
    $row = [int]$op.row
    if ([string]$op.type -eq 'delete') {
      $worksheet.Rows.Item($row).Delete() | Out-Null
    } elseif ([string]$op.type -eq 'insert') {
      $worksheet.Rows.Item($row).Insert() | Out-Null
      if ([int]$plan.maxColumns -gt 0) {
        $worksheet.Range($worksheet.Cells.Item($row, 1), $worksheet.Cells.Item($row, [int]$plan.maxColumns)).ClearContents() | Out-Null
      }
      Apply-Cells $worksheet $row $op.cells
    } elseif ([string]$op.type -eq 'update') {
      Apply-Cells $worksheet $row $op.cells
    }
  }

  $workbook.Save()
} finally {
  try { if ($null -ne $oldScreenUpdating) { $app.ScreenUpdating = $oldScreenUpdating } } catch {}
  try { if ($null -ne $oldAlerts) { $app.DisplayAlerts = $oldAlerts } } catch {}
  if ($openedBook -and $null -ne $workbook) {
    try { $workbook.Close($false) } catch {}
  }
  if ($createdApp -and $null -ne $app) {
    try { $app.Quit() } catch {}
  }
  Release-ComObjectIfNeeded $worksheet
  Release-ComObjectIfNeeded $workbook
  Release-ComObjectIfNeeded $app
  [System.GC]::Collect()
  [System.GC]::WaitForPendingFinalizers()
}
`;
