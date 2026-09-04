import { View, Text, StyleSheet, Pressable, Modal, Alert, Platform } from 'react-native';
import { Image } from 'expo-image';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme, radius } from '@/constants/theme';
import { useStorage } from '@/hooks/use-storage';
import { Companion, DEFAULT_COMPANION } from '@/data/companions';
import { storage } from '@/utils/storage';

export function openDrawer() {
  storage.set('drawerOpen', true);
}

export function AppDrawer() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { colors, isDark, toggleTheme } = useTheme();
  const [open, setOpen] = useStorage<boolean>('drawerOpen', false);
  const [companion] = useStorage<Companion>('companion', DEFAULT_COMPANION);

  const close = () => setOpen(false);

  const go = (path: '/settings' | '/onboarding/apikey' | '/mood' | '/memories' | '/onboarding/care' | '/conversations') => {
    close();
    router.push(path);
  };

  const reset = () => {
    Alert.alert('重新开始？', '会清空伙伴、回忆和全部对话，无法恢复', [
      { text: '取消', style: 'cancel' },
      {
        text: '清空重来',
        style: 'destructive',
        onPress: () => {
          for (const k of ['companion', 'settings', 'messages', 'conversations', 'activeId', 'memories', 'moods', 'lastCheckin', 'lastActive', 'llm', 'onboarded']) {
            try {
              localStorage.removeItem(k);
            } catch (e) {
              console.warn('[reset]', k, e);
            }
          }
          close();
          router.dismissAll();
          router.replace('/onboarding/privacy');
        },
      },
    ]);
  };

  return (
    <Modal visible={open} transparent animationType="fade" onRequestClose={close}>
      <View style={[styles.overlay, { backgroundColor: isDark ? 'rgba(0,0,0,0.6)' : 'rgba(0,0,0,0.25)' }]}>
        <View style={[styles.panel, { paddingTop: insets.top + 20, paddingBottom: insets.bottom + 20, backgroundColor: isDark ? '#1C1C1E' : colors.card }]}>
          <View style={[styles.profile, { borderBottomWidth: 1, borderBottomColor: colors.line }]}>
            <Image source={companion.avatar} style={[styles.avatar, { backgroundColor: colors.line }]} contentFit="cover" />
            <Text style={[styles.name, { color: colors.text }]}>{companion.name || '未命名'}</Text>
            <Text style={[styles.meta, { color: colors.subtext }]} numberOfLines={1}>
              {companion.background ? companion.background : '你的陪伴伙伴'}
            </Text>
          </View>

          <View style={styles.menu}>
            <Pressable style={styles.item} onPress={() => go('/conversations')}>
              <Text style={styles.itemIcon}>💬</Text>
              <Text style={[styles.itemText, { color: colors.text }]}>对话</Text>
            </Pressable>
            <Pressable style={styles.item} onPress={() => go('/onboarding/care')}>
              <Text style={styles.itemIcon}>💗</Text>
              <Text style={[styles.itemText, { color: colors.text }]}>主动关心</Text>
            </Pressable>
            <Pressable style={styles.item} onPress={() => go('/mood')}>
              <Text style={styles.itemIcon}>💭</Text>
              <Text style={[styles.itemText, { color: colors.text }]}>心情</Text>
            </Pressable>
            <Pressable style={styles.item} onPress={() => go('/memories')}>
              <Text style={styles.itemIcon}>📔</Text>
              <Text style={[styles.itemText, { color: colors.text }]}>回忆</Text>
            </Pressable>
            <Pressable style={styles.item} onPress={() => go('/settings')}>
              <Text style={styles.itemIcon}>⚙️</Text>
              <Text style={[styles.itemText, { color: colors.text }]}>设置</Text>
            </Pressable>
            <Pressable style={styles.item} onPress={() => go('/onboarding/apikey')}>
              <Text style={styles.itemIcon}>🔑</Text>
              <Text style={[styles.itemText, { color: colors.text }]}>API Key 管理</Text>
            </Pressable>
            <Pressable style={styles.item} onPress={toggleTheme}>
              <Text style={styles.itemIcon}>{isDark ? '☀️' : '🌙'}</Text>
              <Text style={[styles.itemText, { color: colors.text }]}>{isDark ? '浅色模式' : '深色模式'}</Text>
            </Pressable>
            <Pressable style={styles.item} onPress={reset}>
              <Text style={styles.itemIcon}>🧹</Text>
              <Text style={[styles.itemText, { color: colors.red }]}>重新开始</Text>
            </Pressable>
          </View>

          <Text style={[styles.footer, { color: colors.subtext }]}>learn-chat · 它一直在想你</Text>
        </View>
        <Pressable style={styles.backdrop} onPress={close} />
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: { flex: 1, flexDirection: 'row' },
  panel: {
    width: 270,
    paddingHorizontal: 20,
  },
  backdrop: { flex: 1 },
  profile: { alignItems: 'center', gap: 6, paddingVertical: 20 },
  avatar: { width: 72, height: 72, borderRadius: 36 },
  name: { fontSize: 18, fontWeight: '700' },
  meta: { fontSize: 12 },
  menu: { paddingTop: 16, gap: 4, flex: 1 },
  item: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    paddingVertical: 14,
    paddingHorizontal: 10,
    borderRadius: radius.md,
  },
  itemIcon: { fontSize: 20 },
  itemText: { fontSize: 15, fontWeight: '600' },
  footer: { fontSize: 11, textAlign: 'center' },
});
