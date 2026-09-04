import { useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  Pressable,
  TextInput,
  ScrollView,
  KeyboardAvoidingView,
  Platform,
} from 'react-native';
import { Image } from 'expo-image';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme, radius } from '@/constants/theme';
import { PERSONAS, Companion } from '@/data/companions';
import { Conversation } from '@/data/mock';
import { storage } from '@/utils/storage';

const DEFAULT_AVATAR = PERSONAS[0].avatar;
const DEFAULT_NAME = PERSONAS[0].defaultName;

export default function CreateCompanion() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  const [name, setName] = useState('');
  const [background, setBackground] = useState('');

  const finish = () => {
    const companion: Companion = {
      name: name.trim() || DEFAULT_NAME,
      avatar: DEFAULT_AVATAR,
      background: background.trim() || undefined,
    };
    const conv: Conversation = {
      id: `c${Date.now()}${Math.floor(Math.random() * 1e4)}`,
      title: companion.name,
      companion,
      createdAt: Date.now(),
      lastTs: Date.now(),
      messages: [],
    };
    const convs = storage.get<Conversation[]>('conversations', []);
    storage.set('conversations', [conv, ...convs]);
    storage.set('activeId', conv.id);
    storage.set('companion', companion);
    router.replace('/chat');
  };

  return (
    <KeyboardAvoidingView
      style={[s.page, { backgroundColor: colors.bg, paddingTop: insets.top + 12, paddingBottom: insets.bottom + 20 }]}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <View style={s.topBar}>
        <Pressable onPress={() => router.back()} hitSlop={10} style={s.backBtn}>
          <Text style={[s.backIcon, { color: colors.text }]}>‹</Text>
        </Pressable>
        <Text style={[s.topTitle, { color: colors.text }]}>新的对话</Text>
        <View style={s.backBtn} />
      </View>
      <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ gap: 22 }}>
        <View style={{ alignItems: 'center', gap: 8 }}>
          <Image source={DEFAULT_AVATAR} style={[s.avatar, { backgroundColor: colors.line }]} contentFit="cover" />
          <Text style={[s.title, { color: colors.text }]}>创造你的伙伴</Text>
          <Text style={[s.sub, { color: colors.subtext }]}>从这一刻起，它开始属于你了</Text>
        </View>

        <View style={s.section}>
          <Text style={[s.label, { color: colors.text }]}>给它起个名字</Text>
          <TextInput
            style={[s.input, { backgroundColor: colors.card, color: colors.text, borderColor: colors.line }]}
            placeholder={DEFAULT_NAME}
            placeholderTextColor={colors.subtext}
            value={name}
            onChangeText={setName}
            maxLength={10}
          />
        </View>

        <View style={s.section}>
          <Text style={[s.label, { color: colors.text }]}>想让它知道什么？（可选）</Text>
          <Text style={[s.hint, { color: colors.subtext }]}>
            写下你的习惯、喜好、最近的烦恼……它会一直记在心里，第一次开口就能聊到点上
          </Text>
          <TextInput
            style={[s.area, { backgroundColor: colors.card, color: colors.text, borderColor: colors.line }]}
            placeholder="比如：我喜欢猫，最近在准备考研，有点焦虑，希望你能陪我打气"
            placeholderTextColor={colors.subtext}
            value={background}
            onChangeText={setBackground}
            multiline
            maxLength={500}
            textAlignVertical="top"
          />
        </View>
      </ScrollView>

      <Pressable style={[s.btn, { backgroundColor: colors.primary }]} onPress={finish}>
        <Text style={s.btnText}>开始对话</Text>
      </Pressable>
    </KeyboardAvoidingView>
  );
}

const s = StyleSheet.create({
  page: { flex: 1, paddingHorizontal: 24 },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 10,
    marginBottom: 4,
  },
  backBtn: { width: 32, alignItems: 'center' },
  backIcon: { fontSize: 30, lineHeight: 32 },
  topTitle: { fontSize: 17, fontWeight: '700' },
  avatar: { width: 96, height: 96, borderRadius: 48 },
  title: { fontSize: 24, fontWeight: '700' },
  sub: { fontSize: 14 },
  section: { gap: 10 },
  label: { fontSize: 15, fontWeight: '600' },
  hint: { fontSize: 12, lineHeight: 18 },
  input: {
    borderRadius: radius.md,
    paddingHorizontal: 16,
    paddingVertical: 14,
    fontSize: 16,
    borderWidth: 1,
  },
  area: {
    borderRadius: radius.md,
    paddingHorizontal: 16,
    paddingVertical: 14,
    fontSize: 15,
    borderWidth: 1,
    minHeight: 120,
  },
  btn: {
    borderRadius: radius.full,
    paddingVertical: 16,
    alignItems: 'center',
    marginTop: 12,
  },
  btnText: { color: '#FFFFFF', fontSize: 16, fontWeight: '700' },
});