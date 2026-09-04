import { useSyncExternalStore, useCallback, useRef } from 'react';
import { storage } from '@/utils/storage';

export function useStorage<T>(
  key: string,
  defaultValue: T
): [T, (value: T) => void] {
  // 固定默认值引用：[] 等字面量每次渲染都是新对象，会让 getSnapshot 不稳定
  const defaultRef = useRef(defaultValue);
  const value = useSyncExternalStore(
    useCallback((cb: () => void) => storage.subscribe(key, cb), [key]),
    useCallback(() => storage.get(key, defaultRef.current), [key])
  );

  const setValue = useCallback((newValue: T) => storage.set(key, newValue), [key]);

  return [value, setValue];
}
