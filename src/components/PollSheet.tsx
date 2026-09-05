import { View, Text, StyleSheet, Pressable, Modal } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme, radius } from '@/constants/theme';
import { ChatMessage } from '@/data/mock';

/**
 * 底部弹层：AI 弹给你的选择题。
 * AI 在回复里附上【问一问】时，这层从底部滑出，显示问题+选项；
 * 点选项 = 把选项当你的回复发出去；点空白或「先不用」= 不回答，收起。
 */
export function PollSheet({ msg, onAnswer, onDismiss }: {
  msg: ChatMessage | null;
  onAnswer: (option: string) => void;
  onDismiss: () => void;
}) {
  const insets = useSafeAreaInsets();
  const { colors, shadow } = useTheme();
  if (!msg?.poll) return null;

  return (
    <Modal visible transparent animationType="slide" onRequestClose={onDismiss}>
      <View style={{ flex: 1, justifyContent: 'flex-end' }}>
        <Pressable style={[s.backdrop, { backgroundColor: 'rgba(0,0,0,0.25)' }]} onPress={onDismiss} />
        <View style={[s.sheet, { backgroundColor: colors.card, paddingBottom: insets.bottom + 16, ...shadow }]}>
          <View style={[s.handle, { backgroundColor: colors.line }]} />
          <Text style={[s.q, { color: colors.text }]}>{msg.poll.question}</Text>
          <View style={s.opts}>
            {msg.poll.options.map((o) => (
              <Pressable
                key={o}
                style={[s.opt, { backgroundColor: colors.bg, borderColor: colors.line }]}
                onPress={() => onAnswer(o)}
              >
                <Text style={[s.optText, { color: colors.text }]}>{o}</Text>
              </Pressable>
            ))}
          </View>
          <Pressable onPress={onDismiss} style={s.skip}>
            <Text style={[s.skipText, { color: colors.subtext }]}>先不用</Text>
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

const s = StyleSheet.create({
  backdrop: { flex: 1 },
  sheet: {
    borderTopLeftRadius: radius.lg,
    borderTopRightRadius: radius.lg,
    paddingHorizontal: 20,
    paddingTop: 10,
    gap: 14,
  },
  handle: { width: 36, height: 4, borderRadius: 2, alignSelf: 'center' },
  q: { fontSize: 16, fontWeight: '700', lineHeight: 24 },
  opts: { gap: 10 },
  opt: {
    borderRadius: radius.full,
    paddingVertical: 12,
    paddingHorizontal: 18,
    borderWidth: 1,
    alignItems: 'center',
  },
  optText: { fontSize: 15, fontWeight: '600' },
  skip: { alignItems: 'center', paddingVertical: 4 },
  skipText: { fontSize: 13 },
});
