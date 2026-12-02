import {
  BaseCheckpointSaver,
  type Checkpoint,
  type CheckpointMetadata,
  type CheckpointTuple,
} from "@langchain/langgraph";
import type { RunnableConfig } from "@langchain/core/runnables";
import sql from "@/lib/db";
import { ensureAgentSchema } from "@/lib/server/agent-schema";

export type CheckpointRow = {
  thread_id: string;
  checkpoint_ns: string;
  checkpoint_id: string;
  parent_checkpoint_id: string | null;
  checkpoint_type: string;
  checkpoint_data: string;
  metadata_type: string;
  metadata_data: string;
  created_at?: Date | string;
};

export type CheckpointWriteRow = {
  thread_id: string;
  checkpoint_ns: string;
  checkpoint_id: string;
  task_id: string;
  idx: number;
  task_path: string;
  channel: string;
  value_type: string;
  value_data: string;
};

export type CheckpointStore = {
  getLatest(threadId: string, checkpointNs: string): Promise<CheckpointRow | null>;
  getById(threadId: string, checkpointNs: string, checkpointId: string): Promise<CheckpointRow | null>;
  list(params: {
    threadId: string;
    checkpointNs?: string;
    beforeCheckpointId?: string;
    limit?: number;
  }): Promise<CheckpointRow[]>;
  getWrites(threadId: string, checkpointNs: string, checkpointId: string): Promise<CheckpointWriteRow[]>;
  upsertCheckpoint(row: CheckpointRow): Promise<void>;
  upsertWrites(rows: CheckpointWriteRow[]): Promise<void>;
  deleteThread(threadId: string): Promise<void>;
};

function encodeBytes(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64");
}

function decodeBytes(encoded: string): Uint8Array {
  return new Uint8Array(Buffer.from(encoded, "base64"));
}

function makePgStore(): CheckpointStore {
  return {
    async getLatest(threadId, checkpointNs) {
      await ensureAgentSchema();
      const rows = await sql`
        SELECT thread_id, checkpoint_ns, checkpoint_id, parent_checkpoint_id,
               checkpoint_type, checkpoint_data, metadata_type, metadata_data, created_at
        FROM agent_checkpoints
        WHERE thread_id = ${threadId} AND checkpoint_ns = ${checkpointNs}
        ORDER BY created_at DESC, checkpoint_id DESC
        LIMIT 1
      `;
      return (rows[0] as CheckpointRow | undefined) ?? null;
    },

    async getById(threadId, checkpointNs, checkpointId) {
      await ensureAgentSchema();
      const rows = await sql`
        SELECT thread_id, checkpoint_ns, checkpoint_id, parent_checkpoint_id,
               checkpoint_type, checkpoint_data, metadata_type, metadata_data, created_at
        FROM agent_checkpoints
        WHERE thread_id = ${threadId} AND checkpoint_ns = ${checkpointNs} AND checkpoint_id = ${checkpointId}
        LIMIT 1
      `;
      return (rows[0] as CheckpointRow | undefined) ?? null;
    },

    async list({ threadId, checkpointNs, beforeCheckpointId, limit }) {
      await ensureAgentSchema();
      const maxRows = Math.min(Math.max(limit ?? 20, 1), 100);
      const rows = await sql`
        SELECT thread_id, checkpoint_ns, checkpoint_id, parent_checkpoint_id,
               checkpoint_type, checkpoint_data, metadata_type, metadata_data, created_at
        FROM agent_checkpoints
        WHERE thread_id = ${threadId}
          ${checkpointNs !== undefined ? sql`AND checkpoint_ns = ${checkpointNs}` : sql``}
          ${beforeCheckpointId ? sql`AND checkpoint_id < ${beforeCheckpointId}` : sql``}
        ORDER BY created_at DESC, checkpoint_id DESC
        LIMIT ${maxRows}
      `;
      return rows as unknown as CheckpointRow[];
    },

    async getWrites(threadId, checkpointNs, checkpointId) {
      await ensureAgentSchema();
      const rows = await sql`
        SELECT thread_id, checkpoint_ns, checkpoint_id, task_id, idx, task_path, channel, value_type, value_data
        FROM agent_checkpoint_writes
        WHERE thread_id = ${threadId} AND checkpoint_ns = ${checkpointNs} AND checkpoint_id = ${checkpointId}
        ORDER BY task_path ASC, task_id ASC, idx ASC
      `;
      return rows as unknown as CheckpointWriteRow[];
    },

    async upsertCheckpoint(row) {
      await ensureAgentSchema();
      await sql`
        INSERT INTO agent_checkpoints (
          thread_id, checkpoint_ns, checkpoint_id, parent_checkpoint_id,
          checkpoint_type, checkpoint_data, metadata_type, metadata_data
        )
        VALUES (
          ${row.thread_id}, ${row.checkpoint_ns}, ${row.checkpoint_id}, ${row.parent_checkpoint_id},
          ${row.checkpoint_type}, ${row.checkpoint_data}, ${row.metadata_type}, ${row.metadata_data}
        )
        ON CONFLICT (thread_id, checkpoint_ns, checkpoint_id) DO UPDATE SET
          parent_checkpoint_id = EXCLUDED.parent_checkpoint_id,
          checkpoint_type = EXCLUDED.checkpoint_type,
          checkpoint_data = EXCLUDED.checkpoint_data,
          metadata_type = EXCLUDED.metadata_type,
          metadata_data = EXCLUDED.metadata_data
      `;
    },

    async upsertWrites(rows) {
      if (rows.length === 0) return;
      await ensureAgentSchema();
      for (const r of rows) {
        await sql`
          INSERT INTO agent_checkpoint_writes (
            thread_id, checkpoint_ns, checkpoint_id, task_id, idx, task_path, channel, value_type, value_data
          )
          VALUES (
            ${r.thread_id}, ${r.checkpoint_ns}, ${r.checkpoint_id}, ${r.task_id},
            ${r.idx}, ${r.task_path}, ${r.channel}, ${r.value_type}, ${r.value_data}
          )
          ON CONFLICT (thread_id, checkpoint_ns, checkpoint_id, task_id, idx) DO UPDATE SET
            task_path = EXCLUDED.task_path,
            channel = EXCLUDED.channel,
            value_type = EXCLUDED.value_type,
            value_data = EXCLUDED.value_data
        `;
      }
    },

    async deleteThread(threadId) {
      await ensureAgentSchema();
      await sql`DELETE FROM agent_threads WHERE thread_id = ${threadId}`;
    },
  };
}

/** Store em memória para testes unitários sem banco de dados. */
export function createMemoryCheckpointStore(): CheckpointStore {
  const checkpoints = new Map<string, CheckpointRow>();
  const writes = new Map<string, CheckpointWriteRow>();
  let seq = 0;

  return {
    async getLatest(threadId, checkpointNs) {
      const matches = [...checkpoints.values()].filter(
        (r) => r.thread_id === threadId && r.checkpoint_ns === checkpointNs,
      );
      return matches[matches.length - 1] ?? null;
    },
    async getById(threadId, checkpointNs, checkpointId) {
      return checkpoints.get(`${threadId}::${checkpointNs}::${checkpointId}`) ?? null;
    },
    async list({ threadId, checkpointNs, beforeCheckpointId, limit }) {
      const matches = [...checkpoints.values()]
        .filter((r) => r.thread_id === threadId)
        .filter((r) => (checkpointNs !== undefined ? r.checkpoint_ns === checkpointNs : true))
        .filter((r) => (beforeCheckpointId ? r.checkpoint_id < beforeCheckpointId : true))
        .reverse();
      return matches.slice(0, limit ?? 20);
    },
    async getWrites(threadId, checkpointNs, checkpointId) {
      return [...writes.values()]
        .filter(
          (w) =>
            w.thread_id === threadId &&
            w.checkpoint_ns === checkpointNs &&
            w.checkpoint_id === checkpointId,
        )
        .sort((a, b) =>
          a.task_path !== b.task_path
            ? a.task_path < b.task_path ? -1 : 1
            : a.task_id !== b.task_id
              ? a.task_id < b.task_id ? -1 : 1
              : a.idx - b.idx,
        );
    },
    async upsertCheckpoint(row) {
      seq++;
      checkpoints.set(`${row.thread_id}::${row.checkpoint_ns}::${row.checkpoint_id}`, {
        ...row,
        created_at: new Date(Date.now() + seq).toISOString(),
      });
    },
    async upsertWrites(rows) {
      for (const r of rows) {
        writes.set(`${r.thread_id}::${r.checkpoint_ns}::${r.checkpoint_id}::${r.task_id}::${r.idx}`, r);
      }
    },
    async deleteThread(threadId) {
      for (const k of checkpoints.keys()) {
        if (k.startsWith(`${threadId}::`)) checkpoints.delete(k);
      }
      for (const k of writes.keys()) {
        if (k.startsWith(`${threadId}::`)) writes.delete(k);
      }
    },
  };
}

const SPECIAL_WRITE_IDX: Record<string, number> = {
  __error__: -1,
  __scheduled__: -2,
  __interrupt__: -3,
  __resume__: -4,
};

/**
 * Checkpointer LangGraph persistido em Postgres/Supabase (`agent_checkpoints` + `agent_checkpoint_writes`).
 */
export class PostgresCheckpointSaver extends BaseCheckpointSaver {
  private readonly store: CheckpointStore;

  constructor(store: CheckpointStore = makePgStore()) {
    super();
    this.store = store;
  }

  private async toTuple(row: CheckpointRow): Promise<CheckpointTuple> {
    const checkpoint = (await this.serde.loadsTyped(
      row.checkpoint_type,
      decodeBytes(row.checkpoint_data),
    )) as Checkpoint;
    const metadata = (await this.serde.loadsTyped(
      row.metadata_type,
      decodeBytes(row.metadata_data),
    )) as CheckpointMetadata;

    const writeRows = await this.store.getWrites(
      row.thread_id,
      row.checkpoint_ns,
      row.checkpoint_id,
    );
    const pendingWrites = await Promise.all(
      writeRows.map(async (w) => {
        const value = await this.serde.loadsTyped(w.value_type, decodeBytes(w.value_data));
        return [w.task_id, w.channel, value] as [string, string, unknown];
      }),
    );

    const config: RunnableConfig = {
      configurable: {
        thread_id: row.thread_id,
        checkpoint_ns: row.checkpoint_ns,
        checkpoint_id: row.checkpoint_id,
      },
    };
    const parentConfig: RunnableConfig | undefined = row.parent_checkpoint_id
      ? {
          configurable: {
            thread_id: row.thread_id,
            checkpoint_ns: row.checkpoint_ns,
            checkpoint_id: row.parent_checkpoint_id,
          },
        }
      : undefined;

    return { config, checkpoint, metadata, parentConfig, pendingWrites };
  }

  async getTuple(config: RunnableConfig): Promise<CheckpointTuple | undefined> {
    const threadId = config.configurable?.thread_id as string | undefined;
    if (!threadId) return undefined;
    const checkpointNs = (config.configurable?.checkpoint_ns as string | undefined) ?? "";
    const checkpointId = config.configurable?.checkpoint_id as string | undefined;

    const row = checkpointId
      ? await this.store.getById(threadId, checkpointNs, checkpointId)
      : await this.store.getLatest(threadId, checkpointNs);
    if (!row) return undefined;
    return this.toTuple(row);
  }

  async *list(
    config: RunnableConfig,
    options?: { limit?: number; before?: RunnableConfig; filter?: Record<string, unknown> },
  ): AsyncGenerator<CheckpointTuple> {
    const threadId = config.configurable?.thread_id as string | undefined;
    if (!threadId) return;
    const checkpointNs = config.configurable?.checkpoint_ns as string | undefined;
    const beforeCheckpointId = options?.before?.configurable?.checkpoint_id as string | undefined;

    const rows = await this.store.list({
      threadId,
      checkpointNs,
      beforeCheckpointId,
      limit: options?.limit,
    });

    for (const row of rows) {
      const tuple = await this.toTuple(row);
      if (options?.filter) {
        const meta = (tuple.metadata ?? {}) as Record<string, unknown>;
        const matches = Object.entries(options.filter).every(([k, v]) => meta[k] === v);
        if (!matches) continue;
      }
      yield tuple;
    }
  }

  async put(
    config: RunnableConfig,
    checkpoint: Checkpoint,
    metadata: CheckpointMetadata,
  ): Promise<RunnableConfig> {
    const threadId = config.configurable?.thread_id as string | undefined;
    if (!threadId) throw new Error("Checkpoint requer configurable.thread_id");
    const checkpointNs = (config.configurable?.checkpoint_ns as string | undefined) ?? "";
    const parentCheckpointId = (config.configurable?.checkpoint_id as string | undefined) ?? null;

    const [cpType, cpBytes] = await this.serde.dumpsTyped(checkpoint);
    const [metaType, metaBytes] = await this.serde.dumpsTyped(metadata);

    await this.store.upsertCheckpoint({
      thread_id: threadId,
      checkpoint_ns: checkpointNs,
      checkpoint_id: checkpoint.id,
      parent_checkpoint_id: parentCheckpointId,
      checkpoint_type: cpType,
      checkpoint_data: encodeBytes(cpBytes),
      metadata_type: metaType,
      metadata_data: encodeBytes(metaBytes),
    });

    return {
      configurable: {
        thread_id: threadId,
        checkpoint_ns: checkpointNs,
        checkpoint_id: checkpoint.id,
      },
    };
  }

  async putWrites(
    config: RunnableConfig,
    writes: [string, unknown][],
    taskId: string,
    taskPath = "",
  ): Promise<void> {
    const threadId = config.configurable?.thread_id as string | undefined;
    const checkpointId = config.configurable?.checkpoint_id as string | undefined;
    if (!threadId || !checkpointId) return;
    const checkpointNs = (config.configurable?.checkpoint_ns as string | undefined) ?? "";

    const rows: CheckpointWriteRow[] = await Promise.all(
      writes.map(async ([channel, value], index) => {
        const idx = SPECIAL_WRITE_IDX[channel] ?? index;
        const [valueType, valueBytes] = await this.serde.dumpsTyped(value);
        return {
          thread_id: threadId,
          checkpoint_ns: checkpointNs,
          checkpoint_id: checkpointId,
          task_id: taskId,
          idx,
          task_path: taskPath,
          channel,
          value_type: valueType,
          value_data: encodeBytes(valueBytes),
        };
      }),
    );

    await this.store.upsertWrites(rows);
  }

  async deleteThread(threadId: string): Promise<void> {
    await this.store.deleteThread(threadId);
  }
}
