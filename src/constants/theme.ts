import { useSyncExternalStore, useCallback } from 'react';
import { useColorScheme } from 'react-native';
import { storage } from '@/utils/storage';

// ─── 简约留白风 · 调色板 ───

export const lightColors = {
  bg: '#FFFFFF',
  card: '#F8F8F8',
  primary: '#1A1A1A',
  /** 填充按钮/用户气泡底色（深色模式 primary 是白色，作按钮底太刺眼，单独走这个色） */
  btn: '#1A1A1A',
  /** btn 底上的文字/图标/滑块色（两种模式都是白色） */
  onPrimary: '#FFFFFF',
  primarySoft: '#F0F0F0',
  accent: '#E8E8E8',
  text: '#1A1A1A',
  subtext: '#8E8E93',
  line: '#E5E5E7',
  green: '#34C759',
  blue: '#007AFF',
  purple: '#AF52DE',
  red: '#FF3B30',
  gold: '#FF9F0A',
};

export const darkColors = {
  bg: '#000000',
  card: '#1C1C1E',
  primary: '#FFFFFF',
  /** 填充按钮/用户气泡底色：抬升灰，深色模式下不再出现大块白色 */
  btn: '#3A3A3C',
  /** btn 底上的文字/图标/滑块色（两种模式都是白色） */
  onPrimary: '#FFFFFF',
  primarySoft: '#2C2C2E',
  accent: '#3A3A3C',
  text: '#FFFFFF',
  subtext: '#8E8E93',
  line: '#38383A',
  green: '#30D158',
  blue: '#0A84FF',
  purple: '#BF5AF2',
  red: '#FF453A',
  gold: '#FF9F0A',
};

export const radius = {
  sm: 10,
  md: 16,
  lg: 22,
  full: 999,
};

export const shadowLight = {
  shadowColor: '#000000',
  shadowOpacity: 0.06,
  shadowRadius: 8,
  shadowOffset: { width: 0, height: 2 },
  elevation: 2,
};

export const shadowDark = {
  shadowColor: '#000000',
  shadowOpacity: 0.3,
  shadowRadius: 12,
  shadowOffset: { width: 0, height: 4 },
  elevation: 3,
};

// ─── 响应式主题 Hook ───
// 用 useSyncExternalStore 监听 storage 变化，无需 Context

export function useTheme() {
  const systemScheme = useColorScheme() ?? 'light';

  const scheme = useSyncExternalStore(
    useCallback((cb: () => void) => storage.subscribe('theme', cb), []),
    useCallback((): 'light' | 'dark' => {
      const saved = storage.get<string | null>('theme', null);
      return (saved ?? systemScheme) as 'light' | 'dark';
    }, [systemScheme])
  );

  const isDark = scheme === 'dark';
  const colors = isDark ? darkColors : lightColors;
  const shadow = isDark ? shadowDark : shadowLight;

  const toggleTheme = useCallback(() => {
    const next = isDark ? 'light' : 'dark';
    storage.set('theme', next);
  }, [isDark]);

  return { colors, isDark, shadow, scheme, toggleTheme };
}

// 保留默认导出让旧引用不出错，但新代码应使用 useTheme()
export const colors = lightColors;
export const shadow = shadowLight;