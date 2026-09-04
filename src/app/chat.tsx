import { useEffect, useRef, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  FlatList,
  TextInput,
  Pressable,
  Switch,
  KeyboardAvoidingView,
  Platform,
  AppState,
} from 'react-native';
import { Image } from 'expo-image';
import { Redirect, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme, radius } from '@/constants/theme';
import { useStorage } from '@/hooks/use-storage';
import { Companion, DEFAULT_COMPANION } from '@/data/companions';
import { ChatMessage, CareSettings, DEFAULT_SETTINGS, Memory, Conversation } from '@/data/mock';
import { llmChat, llmChatStream, getLlmConfig } from '@/llm/client';
import { toLlmMessages, buildOpeningPrompt, buildDistillPrompt } from '@/llm/prompt';
import { storage } from '@/utils/storage';
import {
  runProactiveEngine,
  scheduleEmotionFollowup,
  cancelPendingForConversation,
} from '@/soul/engine';
import { openDrawer } from '@/components/AppDrawer';

function uid() {
  return `m${Date.now()}${Math.floor(Math.random() * 1e4)}`;
}

/** 对话后异步提炼记忆：值得记住的事写入回忆库 */
async function distillMemory(userText: string) {
  try {
    const raw = await llmChat(buildDistillPrompt(userText), 2048);
    if (!raw) return;
    const json = JSON.parse(raw.replace(/```json|```/g, '').trim());
    if (!json?.remember || !json.title) return;
    const memories = storage.get<Memory[]>('memories', []);
    const memory: Memory = {
      id: uid(),
      title: String(json.title).slice(0, 12),
      detail: String(json.detail ?? userText).slice(0, 80),
      category: ['event', 'like', 'date', 'note'].includes(json.category) ? json.category : 'note',
      createdAt: Date.now(),
      followUpAt:
        typeof json.followupDays === 'number' && json.followupDays > 0
          ? Date.now() + json.followupDays * 24 * 3600 * 1000
          : undefined,
      followUpDone: false,
    };
    storage.set('memories', [memory, ...memories]);
  } catch (e) {
    console.warn('[distill]', e);
  }
}

export default function ChatPage() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { colors, shadow } = useTheme();
  const [conversations, setConversations] = useStorage<Conversation[]>('conversations', []);
  const [settings, setSettings] = useStorage<CareSettings>('settings', DEFAULT_SETTINGS);
  const [input, setInput] = useState('');
  const [typing, setTyping] = useState(false);
  const [llmCfg] = useStorage<{ apiKey?: string } | null>('llm', null);
  const needKey = !llmCfg?.apiKey;
  const activeId = storage.get<string>('activeId', '');
  const conv = conversations.find((c) => c.id === activeId) ?? conversations[conversations.length - 1];
  const convId = conv?.id;
  const companion: Companion = conv?.companion ?? DEFAULT_COMPANION;
  const messages = conv?.messages ?? [];

  const listRef = useRef<FlatList<ChatMessage>>(null);
  const convsRef = useRef(conversations);
  convsRef.current = conversations; // render 时同步（处理外部变更）
  const busy = useRef(false);
  const streamRef = useRef('');

  // 权威副本同步提交：先更新 ref 再写 storage，避免 render 快照滞后导致流式消息丢失
  const commit = (next: Conversation[]) => {
    convsRef.current = next;
    setConversations(next);
  };
  const currentMessages = () =>
    (convsRef.current.find((c) => c.id === convId) ?? convsRef.current[convsRef.current.length - 1])?.messages ?? [];

  const scrollToEnd = () => {
    setTimeout(() => listRef.current?.scrollToEnd({ animated: true }), 80);
  };

  const updateMessages = (next: ChatMessage[]) => {
    if (!convId) return;
    commit(convsRef.current.map((c) => (c.id === convId ? { ...c, messages: next, lastTs: Date.now() } : c)));
  };

  /** 让伙伴说话（所有内容均由大模型生成，流式逐句冒出） */
  const companionSpeak = async (promptMsgs: ReturnType<typeof toLlmMessages>) => {
    if (busy.current) return;
    busy.current = true;
    setTyping(true);
    scrollToEnd();

    // 以最新会话消息为权威副本起步（含 send 刚写入的用户消息），后续用局部 draft 同步累加
    let draft = currentMessages();
    let msgId = '';
    let started = false;
    let thinkingAccum = '';
    let thinkingStarted = false;
    streamRef.current = '';

    const result = await llmChatStream(promptMsgs, (delta) => {
      // 正文 delta
      if (!started) {
        started = true;
        msgId = uid();
        setTyping(false);
        draft = [...draft, { id: msgId, role: 'companion', text: '', ts: Date.now(), kind: 'chat' }];
        updateMessages(draft);
        scrollToEnd();
      }
      streamRef.current += delta;
      draft = draft.map((m) => (m.id === msgId ? { ...m, text: streamRef.current } : m));
      updateMessages(draft);
      scrollToEnd();
    }, (thinkingDelta) => {
      // 思考链 delta
      if (!thinkingStarted) {
        thinkingStarted = true;
        // 如果还没创建消息占位，先创建
        if (!started) {
          started = true;
          msgId = uid();
          setTyping(false);
          draft = [...draft, { id: msgId, role: 'companion', text: '', thinking: '', ts: Date.now(), kind: 'chat' }];
          updateMessages(draft);
          scrollToEnd();
        }
      }
      thinkingAccum += thinkingDelta;
      draft = draft.map((m) => (m.id === msgId ? { ...m, thinking: thinkingAccum } : m));
      updateMessages(draft);
      scrollToEnd();
    });

    busy.current = false;
    setTyping(false);

    const text = result?.text ?? null;
    const thinking = result?.thinking ?? null;

    // 失败或要求沉默：移除刚建的空占位消息
    if (!text || text.includes('SILENT')) {
      if (started) updateMessages(draft.filter((m) => m.id !== msgId));
      return;
    }
    // 兜底：用完整文本覆盖，确保不丢字
    if (started) updateMessages(draft.map((m) => (m.id === msgId ? { ...m, text, thinking: thinking ?? undefined } : m)));
    scrollToEnd();
  };

  useEffect(() => {
    // 第一次进入这段对话：让模型自己说第一句话
    if (!convId || messages.length > 0 || !getLlmConfig()) return;
    companionSpeak(buildOpeningPrompt(companion, storage.get<Memory[]>('memories', [])));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 进入聊天页时触发主动引擎检查
  useEffect(() => {
    void runProactiveEngine();
  }, []);

  // 离开聊天页 / App 退到后台：让 AI 看看刚结束的对话，决定要不要回访
  // （伤心 → 3~4 分钟内赶到；平和 → 2~4 小时后轻回访；道别 → 不打扰）
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'background') void scheduleEmotionFollowup();
    });
    return () => {
      sub.remove();
      void scheduleEmotionFollowup();
    };
  }, []);

  // 主界面就是聊天：一段对话都没有时，直接去创建伙伴
  if (conversations.length === 0) return <Redirect href="/companion" />;

  const send = (text?: string) => {
    const content = (text ?? input).trim();
    if (!content || !convId) return;
    if (!getLlmConfig()) {
      router.push('/settings');
      return;
    }
    // 对方回话了：所有候补主动消息（破冰/回访/问候）立即撤销
    void cancelPendingForConversation(convId);
    const userMsg: ChatMessage = { id: uid(), role: 'user', text: content, ts: Date.now(), kind: 'chat' };
    const next = [...currentMessages(), userMsg];
    updateMessages(next);
    setInput('');
    scrollToEnd();
    companionSpeak(toLlmMessages(companion, storage.get<Memory[]>('memories', []), next));
    distillMemory(content); // 后台异步记住值得记的事
  };

  const renderItem = ({ item }: { item: ChatMessage }) => {
    return <MessageBubble item={item} companion={companion} colors={colors} />;
  };

  return (
    <KeyboardAvoidingView
      style={{ flex: 1, backgroundColor: colors.bg }}
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
    >
      <View style={[styles.header, { paddingTop: insets.top + 10, backgroundColor: colors.card, borderBottomColor: colors.line }]}>
        <Pressable onPress={openDrawer} hitSlop={10} style={styles.backBtn}>
          <Text style={[styles.backIcon, { fontSize: 22, color: colors.text }]}>☰</Text>
        </Pressable>
        <Image source={companion.avatar} style={[styles.headerAvatar, { backgroundColor: colors.line }]} contentFit="cover" />
        <View style={{ flex: 1 }}>
          <Text style={[styles.headerName, { color: colors.text }]}>{companion.name || '未命名'}</Text>
          <Text style={[styles.headerStatus, { color: settings.quiet ? colors.subtext : colors.green }]}>
            {settings.quiet ? '安静陪伴中' : typing ? '正在输入…' : '一直在想你'}
          </Text>
        </View>
        <View style={styles.quietBox}>
          <Text style={[styles.quietLabel, { color: colors.subtext }]}>安静</Text>
          <Switch
            value={settings.quiet}
            onValueChange={(v) => setSettings({ ...settings, quiet: v })}
            trackColor={{ true: colors.primary, false: colors.line }}
            thumbColor="#fff"
          />
        </View>
      </View>

      {needKey && (
        <Pressable style={[styles.keyBanner, { backgroundColor: colors.primarySoft, borderBottomColor: colors.accent }]} onPress={() => router.push('/settings')}>
          <Text style={[styles.keyBannerText, { color: colors.primary }]}>
            🔑 它还没有大脑——去配置 API Key，让它真正开口说话
          </Text>
        </Pressable>
      )}

      <FlatList
        ref={listRef}
        style={{ flex: 1 }}
        data={messages}
        keyExtractor={(m) => m.id}
        renderItem={renderItem}
        contentContainerStyle={styles.list}
        onContentSizeChange={scrollToEnd}
        ListEmptyComponent={
          <View style={styles.empty}>
            <Text style={styles.emptyEmoji}>💬</Text>
            <Text style={[styles.emptyText, { color: colors.subtext }]}>
              {needKey
                ? '配置好 Key 之后\n它会主动对你说第一句话'
                : `${companion.name || '它'} 正在想第一句话…`}
            </Text>
          </View>
        }
        ListFooterComponent={
          typing ? (
            <View style={styles.bubbleRow}>
              <Image source={companion.avatar} style={[styles.bubbleAvatar, { backgroundColor: colors.line }]} contentFit="cover" />
              <View style={[styles.bubble, styles.bubbleCompanion, { backgroundColor: colors.card }]}>
                <Text style={[styles.typingDots, { color: colors.subtext }]}>● ● ●</Text>
              </View>
            </View>
          ) : null
        }
      />

      <View style={[styles.inputBar, { paddingBottom: insets.bottom + 8, backgroundColor: colors.card, borderTopColor: colors.line }]}>
        <TextInput
          style={[styles.input, { backgroundColor: colors.bg, color: colors.text }]}
          placeholder="和它说说话…"
          placeholderTextColor={colors.subtext}
          value={input}
          onChangeText={setInput}
          onSubmitEditing={() => send()}
          returnKeyType="send"
        />
        <Pressable style={[styles.sendBtn, { backgroundColor: colors.primary }]} onPress={() => send()}>
          <Text style={styles.sendText}>发送</Text>
        </Pressable>
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingBottom: 12,
    borderBottomWidth: 1,
  },
  backBtn: { width: 30, alignItems: 'center' },
  backIcon: { fontSize: 30, lineHeight: 32 },
  headerAvatar: { width: 42, height: 42, borderRadius: 21 },
  headerName: { fontSize: 17, fontWeight: '700' },
  headerStatus: { fontSize: 12, marginTop: 2 },
  quietBox: { alignItems: 'center', gap: 2 },
  quietLabel: { fontSize: 11 },
  keyBanner: {
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderBottomWidth: 1,
  },
  keyBannerText: { fontSize: 13, fontWeight: '600' },
  list: { padding: 16, gap: 12, flexGrow: 1 },
  empty: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12, paddingBottom: 80 },
  emptyEmoji: { fontSize: 48 },
  emptyText: { fontSize: 14, textAlign: 'center', lineHeight: 22 },
  bubbleRow: { flexDirection: 'row', alignItems: 'flex-end', gap: 8 },
  bubbleRowUser: { justifyContent: 'flex-end' },
  bubbleAvatar: { width: 32, height: 32, borderRadius: 16 },
  bubble: { maxWidth: '75%', borderRadius: radius.lg, paddingHorizontal: 14, paddingVertical: 10 },
  bubbleUser: { borderBottomRightRadius: 4 },
  bubbleCompanion: { borderBottomLeftRadius: 4 },
  bubbleText: { fontSize: 15, lineHeight: 22 },
  proactiveTag: { fontSize: 11, fontWeight: '600', marginBottom: 4 },
  thinkingToggle: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 4,
    paddingHorizontal: 8,
    borderRadius: radius.sm,
    borderWidth: 1,
    marginBottom: 4,
  },
  thinkingToggleText: { fontSize: 11, fontWeight: '600' },
  thinkingText: {
    fontSize: 12,
    lineHeight: 18,
    padding: 10,
    borderRadius: radius.sm,
    marginBottom: 8,
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
  },
  typingDots: { fontSize: 12, letterSpacing: 2 },
  inputBar: {
    flexDirection: 'row',
    gap: 10,
    paddingHorizontal: 14,
    paddingTop: 10,
    borderTopWidth: 1,
  },
  input: {
    flex: 1,
    borderRadius: radius.full,
    paddingHorizontal: 16,
    paddingVertical: 10,
    fontSize: 15,
  },
  sendBtn: {
    borderRadius: radius.full,
    paddingHorizontal: 20,
    justifyContent: 'center',
  },
  sendText: { color: '#fff', fontSize: 15, fontWeight: '700' },
});

// ─── 消息气泡组件（独立组件让每个气泡有自己的 thinking 展开状态） ───

function MessageBubble({ item, companion, colors }: {
  item: ChatMessage;
  companion: Companion;
  colors: ReturnType<typeof useTheme>['colors'];
}) {
  const isUser = item.role === 'user';
  const isProactive = item.kind === 'proactive';
  const [showThinking, setShowThinking] = useState(false);

  return (
    <View style={[styles.bubbleRow, isUser && styles.bubbleRowUser]}>
      {!isUser && <Image source={companion.avatar} style={[styles.bubbleAvatar, { backgroundColor: colors.line }]} contentFit="cover" />}
      <View style={[
        styles.bubble,
        isUser
          ? [styles.bubbleUser, { backgroundColor: colors.primary }]
          : [styles.bubbleCompanion, { backgroundColor: colors.card, borderWidth: isProactive ? 1 : 0, borderColor: isProactive ? colors.blue : 'transparent' }],
      ]}>
        {isProactive && <Text style={[styles.proactiveTag, { color: colors.blue }]}>💭 它主动找你的</Text>}

        {/* 思考链：可折叠展示 */}
        {item.thinking && (
          <>
            <Pressable onPress={() => setShowThinking(!showThinking)} style={[styles.thinkingToggle, { borderColor: colors.line }]}>
              <Text style={[styles.thinkingToggleText, { color: colors.subtext }]}>
                {showThinking ? '▼' : '▶'} 🤔 思考过程
              </Text>
            </Pressable>
            {showThinking && (
              <Text style={[styles.thinkingText, { color: colors.subtext, backgroundColor: colors.bg }]}>
                {item.thinking}
              </Text>
            )}
          </>
        )}

        <Text style={[styles.bubbleText, { color: isUser ? '#fff' : colors.text }]}>{item.text}</Text>
      </View>
    </View>
  );
}
