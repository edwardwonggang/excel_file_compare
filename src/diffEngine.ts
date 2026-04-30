import { DiffRow, LineOp, DiffSession } from './types';

export function buildDiffRows(leftText: string, rightText: string): DiffRow[] {
  return buildDiffRowsFromLines(splitLines(leftText), splitLines(rightText));
}

export function buildDiffRowsFromLines(leftLines: string[], rightLines: string[]): DiffRow[] {
  const ops = diffLineOps(leftLines, rightLines);
  const rows: DiffRow[] = [];
  let hunkId = 0;
  for (let index = 0; index < ops.length; index++) {
    const op = ops[index];
    const same = op.kind === 'same';
    const currentHunk = same ? undefined : hunkId++;
    rows.push({
      id: index,
      hunkId: currentHunk,
      kind: op.kind,
      leftIndex: op.leftIndex,
      rightIndex: op.rightIndex,
      leftNo: op.leftIndex === undefined ? '' : op.leftIndex + 1,
      rightNo: op.rightIndex === undefined ? '' : op.rightIndex + 1,
      left: op.leftIndex === undefined ? '' : leftLines[op.leftIndex],
      right: op.rightIndex === undefined ? '' : rightLines[op.rightIndex]
    });
  }
  return rows;
}

export function applyHunkToSession(session: DiffSession, hunkId: number, direction: 'leftToRight' | 'rightToLeft'): void {
  const row = session.rows.find((entry) => entry.hunkId === hunkId);
  if (!row) { return; }
  if (direction === 'leftToRight') {
    if (row.leftIndex === undefined) {
      if (row.rightIndex !== undefined) { session.rightLines.splice(row.rightIndex, 1); }
    } else if (row.rightIndex === undefined) {
      session.rightLines.splice(findInsertIndex(session.rows, row.id, 'right'), 0, session.leftLines[row.leftIndex]);
    } else {
      session.rightLines[row.rightIndex] = session.leftLines[row.leftIndex];
    }
  } else {
    if (row.rightIndex === undefined) {
      if (row.leftIndex !== undefined) { session.leftLines.splice(row.leftIndex, 1); }
    } else if (row.leftIndex === undefined) {
      session.leftLines.splice(findInsertIndex(session.rows, row.id, 'left'), 0, session.rightLines[row.rightIndex]);
    } else {
      session.leftLines[row.leftIndex] = session.rightLines[row.rightIndex];
    }
  }
  session.leftText = session.leftLines.join('\n');
  session.rightText = session.rightLines.join('\n');
  session.rows = buildDiffRowsFromLines(session.leftLines, session.rightLines);
}

export function splitLines(text: string): string[] {
  return text === '' ? [] : text.split(/\r?\n/);
}

function diffLineOps(left: string[], right: string[]): LineOp[] {
  const ops: LineOp[] = [];
  let i = 0, j = 0;
  const lookahead = 120;
  const leftIndex = buildLineIndex(left);
  const rightIndex = buildLineIndex(right);
  while (i < left.length && j < right.length) {
    if (left[i] === right[j]) {
      ops.push({ kind: 'same', leftIndex: i++, rightIndex: j++ });
      continue;
    }
    const nextRight = findWithin(rightIndex, left[i], j + 1, lookahead);
    const nextLeft = findWithin(leftIndex, right[j], i + 1, lookahead);
    if (nextRight !== -1 && (nextLeft === -1 || nextRight - j <= nextLeft - i)) {
      while (j < nextRight) { ops.push({ kind: 'rightOnly', rightIndex: j++ }); }
    } else if (nextLeft !== -1) {
      while (i < nextLeft) { ops.push({ kind: 'leftOnly', leftIndex: i++ }); }
    } else {
      ops.push({ kind: 'leftOnly', leftIndex: i++ });
      ops.push({ kind: 'rightOnly', rightIndex: j++ });
    }
  }
  while (i < left.length) { ops.push({ kind: 'leftOnly', leftIndex: i++ }); }
  while (j < right.length) { ops.push({ kind: 'rightOnly', rightIndex: j++ }); }
  return pairAdjacentChanges(ops);
}

function buildLineIndex(lines: string[]): Map<string, { positions: number[]; cursor: number }> {
  const index = new Map<string, { positions: number[]; cursor: number }>();
  for (let i = 0; i < lines.length; i++) {
    const entry = index.get(lines[i]);
    if (entry) { entry.positions.push(i); }
    else { index.set(lines[i], { positions: [i], cursor: 0 }); }
  }
  return index;
}

function findWithin(index: Map<string, { positions: number[]; cursor: number }>, target: string, start: number, maxDistance: number): number {
  const entry = index.get(target);
  if (!entry) { return -1; }
  const positions = entry.positions;
  while (entry.cursor < positions.length && positions[entry.cursor] < start) { entry.cursor++; }
  const found = positions[entry.cursor];
  return found !== undefined && found < start + maxDistance ? found : -1;
}

function pairAdjacentChanges(ops: LineOp[]): LineOp[] {
  const paired: LineOp[] = [];
  for (let index = 0; index < ops.length; index++) {
    const current = ops[index];
    const next = ops[index + 1];
    if (current.kind === 'leftOnly' && next?.kind === 'rightOnly') {
      paired.push({ kind: 'change', leftIndex: current.leftIndex, rightIndex: next.rightIndex });
      index++;
    } else if (current.kind === 'rightOnly' && next?.kind === 'leftOnly') {
      paired.push({ kind: 'change', leftIndex: next.leftIndex, rightIndex: current.rightIndex });
      index++;
    } else {
      paired.push(current);
    }
  }
  return paired;
}

function findInsertIndex(rows: DiffRow[], rowId: number, side: 'left' | 'right'): number {
  for (let index = rowId + 1; index < rows.length; index++) {
    const candidate = side === 'left' ? rows[index].leftIndex : rows[index].rightIndex;
    if (candidate !== undefined) { return candidate; }
  }
  for (let index = rowId - 1; index >= 0; index--) {
    const candidate = side === 'left' ? rows[index].leftIndex : rows[index].rightIndex;
    if (candidate !== undefined) { return candidate + 1; }
  }
  return 0;
}
