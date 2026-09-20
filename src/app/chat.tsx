import { useEffect, useRef, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  FlatList,
  TextInput,
  Pressable,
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
import { ChatMessage, Memory, Conversation } from '@/data/mock';
import { llmChat, llmChatStream, getLlmConfig } from '@/llm/client';
import { toLlmMessages, buildOpeningPrompt, buildDistillPrompt } from '@/llm/prompt';
import { storage } from '@/utils/storage';
import {
  runProactiveEngine,
  scheduleEmotionFollowup,
  scheduleAiTimer,
  cancelPendingForConversation,
  deliverScheduled,
} from '@/soul/engine';
import { openDrawer } from '@/components/AppDrawer';
import { PollSheet } from '@/components/PollSheet';

function uid() {
  return `m${Date.now()}${Math.floor(Math.random() * 1e4)}`;
}

/**
 * 解析回复末尾的【问一问】选择题：
 * 有问题且 ≥2 个选项 → 拆出 poll，正文去掉这一段；格式不完整 → 只把这一段藏起来不显示。
 * 流式过程中也安全：标记没到齐时只是暂时藏住，不会闪出半成品。
 */
function parsePoll(text: string): { clean: string; poll?: { question: string; options: string[] } } {
  const idx = text.lastIndexOf('【问一问】');
  if (idx === -1) return { clean: text };
  const head = text.slice(0, idx).replace(/\s+$/, '');
  const tail = text.slice(idx + '【问一问】'.length).trim();
  const parts = tail.split('|').map((p) => p.trim()).filter(Boolean);
  const question = parts[0]?.replace(/[?？\s]*$/, '');
  const options = parts.slice(1, 5);
  if (!question || options.length < 2) return { clean: head };
  return { clean: head, poll: { question, options } };
}

/**
 * 解析回复末尾的【定时】分钟数|内容——AI 自己调用定时器主动发消息。
 * 规则同【问一问】：格式不完整就把这一段藏起来不显示（流式期间不闪半成品）。
 */
function parseTimer(text: string): { clean: string; timer?: { minutes: number; text: string } } {
  const idx = text.lastIndexOf('【定时】');
  if (idx === -1) return { clean: text };
  const head = text.slice(0, idx).replace(/\s+$/, '');
  const tail = text.slice(idx + '【定时】'.length).trim();
  const m = tail.match(/^(\d+)\s*[|｜]\s*([\s\S]+)$/);
  if (!m) return { clean: head };
  const minutes = parseInt(m[1], 10);
  const body = m[2].trim();
  if (!Number.isFinite(minutes) || minutes < 1 || !body) return { clean: head };
  return { clean: head, timer: { minutes, text: body } };
}

/** 末尾指令统一解析：先剥【定时】再剥【问一问】（两者可共存，顺序无关） */
function parseDirectives(text: string): {
  clean: string;
  poll?: { question: string; options: string[] };
  timer?: { minutes: number; text: string };
} {
  const t = parseTimer(text);
  const p = parsePoll(t.clean);
  return { clean: p.clean, poll: p.poll, timer: t.timer };
}

/** 对话后异步提炼记忆：值得记住的事写入回忆库 */
async function distillMemory(userText: string) {
  try {
    // 纯机械的 JSON 提炼任务：关思考（思维链会挤占输出预算导致 JSON 截断丢失记忆），
    // 陪伴对话的深度思考不受影响
    const raw = await llmChat(buildDistillPrompt(userText), 2048, false);
    if (!raw) return;
    const cleaned = raw.replace(/```json|```/g, '').trim();
    // 模型偶尔在 JSON 前后带闲话：抠出第一个 {...} 再解析，别整段失败
    const braceMatch = cleaned.match(/\{[\s\S]*\}/);
    const json = JSON.parse(braceMatch ? braceMatch[0] : cleaned);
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
  // 粘底：用户往上翻历史时置 false，流式增量不再把视图拽回底部
  const userAtBottom = useRef(true);

  // 权威副本同步提交：先更新 ref 再写 storage，避免 render 快照滞后导致流式消息丢失
  const commit = (next: Conversation[]) => {
    convsRef.current = next;
    setConversations(next);
  };
  const currentMessages = () =>
    (convsRef.current.find((c) => c.id === convId) ?? convsRef.current[convsRef.current.length - 1])?.messages ?? [];

  // force=true 用于「用户自己发消息」这类明确动作；流式增量只在用户贴着底部时才跟随
  const scrollToEnd = (force = false) => {
    if (!force && !userAtBottom.current) return;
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
      // 流式期间就把【问一问】/【定时】段藏起来，不让半成品闪出来
      draft = draft.map((m) => (m.id === msgId ? { ...m, text: parseDirectives(streamRef.current).clean } : m));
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
    // 兜底：用完整文本覆盖，确保不丢字；末尾指令拆走：
    // 【问一问】→ 底部弹层选择题；【定时】→ AI 自己上的定时器，挂系统通知到点送达
    const parsed = parseDirectives(text ?? '');
    if (parsed.timer && convId) {
      void scheduleAiTimer(convId, parsed.timer.minutes, parsed.timer.text);
    }
    if (started)
      updateMessages(
        draft.map((m) =>
          m.id === msgId ? { ...m, text: parsed.clean, thinking: thinking ?? undefined, poll: parsed.poll } : m
        )
      );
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
  // 回到前台：把后台期间到点的主动消息立刻送达进对话（哪怕用户没点通知）
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'background') void scheduleEmotionFollowup();
      if (state === 'active') void deliverScheduled();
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
    scrollToEnd(true);
    companionSpeak(toLlmMessages(companion, storage.get<Memory[]>('memories', []), next));
    distillMemory(content); // 后台异步记住值得记的事
  };

  const renderItem = ({ item }: { item: ChatMessage }) => {
    return <MessageBubble item={item} companion={companion} colors={colors} />;
  };

  // 最近一条带【问一问】的 AI 消息 → 底部弹层选择题；点选/收起后去掉 poll，不再弹
  const lastMsg = messages[messages.length - 1];
  const activePoll = lastMsg?.role === 'companion' && lastMsg.poll ? lastMsg : null;
  const dismissPoll = (msgId: string) => {
    updateMessages(currentMessages().map((m) => (m.id === msgId ? { ...m, poll: undefined } : m)));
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
          {typing && <Text style={[styles.headerStatus, { color: colors.subtext }]}>正在输入…</Text>}
        </View>
        <Pressable onPress={() => router.push('/companion')} hitSlop={10} style={styles.newBtn}>
          <Text style={[styles.newBtnText, { color: colors.primary }]}>＋</Text>
        </Pressable>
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
        onContentSizeChange={() => scrollToEnd()}
        onScroll={(e) => {
          // 距底部 100px 内算「贴着底部」，流式期间继续跟随；往上翻了就不再拽
          const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
          userAtBottom.current = contentSize.height - layoutMeasurement.height - contentOffset.y < 100;
        }}
        scrollEventThrottle={80}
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
        <Pressable style={[styles.sendBtn, { backgroundColor: colors.btn }]} onPress={() => send()}>
          <Text style={[styles.sendText, { color: colors.onPrimary }]}>发送</Text>
        </Pressable>
      </View>

      {/* AI 弹选项问你：底部滑出的选择题，点选项即作为你的回复发出 */}
      <PollSheet
        msg={activePoll}
        onAnswer={(o) => {
          if (activePoll) dismissPoll(activePoll.id);
          send(o);
        }}
        onDismiss={() => activePoll && dismissPoll(activePoll.id)}
      />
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
  newBtn: { width: 34, height: 34, alignItems: 'center', justifyContent: 'center' },
  newBtnText: { fontSize: 26, lineHeight: 30, fontWeight: '600' },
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
  sendText: { fontSize: 15, fontWeight: '700' },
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
          ? [styles.bubbleUser, { backgroundColor: colors.btn }]
          : [styles.bubbleCompanion, { backgroundColor: colors.card, borderWidth: isProactive ? 1 : 0, borderColor: isProactive ? colors.blue : 'transparent' }],
      ]}>
        {isProactive && <Text style={[styles.proactiveTag, { color: colors.blue }]}>💭 它主动找你的</Text>}

        {/* 思考链：可折叠展示 */}
        {item.thinking && (
          <>
            <Pressable onPress={() => setShowThinking(!showThinking)} style={[styles.thinkingToggle, { borderColor: colors.line }]}>
              <Text style={[styles.thinkingToggleText, { color: colors.subtext }]}>
                {showThinking ? '▼' : '▶'} think
              </Text>
            </Pressable>
            {showThinking && (
              <Text style={[styles.thinkingText, { color: colors.subtext, backgroundColor: colors.bg }]}>
                {item.thinking}
              </Text>
            )}
          </>
        )}

        <Text style={[styles.bubbleText, { color: isUser ? colors.onPrimary : colors.text }]}>{item.text}</Text>
      </View>
    </View>
  );
}
