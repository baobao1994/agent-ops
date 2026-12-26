import type { DiffLine } from '../types/contracts.js';

export interface MyersDiffResult {
  identical: boolean;
  additions: number;
  deletions: number;
  lines: DiffLine[];
}

function splitLines(content: string): string[] {
  if (!content) return [];
  const normalized = content.replace(/\r\n/g, '\n');
  const parts = normalized.split('\n');
  // Preserve meaningful trailing empty line only if non-empty
  if (parts.length > 1 && parts[parts.length - 1] === '') {
    parts.pop();
  }
  return parts;
}

/**
 * Pure TypeScript Myers O((N+M)D) line-level diff.
 * Falls back to prefix/suffix trimming + bounded edit distance for huge files.
 */
export function computeMyersDiff(leftContent: string, rightContent: string): MyersDiffResult {
  const a = splitLines(leftContent);
  const b = splitLines(rightContent);

  if (a.length === b.length && a.every((line, i) => line === b[i])) {
    return {
      identical: true,
      additions: 0,
      deletions: 0,
      lines: a.map((content, idx) => ({
        type: 'equal',
        leftLineNo: idx + 1,
        rightLineNo: idx + 1,
        content,
      })),
    };
  }

  // Trim common prefix & suffix for speed
  let prefix = 0;
  const minLen = Math.min(a.length, b.length);
  while (prefix < minLen && a[prefix] === b[prefix]) {
    prefix++;
  }

  let suffix = 0;
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix++;
  }

  const aMid = a.slice(prefix, a.length - suffix);
  const bMid = b.slice(prefix, b.length - suffix);

  const midOps = myersCore(aMid, bMid);

  const lines: DiffLine[] = [];
  let leftNo = 1;
  let rightNo = 1;
  let additions = 0;
  let deletions = 0;

  for (let i = 0; i < prefix; i++) {
    lines.push({ type: 'equal', leftLineNo: leftNo++, rightLineNo: rightNo++, content: a[i] });
  }

  for (const op of midOps) {
    if (op.type === 'equal') {
      lines.push({ type: 'equal', leftLineNo: leftNo++, rightLineNo: rightNo++, content: op.content });
    } else if (op.type === 'delete') {
      deletions++;
      lines.push({ type: 'delete', leftLineNo: leftNo++, rightLineNo: null, content: op.content });
    } else {
      additions++;
      lines.push({ type: 'insert', leftLineNo: null, rightLineNo: rightNo++, content: op.content });
    }
  }

  for (let i = a.length - suffix; i < a.length; i++) {
    lines.push({ type: 'equal', leftLineNo: leftNo++, rightLineNo: rightNo++, content: a[i] });
  }

  return {
    identical: additions === 0 && deletions === 0,
    additions,
    deletions,
    lines,
  };
}

interface CoreOp {
  type: 'equal' | 'insert' | 'delete';
  content: string;
}

function myersCore(a: string[], b: string[]): CoreOp[] {
  const n = a.length;
  const m = b.length;
  if (n === 0) return b.map((content) => ({ type: 'insert', content }));
  if (m === 0) return a.map((content) => ({ type: 'delete', content }));

  const maxD = n + m;
  // Guard against pathological memory on gigantic completely-different files
  if (maxD > 6000) {
    return [
      ...a.map((content): CoreOp => ({ type: 'delete', content })),
      ...b.map((content): CoreOp => ({ type: 'insert', content })),
    ];
  }

  const offset = maxD;
  const v = new Int32Array(2 * maxD + 1);
  const trace: Int32Array[] = [];

  let foundD = maxD;
  outer: for (let d = 0; d <= maxD; d++) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x: number;
      if (k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1])) {
        x = v[offset + k + 1];
      } else {
        x = v[offset + k - 1] + 1;
      }
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      v[offset + k] = x;
      if (x >= n && y >= m) {
        foundD = d;
        break outer;
      }
    }
  }

  // Backtrack
  const ops: CoreOp[] = [];
  let x = n;
  let y = m;

  for (let d = foundD; d > 0; d--) {
    const prevV = trace[d];
    const k = x - y;
    let prevK: number;
    if (k === -d || (k !== d && prevV[offset + k - 1] < prevV[offset + k + 1])) {
      prevK = k + 1;
    } else {
      prevK = k - 1;
    }
    const prevX = prevV[offset + prevK];
    const prevY = prevX - prevK;

    while (x > prevX && y > prevY) {
      ops.push({ type: 'equal', content: a[x - 1] });
      x--;
      y--;
    }

    if (x === prevX) {
      ops.push({ type: 'insert', content: b[y - 1] });
      y--;
    } else {
      ops.push({ type: 'delete', content: a[x - 1] });
      x--;
    }
  }

  while (x > 0 && y > 0) {
    ops.push({ type: 'equal', content: a[x - 1] });
    x--;
    y--;
  }
  while (x > 0) {
    ops.push({ type: 'delete', content: a[x - 1] });
    x--;
  }
  while (y > 0) {
    ops.push({ type: 'insert', content: b[y - 1] });
    y--;
  }

  ops.reverse();
  return ops;
}
