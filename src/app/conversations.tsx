import { View, Text, StyleSheet, Pressable, FlatList } from 'react-native';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme, radius } from '@/constants/theme';
import { useStorage } from '@/hooks/use-storage';
import { Conversation } from '@/data/mock';
import { storage } from '@/utils/storage';
import { openDrawer } from '@/components/AppDrawer';

function fmtTime(ts: number): string {
  const d = new Date(ts);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) {
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}

function previewText(c: Conversation): string {
  const last = c.messages[c.messages.length - 1];
  return last ? last.text : '开始聊天吧';
}

export default function ConversationsPage() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { colors, shadow } = useTheme();
  const [conversations] = useStorage<Conversation[]>('conversations', []);

  const sorted = [...conversations].sort((a, b) => b.lastTs - a.lastTs);

  const openConv = (c: Conversation) => {
    storage.set('activeId', c.id);
    router.push('/chat');
  };

  return (
    <View style={[s.page, { backgroundColor: colors.bg, paddingTop: insets.top + 10 }]}>
      <View style={s.header}>
        <Pressable onPress={openDrawer} hitSlop={10} style={s.menuBtn}>
          <Text style={[s.menuIcon, { color: colors.text }]}>☰</Text>
        </Pressable>
        <Text style={[s.headerTitle, { color: colors.text }]}>learn-chat</Text>
        <View style={s.headerRight} />
      </View>

      <FlatList
        data={sorted}
        keyExtractor={(c) => c.id}
        contentContainerStyle={s.list}
        showsVerticalScrollIndicator={false}
        ListHeaderComponent={
          <Pressable style={s.createArea} onPress={() => router.push('/companion')}>
            <View style={[s.plusBox, { borderColor: colors.line, backgroundColor: colors.card, ...shadow }]}>
              <Text style={[s.plus, { color: colors.primary }]}>＋</Text>
            </View>
            <Text style={[s.createText, { color: colors.subtext }]}>
              {sorted.length === 0 ? '创建你的第一次对话' : '开始新的对话'}
            </Text>
          </Pressable>
        }
        renderItem={({ item }) => (
          <Pressable style={[s.item, { backgroundColor: colors.card, ...shadow }]} onPress={() => openConv(item)}>
            <View style={s.itemTop}>
              <Text style={[s.itemTitle, { color: colors.text }]} numberOfLines={1}>
                {item.title}
              </Text>
              <Text style={[s.itemTime, { color: colors.subtext }]}>{fmtTime(item.lastTs)}</Text>
            </View>
            <Text style={[s.itemPreview, { color: colors.subtext }]} numberOfLines={1}>
              {previewText(item)}
            </Text>
          </Pressable>
        )}
      />
    </View>
  );
}

const s = StyleSheet.create({
  page: { flex: 1, paddingHorizontal: 20 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 10,
  },
  menuBtn: { width: 32 },
  menuIcon: { fontSize: 24 },
  headerTitle: { fontSize: 20, fontWeight: '700' },
  headerRight: { width: 32 },
  list: { paddingTop: 8, paddingBottom: 24, gap: 12 },
  createArea: { alignItems: 'center', gap: 12, marginBottom: 8 },
  plusBox: {
    alignSelf: 'stretch',
    height: 132,
    borderRadius: radius.lg,
    borderWidth: 1.5,
    borderStyle: 'dashed',
    alignItems: 'center',
    justifyContent: 'center',
  },
  plus: { fontSize: 42, fontWeight: '300', lineHeight: 48 },
  createText: { fontSize: 13 },
  item: { borderRadius: radius.lg, padding: 16, gap: 8 },
  itemTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  itemTitle: { fontSize: 16, fontWeight: '700', flex: 1 },
  itemTime: { fontSize: 11 },
  itemPreview: { fontSize: 13 },
});
