import { View, Text, StyleSheet, Pressable, ScrollView } from 'react-native';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme, radius } from '@/constants/theme';

const POINTS = [
  { icon: '🔒', title: '对话只属于你', desc: '所有聊天与回忆都保存在你的设备上，不上传任何服务器' },
  { icon: '🔑', title: '你的 Key，你的数据', desc: 'AI 能力由你自己的 API Key 提供，我们不经手任何内容' },
  { icon: '📖', title: '记忆透明可读', desc: '它记住的每一件事，你都可以查看、修改、删除' },
  { icon: '🤫', title: '主动但克制', desc: '它会主动关心你，但节奏永远由你掌控' },
];

export default function Privacy() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { colors, shadow } = useTheme();

  return (
    <View style={[s.page, { backgroundColor: colors.bg, paddingTop: insets.top + 24, paddingBottom: insets.bottom + 20 }]}>
      <ScrollView contentContainerStyle={s.scroll} showsVerticalScrollIndicator={false}>
        <Text style={s.emoji}>💌</Text>
        <Text style={[s.title, { color: colors.text }]}>最私密的对话，{'\n'}只属于你</Text>
        <Text style={[s.sub, { color: colors.subtext }]}>在开始之前，想先认真地告诉你几件事</Text>
        <View style={s.cards}>
          {POINTS.map((p) => (
            <View key={p.title} style={[s.card, { backgroundColor: colors.card, ...shadow }]}>
              <Text style={s.cardIcon}>{p.icon}</Text>
              <View style={s.cardBody}>
                <Text style={[s.cardTitle, { color: colors.text }]}>{p.title}</Text>
                <Text style={[s.cardDesc, { color: colors.subtext }]}>{p.desc}</Text>
              </View>
            </View>
          ))}
        </View>
      </ScrollView>
      <Pressable style={[s.btn, { backgroundColor: colors.primary }]} onPress={() => router.push('/onboarding/intro')}>
        <Text style={[s.btnText, { color: colors.onPrimary }]}>同意并继续</Text>
      </Pressable>
    </View>
  );
}

const s = StyleSheet.create({
  page: { flex: 1, paddingHorizontal: 24 },
  scroll: { gap: 12 },
  emoji: { fontSize: 56, textAlign: 'center', marginBottom: 8 },
  title: { fontSize: 28, fontWeight: '700', textAlign: 'center', lineHeight: 38 },
  sub: { fontSize: 14, textAlign: 'center', marginTop: 8, marginBottom: 20 },
  cards: { gap: 12 },
  card: {
    flexDirection: 'row',
    borderRadius: radius.md,
    padding: 16,
    gap: 14,
    alignItems: 'center',
  },
  cardIcon: { fontSize: 26 },
  cardBody: { flex: 1, gap: 4 },
  cardTitle: { fontSize: 15, fontWeight: '600' },
  cardDesc: { fontSize: 13, lineHeight: 19 },
  btn: {
    borderRadius: radius.full,
    paddingVertical: 16,
    alignItems: 'center',
    marginTop: 16,
  },
  btnText: { fontSize: 16, fontWeight: '700' },
});
