import { useRef, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  Pressable,
  FlatList,
  useWindowDimensions,
  NativeScrollEvent,
  NativeSyntheticEvent,
} from 'react-native';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme, radius } from '@/constants/theme';

const PAGES = [
  {
    emoji: '💭',
    title: '它一直在想你',
    desc: '不是等你开口才回答的工具\n而是一个会惦记你的伙伴',
  },
  {
    emoji: '🌅',
    title: '主动来找你',
    desc: '早安问候、你提过的事它会追问\n你沉默太久，它会想你',
  },
  {
    emoji: '📔',
    title: '记得你的一切',
    desc: '你随口说的话、你的喜好、重要的日子\n都会被小心地收进回忆里',
  },
  {
    emoji: '🫂',
    title: '察觉你的情绪',
    desc: '你难过的时候\n它会过一会儿再回来看看你',
  },
];

export default function Intro() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { colors, isDark } = useTheme();
  const { width } = useWindowDimensions();
  const [index, setIndex] = useState(0);
  const listRef = useRef<FlatList>(null);

  const onScroll = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    setIndex(Math.round(e.nativeEvent.contentOffset.x / width));
  };

  const isLast = index === PAGES.length - 1;

  return (
    <View style={[s.page, { backgroundColor: colors.bg, paddingTop: insets.top + 12, paddingBottom: insets.bottom + 20 }]}>
      <FlatList
        ref={listRef}
        style={{ flex: 1 }}
        contentContainerStyle={{ flexGrow: 1 }}
        data={PAGES}
        keyExtractor={(item) => item.title}
        horizontal
        pagingEnabled
        showsHorizontalScrollIndicator={false}
        onMomentumScrollEnd={onScroll}
        renderItem={({ item }) => (
          <View style={[s.slide, { width }]}>
            <Text style={s.emoji}>{item.emoji}</Text>
            <Text style={[s.title, { color: colors.text }]}>{item.title}</Text>
            <Text style={[s.desc, { color: colors.subtext }]}>{item.desc}</Text>
          </View>
        )}
      />
      <View style={s.dots}>
        {PAGES.map((_, i) => (
          <View key={i} style={[s.dot, { backgroundColor: colors.line }, i === index && { backgroundColor: colors.primary, width: 20 }]} />
        ))}
      </View>
      <Pressable
        style={[s.btn, { backgroundColor: colors.primary }]}
        onPress={() => {
          if (isLast) {
            router.push('/onboarding/apikey');
          } else {
            listRef.current?.scrollToIndex({ index: index + 1 });
          }
        }}
      >
        <Text style={[s.btnText, { color: colors.onPrimary }]}>{isLast ? '开始' : '继续'}</Text>
      </Pressable>
    </View>
  );
}

const s = StyleSheet.create({
  page: { flex: 1, paddingHorizontal: 24 },
  slide: { alignItems: 'center', justifyContent: 'center', paddingHorizontal: 24 },
  emoji: { fontSize: 72, marginBottom: 24 },
  title: { fontSize: 26, fontWeight: '700', marginBottom: 14 },
  desc: { fontSize: 15, textAlign: 'center', lineHeight: 24 },
  dots: { flexDirection: 'row', justifyContent: 'center', gap: 8, marginBottom: 20 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  btn: {
    borderRadius: radius.full,
    paddingVertical: 16,
    alignItems: 'center',
  },
  btnText: { fontSize: 16, fontWeight: '700' },
});
