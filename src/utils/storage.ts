import 'expo-sqlite/localStorage/install';

type Listener = () => void;
const listeners = new Map<string, Set<Listener>>();

// 缓存解析结果：raw 字符串没变就返回同一引用，
// 否则 useSyncExternalStore 的 getSnapshot 每次返回新对象会导致无限重渲染
const cache = new Map<string, { raw: string; parsed: unknown }>();

export const storage = {
  get<T>(key: string, defaultValue: T): T {
    try {
      const value = localStorage.getItem(key);
      if (value === null) return defaultValue;
      const hit = cache.get(key);
      if (hit && hit.raw === value) return hit.parsed as T;
      const parsed = JSON.parse(value) as T;
      cache.set(key, { raw: value, parsed });
      return parsed;
    } catch (e) {
      console.warn('[storage] 读取失败', key, e);
      return defaultValue;
    }
  },

  set<T>(key: string, value: T): void {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch (e) {
      console.warn('[storage] 写入失败', key, e);
    }
    listeners.get(key)?.forEach((fn) => fn());
  },

  subscribe(key: string, listener: Listener): () => void {
    if (!listeners.has(key)) listeners.set(key, new Set());
    listeners.get(key)!.add(listener);
    return () => {
      listeners.get(key)?.delete(listener);
    };
  },
};
