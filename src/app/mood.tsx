import { useState } from 'react';
import { View, Text, StyleSheet, Pressable, ScrollView, TextInput } from 'react-native';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme, radius } from '@/constants/theme';
import { useStorage } from '@/hooks/use-storage';
import { MoodEntry } from '@/data/mock';
import { storage } from '@/utils/storage';

const MOODS = [
  { key: 'great', emoji: '😄', label: '超棒', value: 5, color: '#F5B942' },
  { key: 'good', emoji: '🙂', label: '不错', value: 4, color: '#6FBF8E' },
  { key: 'ok', emoji: '😐', label: '一般', value: 3, color: '#7FA8E0' },
  { key: 'low', emoji: '😔', label: '有点丧', value: 2, color: '#B28FD9' },
  { key: 'bad', emoji: '😢', label: '难过', value: 1, color: '#E86A6A' },
] as const;

type MoodKey = (typeof MOODS)[number]['key'];

function localToday(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export default function MoodPage() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { colors, shadow } = useTheme();
  const [moods, setMoods] = useStorage<MoodEntry[]>('moods', []);
  const [note, setNote] = useState('');
  const [checkedToday, setCheckedToday] = useState(false);

  const today = localToday();
  const todayEntry = moods.find((m) => m.date === today);

  const checkin = (mood: MoodKey) => {
    const entry: MoodEntry = { date: today, mood, note: note.trim() || undefined };
    setMoods([...moods.filter((m) => m.date !== today), entry]);
    storage.set('lastCheckin', { mood, ts: Date.now() });
    setCheckedToday(true);
  };

  const week = [...moods]
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(-7);

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: colors.bg }}
      contentContainerStyle={{ paddingTop: insets.top + 16, padding: 20, gap: 18 }}
      showsVerticalScrollIndicator={false}
    >
      <View style={s.header}>
        <Pressable onPress={() => router.back()} hitSlop={10} style={s.backBtn}>
          <Text style={[s.backIcon, { color: colors.text }]}>‹</Text>
        </Pressable>
        <Text style={[s.pageTitle, { color: colors.text }]}>心情</Text>
      </View>

      <View style={[s.card, { backgroundColor: colors.card, ...shadow }]}>
        <Text style={[s.cardTitle, { color: colors.text }]}>今天感觉怎么样？</Text>
        {todayEntry || checkedToday ? (
          <View style={s.doneBox}>
            <Text style={s.doneEmoji}>
              {MOODS.find((m) => m.key === (todayEntry?.mood ?? 'ok'))?.emoji}
            </Text>
            <Text style={[s.doneText, { color: colors.subtext }]}>已记录今天的心情，谢谢你愿意告诉我</Text>
          </View>
        ) : (
          <>
            <View style={s.moodRow}>
              {MOODS.map((m) => (
                <Pressable key={m.key} style={s.moodBtn} onPress={() => checkin(m.key)}>
                  <Text style={s.moodEmoji}>{m.emoji}</Text>
                  <Text style={[s.moodLabel, { color: colors.subtext }]}>{m.label}</Text>
                </Pressable>
              ))}
            </View>
            <TextInput
              style={[s.noteInput, { backgroundColor: colors.bg, color: colors.text }]}
              placeholder="想补充一句吗？（可选）"
              placeholderTextColor={colors.subtext}
              value={note}
              onChangeText={setNote}
            />
          </>
        )}
      </View>

      <View style={[s.card, { backgroundColor: colors.card, ...shadow }]}>
        <Text style={[s.cardTitle, { color: colors.text }]}>最近 7 天</Text>
        {week.length === 0 ? (
          <Text style={[s.emptyText, { color: colors.subtext }]}>还没有记录，从今天开始吧</Text>
        ) : (
          <View style={s.chart}>
            {week.map((m) => {
              const meta = MOODS.find((x) => x.key === m.mood)!;
              return (
                <View key={m.date} style={s.barCol}>
                  <View style={[s.barTrack, { backgroundColor: colors.bg }]}>
                    <View
                      style={[
                        s.bar,
                        { height: `${(meta.value / 5) * 100}%`, backgroundColor: meta.color },
                      ]}
                    />
                  </View>
                  <Text style={s.barEmoji}>{meta.emoji}</Text>
                  <Text style={[s.barDate, { color: colors.subtext }]}>{m.date.slice(5)}</Text>
                </View>
              );
            })}
          </View>
        )}
      </View>
    </ScrollView>
  );
}

const s = StyleSheet.create({
  header: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  backBtn: { width: 28, alignItems: 'center', marginLeft: -4 },
  backIcon: { fontSize: 30, lineHeight: 32 },
  pageTitle: { fontSize: 24, fontWeight: '700' },
  card: { borderRadius: radius.lg, padding: 18, gap: 14 },
  cardTitle: { fontSize: 16, fontWeight: '700' },
  moodRow: { flexDirection: 'row', justifyContent: 'space-between' },
  moodBtn: { alignItems: 'center', gap: 6, padding: 6 },
  moodEmoji: { fontSize: 30 },
  moodLabel: { fontSize: 11 },
  noteInput: {
    borderRadius: radius.md,
    paddingHorizontal: 14,
    paddingVertical: 10,
    fontSize: 14,
  },
  doneBox: { alignItems: 'center', gap: 8, paddingVertical: 8 },
  doneEmoji: { fontSize: 40 },
  doneText: { fontSize: 13 },
  emptyText: { fontSize: 13, textAlign: 'center', paddingVertical: 12 },
  chart: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-end' },
  barCol: { alignItems: 'center', gap: 6, flex: 1 },
  barTrack: {
    height: 100,
    width: 18,
    borderRadius: 9,
    justifyContent: 'flex-end',
    overflow: 'hidden',
  },
  bar: { width: '100%', borderRadius: 9 },
  barEmoji: { fontSize: 16 },
  barDate: { fontSize: 10 },
});
