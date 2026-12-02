import { Annotation, END, START, StateGraph } from "@langchain/langgraph";
import { describe, expect, it } from "vitest";
import { createMemoryCheckpointStore, PostgresCheckpointSaver } from "./checkpointer";

describe("PostgresCheckpointSaver", () => {
  it("persiste e recupera checkpoints e pending writes ordenados por writesSortKey", async () => {
    const store = createMemoryCheckpointStore();
    const saver = new PostgresCheckpointSaver(store);

    const cfg1 = await saver.put(
      { configurable: { thread_id: "t-1", checkpoint_ns: "" } },
      {
        v: 4,
        id: "cp-1",
        ts: "2026-12-02T12:00:00.000Z",
        channel_values: { count: 1 },
        channel_versions: { count: 1 },
        versions_seen: {},
      },
      { source: "input", step: 0, parents: {} },
    );

    await saver.putWrites(cfg1, [["out", "a"], ["__interrupt__", { reason: "confirm" }]], "task-1", "path-a");

    const tuple = await saver.getTuple({ configurable: { thread_id: "t-1" } });
    expect(tuple).toBeDefined();
    expect(tuple?.checkpoint.id).toBe("cp-1");
    expect(tuple?.checkpoint.channel_values).toEqual({ count: 1 });
    expect(tuple?.pendingWrites).toEqual([
      ["task-1", "__interrupt__", { reason: "confirm" }],
      ["task-1", "out", "a"],
    ]);

    const cfg2 = await saver.put(
      cfg1,
      {
        v: 4,
        id: "cp-2",
        ts: "2026-12-02T12:01:00.000Z",
        channel_values: { count: 2 },
        channel_versions: { count: 2 },
        versions_seen: {},
      },
      { source: "loop", step: 1, parents: {} },
    );

    const latest = await saver.getTuple({ configurable: { thread_id: "t-1" } });
    expect(latest?.checkpoint.id).toBe("cp-2");
    expect(latest?.parentConfig?.configurable?.checkpoint_id).toBe("cp-1");

    const listed: string[] = [];
    for await (const item of saver.list({ configurable: { thread_id: "t-1" } }, { limit: 10 })) {
      listed.push(item.checkpoint.id);
    }
    expect(listed).toEqual(["cp-2", "cp-1"]);

    await saver.deleteThread("t-1");
    expect(await saver.getTuple(cfg2)).toBeUndefined();
  });

  it("mantém histórico acumulado em StateGraph entre invocações na mesma thread", async () => {
    const State = Annotation.Root({
      items: Annotation<string[]>({
        reducer: (a, b) => [...a, ...b],
        default: () => [],
      }),
    });

    const saver = new PostgresCheckpointSaver(createMemoryCheckpointStore());
    const graph = new StateGraph(State)
      .addNode("append", async (s) => ({ items: s.items.length ? [] : ["init"] }))
      .addEdge(START, "append")
      .addEdge("append", END)
      .compile({ checkpointer: saver });

    const r1 = await graph.invoke({ items: ["msg-1"] }, { configurable: { thread_id: "th-abc" } });
    expect(r1.items).toEqual(["msg-1"]);

    const r2 = await graph.invoke({ items: ["msg-2"] }, { configurable: { thread_id: "th-abc" } });
    expect(r2.items).toEqual(["msg-1", "msg-2"]);
  });
});
