import zlib from 'node:zlib';

const ZSTD_MAGIC_0 = 0x28;
const ZSTD_MAGIC_1 = 0xb5;
const ZSTD_MAGIC_2 = 0x2f;
const ZSTD_MAGIC_3 = 0xfd;

const MAX_FRAME_LOOKAHEAD = 16;
const DEFAULT_MAX_OUTPUT_BYTES = 128 * 1024 * 1024;

export interface ZstdMultiFrameResult {
  text: string;
  frameCount: number;
  truncated: boolean;
}

/**
 * Decompresses concatenated multi-frame Zstd payloads (such as DSH session.v4.jsonl.zstd).
 * Protects memory by capping both input and cumulative output bytes (anti-zip-bomb),
 * and bounds per-frame magic lookahead steps to avoid quadratic blowup.
 */
export function decompressZstdMultiFrame(
  buf: Buffer,
  maxInputBytes = 32 * 1024 * 1024,
  maxOutputBytes = DEFAULT_MAX_OUTPUT_BYTES,
): ZstdMultiFrameResult {
  let truncated = buf.length > maxInputBytes;
  const workBuf = truncated ? buf.subarray(0, maxInputBytes) : buf;

  if (workBuf.length < 4 || maxOutputBytes <= 0) {
    return { text: '', frameCount: 0, truncated };
  }

  const starts: number[] = [];
  for (let i = 0; i <= workBuf.length - 4; i++) {
    if (
      workBuf[i] === ZSTD_MAGIC_0 &&
      workBuf[i + 1] === ZSTD_MAGIC_1 &&
      workBuf[i + 2] === ZSTD_MAGIC_2 &&
      workBuf[i + 3] === ZSTD_MAGIC_3
    ) {
      starts.push(i);
    }
  }

  if (starts.length === 0) {
    return { text: '', frameCount: 0, truncated };
  }

  const chunks: Buffer[] = [];
  let totalOutputBytes = 0;
  let frameCount = 0;
  let idx = 0;

  while (idx < starts.length) {
    const remainingOutput = maxOutputBytes - totalOutputBytes;
    if (remainingOutput <= 0) {
      truncated = true;
      break;
    }

    const startOffset = starts[idx];
    const maxJ = Math.min(starts.length, idx + MAX_FRAME_LOOKAHEAD);
    let matched = false;
    let outputExceeded = false;

    for (let j = idx + 1; j <= maxJ; j++) {
      const endOffset = j < starts.length ? starts[j] : workBuf.length;
      if (endOffset <= startOffset) continue;
      try {
        const decompressed = zlib.zstdDecompressSync(workBuf.subarray(startOffset, endOffset), {
          maxOutputLength: remainingOutput,
        });
        chunks.push(decompressed);
        totalOutputBytes += decompressed.length;
        frameCount += 1;
        idx = j;
        matched = true;
        break;
      } catch (err) {
        const code = (err as NodeJS.ErrnoException)?.code;
        if (code === 'ERR_BUFFER_TOO_LARGE' || code === 'ERR_ZSTD_MAX_OUTPUT_LENGTH') {
          outputExceeded = true;
          break;
        }
        // Either magic collision inside payload or truncated trailing frame
      }
    }

    if (outputExceeded) {
      truncated = true;
      break;
    }

    if (!matched) {
      idx += 1;
    }
  }

  const text = chunks.length > 0 ? Buffer.concat(chunks).toString('utf8') : '';
  return { text, frameCount, truncated };
}
