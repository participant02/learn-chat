import '../embeddedAssetResolver';
import { reportJsError } from '../jsErrorReporter';
import { useEffect } from 'react';
import { Stack } from 'expo-router';
import { View, Text, StyleSheet, Platform } from 'react-native';
import { AppDrawer } from '@/components/AppDrawer';
import { StatusBar } from 'expo-status-bar';
import { NavigationBar } from 'expo-navigation-bar';
import { useTheme } from '@/constants/theme';
import { storage } from '@/utils/storage';
import { Conversation } from '@/data/mock';
import { Companion, DEFAULT_COMPANION } from '@/data/companions';
import { initNotifications, onNotificationTap, onNotificationArrived, ensureNotificationPermission } from '@/notifications';
import { deliverScheduled } from '@/soul/engine';

type WebRuntimeGlobal = typeof globalThis & {
  __ONEDAY_WEB_NATIVE_ERROR_SUPPRESSOR_INSTALLED__?: boolean;
};

const WEB_NATIVE_MODULE_ERROR_PATTERNS = [
  /Native module.*cannot be null/i,
  /Native module.*not available/i,
  /turboModuleProxy/i,
  /TurboModuleRegistry/i,
  /requireNativeModule/i,
];

function formatConsoleArgs(args: unknown[]): string {
  return args
    .map((arg) => {
      if (arg instanceof Error) return `${arg.name}: ${arg.message}`;
      if (typeof arg === 'string') return arg;
      try {
        return JSON.stringify(arg);
      } catch {
        return String(arg);
      }
    })
    .join(' ');
}

function isWebNativeModuleError(args: unknown[]): boolean {
  const message = formatConsoleArgs(args);
  return WEB_NATIVE_MODULE_ERROR_PATTERNS.some((pattern) => pattern.test(message));
}

function installWebNativeErrorSuppressor(): void {
  const runtimeGlobal = globalThis as WebRuntimeGlobal;
  if (runtimeGlobal.__ONEDAY_WEB_NATIVE_ERROR_SUPPRESSOR_INSTALLED__) return;
  runtimeGlobal.__ONEDAY_WEB_NATIVE_ERROR_SUPPRESSOR_INSTALLED__ = true;

  const originalConsoleError = console.error.bind(console);
  console.error = (...args: unknown[]) => {
    if (isWebNativeModuleError(args)) {
      reportJsError('web-suppressed-console.error', args, false);
      console.warn('[web-native-module-unavailable]', ...args);
      return;
    }
    originalConsoleError(...args);
  };
}

// Web 端只降噪“原生模块不可用”这类模板环境问题。
// 普通 React/runtime 错误继续保留 RedBox，避免隐藏真实 bug。
if (Platform.OS === 'web') {
  installWebNativeErrorSuppressor();
}

export function ErrorBoundary({ error }: { error: Error }) {
  const isWeb = Platform.OS === 'web';

  return (
    <View style={styles.fallback}>
      <Text style={styles.emoji}>{isWeb ? '📱' : '🔧'}</Text>
      <Text style={styles.title}>
        {isWeb ? '该功能需要手机硬件支持' : '应用遇到错误'}
      </Text>
      <Text style={styles.msg}>
        {isWeb
          ? '网页端无法展示此功能，请扫码用手机预览完整体验'
          : '出现错误，让AI自动修复'}
      </Text>
      {error?.message && !isWeb && (
        <Text style={styles.errorDetail}>{error.message}</Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  fallback: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#FFFFFF',
    padding: 32,
    borderWidth: 1,
    borderColor: '#E5E5E7',
  },
  emoji: { fontSize: 48, marginBottom: 16 },
  title: {
    fontSize: 18,
    fontWeight: '600',
    color: '#1A1A1A',
    marginBottom: 8,
    textAlign: 'center'
  },
  msg: {
    fontSize: 15,
    color: '#8E8E93',
    textAlign: 'center',
    lineHeight: 22
  },
  errorDetail: {
    marginTop: 16,
    fontSize: 12,
    color: '#8E8E93',
    textAlign: 'center',
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
  },
});

export default function RootLayout() {
  const { isDark, colors } = useTheme();

  // 旧快照把头像存成旧 bundle 的资源编号，换包后失效变空白：统一迁回默认头像
  useEffect(() => {
    const stale = (a: Companion['avatar']) =>
      typeof a === 'number' && a !== DEFAULT_COMPANION.avatar;
    const convs = storage.get<Conversation[]>('conversations', []);
    if (convs.some((c) => c.companion && stale(c.companion.avatar))) {
      storage.set(
        'conversations',
        convs.map((c) =>
          c.companion && stale(c.companion.avatar)
            ? { ...c, companion: { ...c.companion, avatar: DEFAULT_COMPANION.avatar } }
            : c
        )
      );
    }
    const gc = storage.get<Companion | null>('companion', null);
    if (gc && stale(gc.avatar)) storage.set('companion', { ...gc, avatar: DEFAULT_COMPANION.avatar });
  }, []);

  // 应用级初始化：通知渠道 + 点击通知时把到期的主动消息送达聊天
  // 启动即请求通知权限——主动消息全靠系统通知送达，权限没给就全链路哑火
  useEffect(() => {
    void initNotifications().then(() => ensureNotificationPermission());
    const offTap = onNotificationTap(() => {
      void deliverScheduled();
    });
    // App 正开着时通知到点：横幅照弹，同时立刻把消息写进对话
    const offArrived = onNotificationArrived(() => {
      void deliverScheduled();
    });
    return () => {
      offTap();
      offArrived();
    };
  }, []);

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <StatusBar style={isDark ? 'light' : 'dark'} />
      {/* 安卓导航条按钮颜色跟主题（深底亮按钮 / 亮底暗按钮） */}
      <NavigationBar style={isDark ? 'light' : 'dark'} />
      {/* 屏幕容器跟主题着色：任何露底（如键盘收起瞬间）都露主题色而不是白底 */}
      <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.bg } }} />
      <AppDrawer />
    </View>
  );
}
