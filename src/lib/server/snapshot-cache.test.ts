import { describe, expect, it, vi } from "vitest";
import { createSnapshotCache } from "./snapshot-cache";

describe("cache de snapshot do bot", () => {
  it("reaproveita dentro do prazo e recarrega depois dele", async () => {
    let agora = 0;
    const load = vi.fn(async (id: string) => ({ id, n: load.mock.calls.length }));
    const cache = createSnapshotCache(load, 5 * 60_000, () => agora);
    const a = await cache.get("u1");
    agora = 60_000;
    expect(await cache.get("u1")).toBe(a);
    expect(load).toHaveBeenCalledTimes(1);
    agora = 5 * 60_000 + 1;
    expect((await cache.get("u1")).n).toBe(2);
  });

  it("o chat aceita só alguns segundos: meta e saldo recém-editados não ficam velhos por 5 minutos", async () => {
    let agora = 0;
    const load = vi.fn(async () => ({ n: load.mock.calls.length }));
    const cache = createSnapshotCache(load, 5 * 60_000, () => agora);
    await cache.get("u1", 10_000);
    agora = 4_000;
    await cache.get("u1", 10_000);
    expect(load).toHaveBeenCalledTimes(1);
    agora = 11_000;
    await cache.get("u1", 10_000);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("maxAge 0 sempre recarrega e invalidate descarta", async () => {
    const load = vi.fn(async () => ({}));
    const cache = createSnapshotCache(load, 60_000);
    await cache.get("u1");
    await cache.get("u1", 0);
    expect(load).toHaveBeenCalledTimes(2);
    cache.invalidate("u1");
    await cache.get("u1");
    expect(load).toHaveBeenCalledTimes(3);
  });

  it("falha de carga não fica guardada", async () => {
    const load = vi.fn().mockRejectedValueOnce(new Error("banco fora")).mockResolvedValue({ ok: true });
    const cache = createSnapshotCache(load, 60_000);
    await expect(cache.get("u1")).rejects.toThrow("banco fora");
    await Promise.resolve();
    expect(await cache.get("u1")).toEqual({ ok: true });
  });

  it("usuários diferentes não se misturam", async () => {
    const cache = createSnapshotCache(async (id: string) => id, 60_000);
    expect(await cache.get("a")).toBe("a");
    expect(await cache.get("b")).toBe("b");
  });
});
