import { View, Text, StyleSheet, Pressable } from 'react-native';
import { Image } from 'expo-image';
import { useTheme, radius } from '@/constants/theme';
import { ChatMessage } from '@/data/mock';

interface Props {
  message: ChatMessage;
  avatar: string;
  onReply: (m: ChatMessage) => void;
  onHug: (m: ChatMessage) => void;
  onLater: (m: ChatMessage) => void;
}

export function ProactiveCard({ message, avatar, onReply, onHug, onLater }: Props) {
  const { colors, isDark, shadow } = useTheme();

  const TYPE_LABEL: Record<string, { tag: string; color: string }> = {
    greeting: { tag: '定时问候', color: colors.gold },
    followup: { tag: '它还记得', color: colors.primary },
    emotion: { tag: '情绪关怀', color: colors.green },
    silence: { tag: '想你了', color: colors.purple },
    anniversary: { tag: '特别的日子', color: colors.blue },
    timer: { tag: '说到做到', color: colors.gold },
  };

  const meta = TYPE_LABEL[message.proactiveType ?? 'greeting'] ?? TYPE_LABEL.greeting;
  const pending = message.status === 'pending';

  return (
    <View style={[styles.card, { backgroundColor: colors.card, borderLeftColor: meta.color, ...shadow }]}>
      <View style={styles.header}>
        <Image source={avatar} style={[styles.avatar, { backgroundColor: colors.line }]} contentFit="cover" />
        <View style={[styles.tag, { backgroundColor: meta.color + '22' }]}>
          <Text style={[styles.tagText, { color: meta.color }]}>{meta.tag}</Text>
        </View>
        <Text style={[styles.time, { color: colors.subtext }]}>
          {new Date(message.ts).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}
        </Text>
      </View>
      <Text style={[styles.text, { color: colors.text }]}>{message.text}</Text>
      {pending ? (
        <View style={styles.actions}>
          <Pressable style={[styles.actionBtn, styles.primaryBtn, { backgroundColor: colors.btn }]} onPress={() => onReply(message)}>
            <Text style={[styles.primaryBtnText, { color: colors.onPrimary }]}>回复它</Text>
          </Pressable>
          <Pressable style={[styles.actionBtn, { backgroundColor: colors.bg }]} onPress={() => onHug(message)}>
            <Text style={[styles.actionText, { color: colors.subtext }]}>抱抱</Text>
          </Pressable>
          <Pressable style={[styles.actionBtn, { backgroundColor: colors.bg }]} onPress={() => onLater(message)}>
            <Text style={[styles.actionText, { color: colors.subtext }]}>稍后</Text>
          </Pressable>
        </View>
      ) : (
        <Text style={[styles.doneText, { color: colors.subtext }]}>{message.status === 'hugged' ? '🫂 已抱抱' : '稍后再聊'}</Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderRadius: radius.lg,
    padding: 16,
    gap: 10,
    borderLeftWidth: 4,
  },
  header: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  avatar: { width: 30, height: 30, borderRadius: 15 },
  tag: { borderRadius: radius.full, paddingHorizontal: 10, paddingVertical: 3 },
  tagText: { fontSize: 11, fontWeight: '700' },
  time: { marginLeft: 'auto', fontSize: 11 },
  text: { fontSize: 15, lineHeight: 23 },
  actions: { flexDirection: 'row', gap: 8, marginTop: 2 },
  actionBtn: {
    borderRadius: radius.full,
    paddingHorizontal: 14,
    paddingVertical: 7,
  },
  primaryBtn: {},
  primaryBtnText: { fontSize: 13, fontWeight: '700' },
  actionText: { fontSize: 13, fontWeight: '600' },
  doneText: { fontSize: 12 },
});
