/**
 * Cache curto de snapshot por usuário. O bot responde com os números do banco, então um cache longo
 * mostra meta, saldo e nota de minutos atrás (em cada instância do servidor, e sem invalidar quando a pessoa edita).
 */
export type SnapshotCache<T> = {
  get(userId: string, maxAgeMs?: number): Promise<T>;
  invalidate(userId: string): void;
};

export function createSnapshotCache<T>(load: (userId: string) => Promise<T>, defaultMaxAgeMs: number, now: () => number = Date.now): SnapshotCache<T> {
  const cache = new Map<string, { at: number; value: Promise<T> }>();
  return {
    get(userId, maxAgeMs = defaultMaxAgeMs) {
      const hit = cache.get(userId);
      if (hit && now() - hit.at < maxAgeMs) return hit.value;
      const value = load(userId);
      const entry = { at: now(), value };
      cache.set(userId, entry);
      value.catch(() => {
        if (cache.get(userId) === entry) cache.delete(userId);
      });
      return value;
    },
    invalidate(userId) {
      cache.delete(userId);
    },
  };
}
