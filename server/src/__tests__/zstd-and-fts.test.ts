import zlib from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { resolveRealHome } from '../config/paths.js';
import {
  buildFtsMatchQuery,
  denormalizeSnippet,
  FTS_MARK_CLOSE,
  FTS_MARK_OPEN,
  normalizeForFts,
  renderSafeSnippetHtml,
} from '../db/fts.js';
import { cleanAntigravityUserText } from '../parsers/antigravity.js';
import { extractShellCommands } from '../parsers/extractors.js';
import { decompressZstdMultiFrame } from '../parsers/zstd.js';
import { KeyedMutex, sanitizeArgList } from '../utils/security.js';

describe('Zstd multi-frame decompression', () => {
  it('decompresses 3 concatenated zstd frames byte-for-byte without truncation', () => {
    const part1 = '{"type":"session","id":"s1","cwd":"/tmp/p"}\n';
    const part2 = '{"type":"user/message","text":"会话考古 缓存优化"}\n';
    const part3 = '{"type":"assistant/message","text":"done with Fastify"}\n';

    const combined = Buffer.concat([
      zlib.zstdCompressSync(Buffer.from(part1, 'utf8')),
      zlib.zstdCompressSync(Buffer.from(part2, 'utf8')),
      zlib.zstdCompressSync(Buffer.from(part3, 'utf8')),
    ]);

    const res = decompressZstdMultiFrame(combined);
    expect(res.truncated).toBe(false);
    expect(res.frameCount).toBe(3);
    expect(res.text).toBe(part1 + part2 + part3);
  });

  it('recovers when payload contains an accidental zstd magic byte sequence', () => {
    // Uncompressible raw payload containing the 4 magic bytes 28 b5 2f fd
    const magic = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);
    const payload = Buffer.concat([
      Buffer.from('{"prefix":"before-', 'utf8'),
      magic,
      Buffer.from('-after"}\n', 'utf8'),
    ]);
    // Level 1 or stored block can embed magic bytes; also test normal multi-frame with trailing frame
    const frame1 = zlib.zstdCompressSync(payload, {
      params: { [zlib.constants.ZSTD_c_compressionLevel]: -5 },
    });
    const frame2 = zlib.zstdCompressSync(Buffer.from('{"tail":true}\n', 'utf8'));
    const combined = Buffer.concat([frame1, frame2]);

    const res = decompressZstdMultiFrame(combined);
    expect(res.truncated).toBe(false);
    expect(res.text).toContain('"prefix":"before-');
    expect(res.text).toContain('{"tail":true}');
  });

  it('guards against files larger than maxInputBytes without OOM', () => {
    const frame1 = zlib.zstdCompressSync(Buffer.from('frame-one-line\n', 'utf8'));
    const frame2 = zlib.zstdCompressSync(Buffer.from('frame-two-line\n'.repeat(200), 'utf8'));
    const combined = Buffer.concat([frame1, frame2]);

    const res = decompressZstdMultiFrame(combined, frame1.length + 5);
    expect(res.truncated).toBe(true);
    expect(res.frameCount).toBeGreaterThanOrEqual(1);
    expect(res.text).toContain('frame-one-line');
  });

  it('aborts and marks truncated when decompressed output exceeds maxOutputBytes (anti-zip-bomb)', () => {
    const bigZeros = Buffer.alloc(200 * 1024, 0x41);
    const compressed = zlib.zstdCompressSync(bigZeros);
    expect(compressed.length).toBeLessThan(1024);

    const res = decompressZstdMultiFrame(compressed, 32 * 1024 * 1024, 4096);
    expect(res.truncated).toBe(true);
    expect(res.text.length).toBeLessThanOrEqual(4096);
  });
});

describe('P2 command unwrapping, XML stripping & URI/auth arg sanitization', () => {
  it('unwraps double-JSON-quoted shell commands into clean executable commands', () => {
    const cmds = extractShellCommands([
      {
        index: 1,
        kind: 'assistant',
        timestamp: 1000,
        toolCalls: [
          {
            callId: 'c1',
            name: 'run_command',
            args: {
              CommandLine: '"ls -lt /tmp && echo \\"--- Versions ---\\""',
            },
            status: 'completed',
            exitCode: 0,
          },
        ],
      },
    ]);
    expect(cmds).toHaveLength(1);
    expect(cmds[0].command).toBe('ls -lt /tmp && echo "--- Versions ---"');
  });

  it('strips Antigravity system XML envelopes from title and preview text', () => {
    const raw = `<USER_REQUEST>
帮我排查 Redis 缓存雪崩
<paseo-message kind="agent-message" message-id="1"/>
</USER_REQUEST>
<ADDITIONAL_METADATA>
The current local time is: 2026-12-26
</ADDITIONAL_METADATA>
<SYSTEM_MESSAGE>
[agy-fast startup snapshot] Workspace: /Users/liuxi/ai
</SYSTEM_MESSAGE>
<USER_SETTINGS_CHANGE>model changed</USER_SETTINGS_CHANGE>`;
    expect(cleanAntigravityUserText(raw)).toBe('帮我排查 Redis 缓存雪崩');
  });

  it('sanitizes generic URIs, Basic auth headers, and KEY=VALUE args', () => {
    const out = sanitizeArgList([
      'postgres://admin:superpass@db.local:5432/prod?token=abc123',
      'Basic dXNlcjpzZWNyZXQ=',
      'DB_PASSWORD=my_secret_pw',
      'NORMAL_FLAG=ok',
    ]);
    expect(out[0]).not.toContain('superpass');
    expect(out[0]).not.toContain('abc123');
    expect(out[1]).toBe('Basic ***');
    expect(out[2]).toBe('DB_PASSWORD=***');
    expect(out[3]).toBe('NORMAL_FLAG=ok');
  });
});

describe('CJK-aware FTS5 normalization & XSS safety', () => {
  it('normalizes mixed CJK and ASCII text while keeping identifiers intact', () => {
    const norm = normalizeForFts('会话考古 Fastify withFileLock 国密SM3');
    expect(norm).toContain('会 话 考 古');
    expect(norm).toContain('Fastify');
    expect(norm).toContain('withFileLock');
    expect(norm).toContain('国 密 SM3');
  });

  it('builds exact phrase queries for 1..4 char CJK terms and prefix queries for ASCII', () => {
    expect(buildFtsMatchQuery('锁')).toBe('"锁"');
    expect(buildFtsMatchQuery('缓存')).toBe('"缓 存"');
    expect(buildFtsMatchQuery('国密')).toBe('"国 密"');
    expect(buildFtsMatchQuery('会话考古')).toBe('"会 话 考 古"');
    expect(buildFtsMatchQuery('withFileLock')).toBe('"withFileLock"*');
    expect(buildFtsMatchQuery('缓存 Fastify')).toBe('"缓 存" AND "Fastify"*');
  });

  it('denormalizes CJK spacing across mark boundaries and escapes XSS HTML', () => {
    const raw = `测试 <script>alert("xss")</script> ${FTS_MARK_OPEN}会 话 考 古${FTS_MARK_CLOSE} 与 Fastify`;
    const html = renderSafeSnippetHtml(raw);
    expect(html).toBe(
      '测试 &lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt; <mark>会话考古</mark>与 Fastify',
    );
    expect(denormalizeSnippet('缓 <mark>存 命</mark> 中 率')).toBe('缓<mark>存命</mark>中率');
  });
});

describe('resolveRealHome & KeyedMutex', () => {
  it('restores real home from Paseo Antigravity profile path and honors AGENT_OPS_HOME', () => {
    const profileHome =
      '/Users/alice/.paseo/plugin-data/antigravity-accounts/profiles/aa12ac5a0/home';
    expect(resolveRealHome({}, profileHome)).toBe('/Users/alice');
    expect(resolveRealHome({ AGENT_OPS_HOME: '/tmp/custom-home' }, profileHome)).toBe(
      '/tmp/custom-home',
    );
  });

  it('serializes concurrent operations per key and cleans up safely after errors', async () => {
    const mutex = new KeyedMutex();
    const order: string[] = [];

    const p1 = mutex
      .run('k1', async () => {
        order.push('start-1');
        await new Promise((r) => setTimeout(r, 15));
        order.push('fail-1');
        throw new Error('expected-failure');
      })
      .catch((e: Error) => e.message);

    const p2 = mutex.run('k1', async () => {
      order.push('start-2');
      order.push('done-2');
      return 'ok-2';
    });

    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1).toBe('expected-failure');
    expect(r2).toBe('ok-2');
    expect(order).toEqual(['start-1', 'fail-1', 'start-2', 'done-2']);
  });
});
