import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { VaultCard } from '../types/contracts.js';
import { serializeFrontmatter } from '../utils/frontmatter.js';
import { AppError } from '../utils/security.js';

interface VaultCardRow {
  id: string;
  title: string;
  tags_json: string;
  source_session_id: string | null;
  markdown: string;
  commands_json: string;
  files_json: string;
  created_at: number;
  updated_at: number;
}

export interface CreateVaultCardInput {
  title: string;
  tags?: string[];
  sourceSessionId?: string | null;
  markdown: string;
  commands?: string[];
  files?: string[];
}

export interface UpdateVaultCardInput {
  title?: string;
  tags?: string[];
  sourceSessionId?: string | null;
  markdown?: string;
  commands?: string[];
  files?: string[];
}

function parseJsonStringArray(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.map((v) => String(v));
  } catch {
    return [];
  }
}

function rowToCard(row: VaultCardRow): VaultCard {
  return {
    id: row.id,
    title: row.title,
    tags: parseJsonStringArray(row.tags_json),
    sourceSessionId: row.source_session_id,
    markdown: row.markdown,
    commands: parseJsonStringArray(row.commands_json),
    files: parseJsonStringArray(row.files_json),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

function normalizeStringList(items: string[] | undefined): string[] {
  if (!items) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of items) {
    const trimmed = raw.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

function slugifyTitle(title: string): string {
  const slug = title
    .toLowerCase()
    .trim()
    .replace(/[^\p{L}\p{N}-]+/gu, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 64);
  return slug || 'knowledge-card';
}

export class VaultService {
  constructor(private readonly db: DatabaseSync) {}

  listCards(params?: { q?: string; tag?: string }): VaultCard[] {
    const rows = this.db
      .prepare(
        `SELECT id, title, tags_json, source_session_id, markdown,
                commands_json, files_json, created_at, updated_at
         FROM vault_cards
         ORDER BY updated_at DESC`,
      )
      .all() as unknown as VaultCardRow[];

    let cards = rows.map(rowToCard);
    const tagFilter = params?.tag?.trim();
    if (tagFilter) {
      cards = cards.filter((c) => c.tags.includes(tagFilter));
    }

    const q = params?.q?.trim().toLowerCase();
    if (q) {
      cards = cards.filter(
        (c) =>
          c.title.toLowerCase().includes(q) ||
          c.markdown.toLowerCase().includes(q) ||
          c.tags.some((t) => t.toLowerCase().includes(q)),
      );
    }

    return cards;
  }

  getCard(id: string): VaultCard {
    const row = this.db
      .prepare(
        `SELECT id, title, tags_json, source_session_id, markdown,
                commands_json, files_json, created_at, updated_at
         FROM vault_cards
         WHERE id = ?`,
      )
      .get(id) as unknown as VaultCardRow | undefined;

    if (!row) {
      throw new AppError(404, 'NOT_FOUND', `Vault card "${id}" not found.`);
    }
    return rowToCard(row);
  }

  createCard(input: CreateVaultCardInput): VaultCard {
    const id = `vc_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    const now = Date.now();
    const title = input.title.trim();
    const tags = normalizeStringList(input.tags);
    const commands = normalizeStringList(input.commands);
    const files = normalizeStringList(input.files);
    const sourceSessionId = input.sourceSessionId?.trim() || null;

    this.db
      .prepare(
        `INSERT INTO vault_cards (
          id, title, tags_json, source_session_id, markdown,
          commands_json, files_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        title,
        JSON.stringify(tags),
        sourceSessionId,
        input.markdown,
        JSON.stringify(commands),
        JSON.stringify(files),
        now,
        now,
      );

    return {
      id,
      title,
      tags,
      sourceSessionId,
      markdown: input.markdown,
      commands,
      files,
      createdAt: now,
      updatedAt: now,
    };
  }

  updateCard(id: string, input: UpdateVaultCardInput): VaultCard {
    const existing = this.getCard(id);
    const now = Date.now();

    const title = input.title !== undefined ? input.title.trim() : existing.title;
    const tags = input.tags !== undefined ? normalizeStringList(input.tags) : existing.tags;
    const sourceSessionId =
      input.sourceSessionId !== undefined
        ? input.sourceSessionId?.trim() || null
        : existing.sourceSessionId;
    const markdown = input.markdown !== undefined ? input.markdown : existing.markdown;
    const commands =
      input.commands !== undefined ? normalizeStringList(input.commands) : existing.commands;
    const files = input.files !== undefined ? normalizeStringList(input.files) : existing.files;

    this.db
      .prepare(
        `UPDATE vault_cards
         SET title = ?, tags_json = ?, source_session_id = ?, markdown = ?,
             commands_json = ?, files_json = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        title,
        JSON.stringify(tags),
        sourceSessionId,
        markdown,
        JSON.stringify(commands),
        JSON.stringify(files),
        now,
        id,
      );

    return {
      id,
      title,
      tags,
      sourceSessionId,
      markdown,
      commands,
      files,
      createdAt: existing.createdAt,
      updatedAt: now,
    };
  }

  deleteCard(id: string): { deleted: true; id: string } {
    this.getCard(id);
    this.db.prepare(`DELETE FROM vault_cards WHERE id = ?`).run(id);
    return { deleted: true, id };
  }

  exportCard(id: string): { filename: string; content: string } {
    const card = this.getCard(id);
    const sections: string[] = [];

    if (card.markdown.trim()) {
      sections.push(card.markdown.trimEnd());
    }

    if (card.commands.length > 0) {
      const cmdLines = card.commands.map((cmd) => `- \`${cmd}\``).join('\n');
      sections.push(`## Related Commands\n\n${cmdLines}`);
    }

    if (card.files.length > 0) {
      const fileLines = card.files.map((f) => `- \`${f}\``).join('\n');
      sections.push(`## Related Files\n\n${fileLines}`);
    }

    const body = sections.join('\n\n');
    const content = serializeFrontmatter(
      {
        id: card.id,
        title: card.title,
        tags: card.tags,
        sourceSessionId: card.sourceSessionId ?? undefined,
        createdAt: new Date(card.createdAt).toISOString(),
        updatedAt: new Date(card.updatedAt).toISOString(),
      },
      body,
    );

    return {
      filename: `${slugifyTitle(card.title)}.md`,
      content,
    };
  }
}
