import { useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  FlatList,
  TextInput,
  Pressable,
  Alert,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { useTheme, radius } from '@/constants/theme';
import { useStorage } from '@/hooks/use-storage';
import { Memory } from '@/data/mock';

export default function MemoriesPage() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { colors, shadow } = useTheme();

  const CATEGORY = {
    event: { label: '你提过的', color: colors.primary, icon: '📌' },
    like: { label: '你的喜好', color: colors.gold, icon: '⭐' },
    date: { label: '重要日子', color: colors.blue, icon: '🎂' },
    note: { label: '随手记', color: colors.green, icon: '📝' },
  } as const;

  const [memories, setMemories] = useStorage<Memory[]>('memories', []);
  const [query, setQuery] = useState('');
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<Memory | null>(null);
  const [draft, setDraft] = useState('');

  const filtered = memories.filter(
    (m) => !query || m.title.includes(query) || m.detail.includes(query)
  );

  const add = () => {
    const text = draft.trim();
    if (!text) return;
    const memory: Memory = {
      id: `u${Date.now()}`,
      title: text.length > 12 ? text.slice(0, 12) : text,
      detail: text,
      category: 'note',
      createdAt: Date.now(),
    };
    setMemories([memory, ...memories]);
    setDraft('');
    setAdding(false);
  };

  /** 就地编辑：改完只动 title/detail，分类、追问计划这些原样保留 */
  const saveEdit = () => {
    const text = draft.trim();
    if (!text || !editing) return;
    setMemories(
      memories.map((m) =>
        m.id === editing.id
          ? { ...m, title: text.length > 12 ? text.slice(0, 12) : text, detail: text }
          : m
      )
    );
    setDraft('');
    setEditing(null);
  };

  const remove = (id: string) => {
    Alert.alert('删除这条回忆？', '它会忘记这件事', [
      { text: '取消', style: 'cancel' },
      { text: '删除', style: 'destructive', onPress: () => setMemories(memories.filter((m) => m.id !== id)) },
    ]);
  };

  const openMenu = (m: Memory) => {
    Alert.alert(m.title, '这条回忆你想怎么处理？', [
      { text: '取消', style: 'cancel' },
      {
        text: '编辑',
        onPress: () => {
          setAdding(false);
          setEditing(m);
          setDraft(m.detail);
        },
      },
      { text: '删除', style: 'destructive', onPress: () => remove(m.id) },
    ]);
  };

  return (
    <View style={[s.page, { backgroundColor: colors.bg, paddingTop: insets.top + 16 }]}>
      <View style={s.header}>
        <View style={s.titleRow}>
          <Pressable onPress={() => router.back()} hitSlop={10} style={s.backBtn}>
            <Text style={[s.backIcon, { color: colors.text }]}>‹</Text>
          </Pressable>
          <Text style={[s.pageTitle, { color: colors.text }]}>回忆</Text>
        </View>
        <Text style={[s.sub, { color: colors.subtext }]}>它记住的关于你的一切 · 长按可编辑或删除</Text>
      </View>

      <View style={s.searchRow}>
        <TextInput
          style={[s.search, { backgroundColor: colors.card, color: colors.text, borderColor: colors.line }]}
          placeholder="搜索回忆…"
          placeholderTextColor={colors.subtext}
          value={query}
          onChangeText={setQuery}
        />
        <Pressable
          style={[s.addBtn, { backgroundColor: colors.primary }]}
          onPress={() => {
            setEditing(null);
            setDraft('');
            setAdding(!adding);
          }}
        >
          <Text style={[s.addBtnText, { color: colors.onPrimary }]}>{adding ? '取消' : '+ 记录'}</Text>
        </Pressable>
      </View>

      {adding && (
        <View style={s.addBox}>
          <TextInput
            style={[s.addInput, { backgroundColor: colors.card, color: colors.text, borderColor: colors.line }]}
            placeholder="想让它记住什么？"
            placeholderTextColor={colors.subtext}
            value={draft}
            onChangeText={setDraft}
            multiline
          />
          <Pressable style={[s.saveBtn, { backgroundColor: colors.primary }]} onPress={add}>
            <Text style={[s.saveBtnText, { color: colors.onPrimary }]}>存进回忆</Text>
          </Pressable>
        </View>
      )}

      {editing && (
        <View style={s.addBox}>
          <Text style={[s.editingHint, { color: colors.subtext }]}>正在改「{editing.title}」</Text>
          <TextInput
            style={[s.addInput, { backgroundColor: colors.card, color: colors.text, borderColor: colors.primary }]}
            placeholder="改成什么？"
            placeholderTextColor={colors.subtext}
            value={draft}
            onChangeText={setDraft}
            multiline
            autoFocus
          />
          <View style={s.editBtnRow}>
            <Pressable
              style={[s.saveBtn, { flex: 1, backgroundColor: colors.bg, borderWidth: 1, borderColor: colors.line }]}
              onPress={() => { setEditing(null); setDraft(''); }}
            >
              <Text style={[s.saveBtnText, { color: colors.subtext }]}>取消</Text>
            </Pressable>
            <Pressable
              style={[s.saveBtn, { flex: 2, backgroundColor: colors.primary }, !draft.trim() && { opacity: 0.5 }]}
              onPress={saveEdit}
              disabled={!draft.trim()}
            >
              <Text style={[s.saveBtnText, { color: colors.onPrimary }]}>保存修改</Text>
            </Pressable>
          </View>
        </View>
      )}

      <FlatList
        data={filtered}
        keyExtractor={(m) => m.id}
        contentContainerStyle={{ padding: 20, gap: 12 }}
        renderItem={({ item }) => {
          const meta = CATEGORY[item.category];
          const pending = item.followUpAt && !item.followUpDone;
          return (
            <Pressable style={[s.card, { backgroundColor: colors.card, ...shadow }]} onLongPress={() => openMenu(item)}>
              <View style={s.cardHeader}>
                <View style={[s.tag, { backgroundColor: meta.color + '22' }]}>
                  <Text style={[s.tagText, { color: meta.color }]}>
                    {meta.icon} {meta.label}
                  </Text>
                </View>
                {pending && (
                  <View style={[s.tag, { backgroundColor: colors.purple + '22' }]}>
                    <Text style={[s.tagText, { color: colors.purple }]}>💭 它会记得问起</Text>
                  </View>
                )}
              </View>
              <Text style={[s.cardTitle, { color: colors.text }]}>{item.title}</Text>
              <Text style={[s.cardDetail, { color: colors.subtext }]}>{item.detail}</Text>
              <Text style={[s.cardTime, { color: colors.subtext }]}>
                记于 {new Date(item.createdAt).toLocaleDateString('zh-CN')}
              </Text>
            </Pressable>
          );
        }}
        ListEmptyComponent={
          <View style={s.empty}>
            <Text style={s.emptyEmoji}>📔</Text>
            <Text style={[s.emptyText, { color: colors.subtext }]}>还没有回忆{'\n'}去和它聊聊天，它会开始记住你</Text>
          </View>
        }
      />
    </View>
  );
}

const s = StyleSheet.create({
  page: { flex: 1 },
  header: { paddingHorizontal: 20, gap: 4 },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  backBtn: { width: 28, alignItems: 'center', marginLeft: -4 },
  backIcon: { fontSize: 30, lineHeight: 32 },
  pageTitle: { fontSize: 24, fontWeight: '700' },
  sub: { fontSize: 13 },
  searchRow: { flexDirection: 'row', gap: 10, paddingHorizontal: 20, marginTop: 14 },
  search: {
    flex: 1,
    borderRadius: radius.full,
    paddingHorizontal: 16,
    paddingVertical: 10,
    fontSize: 14,
    borderWidth: 1,
  },
  addBtn: {
    borderRadius: radius.full,
    paddingHorizontal: 16,
    justifyContent: 'center',
  },
  addBtnText: { fontSize: 14, fontWeight: '700' },
  addBox: { marginHorizontal: 20, marginTop: 12, gap: 10 },
  addInput: {
    borderRadius: radius.md,
    padding: 14,
    fontSize: 14,
    minHeight: 70,
    textAlignVertical: 'top',
    borderWidth: 1,
  },
  saveBtn: {
    borderRadius: radius.full,
    paddingVertical: 12,
    alignItems: 'center',
  },
  saveBtnText: { fontSize: 14, fontWeight: '700' },
  editingHint: { fontSize: 12 },
  editBtnRow: { flexDirection: 'row', gap: 10 },
  card: { borderRadius: radius.lg, padding: 16, gap: 8 },
  cardHeader: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
  tag: { borderRadius: radius.full, paddingHorizontal: 10, paddingVertical: 3 },
  tagText: { fontSize: 11, fontWeight: '700' },
  cardTitle: { fontSize: 16, fontWeight: '700' },
  cardDetail: { fontSize: 14, lineHeight: 21 },
  cardTime: { fontSize: 11 },
  empty: { alignItems: 'center', gap: 12, paddingTop: 80 },
  emptyEmoji: { fontSize: 44 },
  emptyText: { fontSize: 14, textAlign: 'center', lineHeight: 22 },
});