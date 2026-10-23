import { useEffect, useMemo, useRef, useState } from 'react';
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
import { Companion, sanitizeCompanion } from '@/data/companions';
import { ChatMessage, Memory, Conversation } from '@/data/mock';
import { llmChat, llmChatStream, getLlmConfig, LlmMessage, StreamCtl } from '@/llm/client';
import {
  toLlmMessages,
  buildOpeningPrompt,
  buildDistillPrompt,
  buildCompactPrompt,
  planCompactSlice,
} from '@/llm/prompt';
import { pickImages } from '@/utils/images';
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

const MULTI_DELIM = '【下一条】';
const MAX_SEGMENTS = 5; // 用户定的上限：连发最多 5 条
const EMPTY_MESSAGES: ChatMessage[] = []; // 稳定空数组引用：?? [] 每渲染换身份会打穿 useMemo/FlatList
const compactingConvIds = new Set<string>(); // 防止同一会话并发触发两次后台 Compact

/** 正文按【下一条】拆成连发气泡；超上限并进最后一条（流式期间同样生效，防气泡数失控） */
function splitSegments(text: string): string[] {
  let segs = text
    .split(MULTI_DELIM)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  if (segs.length > MAX_SEGMENTS) {
    segs = [...segs.slice(0, MAX_SEGMENTS - 1), segs.slice(MAX_SEGMENTS - 1).join('\n\n')];
  }
  return segs.length > 0 ? segs : [''];
}

/** 流式期间藏住文末半截【下一条】，不闪半成品标记 */
function maskPartialDelim(text: string): string {
  for (let k = Math.min(MULTI_DELIM.length - 1, text.length); k >= 1; k--) {
    if (text.endsWith(MULTI_DELIM.slice(0, k))) return text.slice(0, -k);
  }
  return text;
}

/** 消息里是否带 image_url 部件（用于判断失败是否可能是不支持多模态） */
function hasImageParts(msgs: LlmMessage[]): boolean {
  return msgs.some((m) => Array.isArray(m.content) && m.content.some((p) => p.type === 'image_url'));
}

/** 把多模态消息降级成纯文本（图片换成一句说明），给不支持看图的重试一次用 */
function stripImageParts(msgs: LlmMessage[]): LlmMessage[] {
  return msgs.map((m) => {
    if (!Array.isArray(m.content)) return m;
    const text = m.content
      .map((p) => (p.type === 'text' ? p.text : '（TA 发了一张图片）'))
      .join('\n');
    return { ...m, content: text };
  });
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
  // 旧数据消毒：字面 "null"/空名字、缺头像 → 回退默认（否则标题栏显示 "null"、头像灰圆）
  const companion: Companion = sanitizeCompanion(conv?.companion);
  // 流式气泡只活在 React state（liveOverlay）里，渲染层与存储消息合并；
  // doFinish/失败/退后台才写一次 storage——不再每 40ms 重写整个会话 JSON
  const [liveOverlay, setLiveOverlay] = useState<ChatMessage[] | null>(null);
  const [streaming, setStreaming] = useState(false); // 生成中：发送按钮切成停止按钮
  const storedMessages = conv?.messages ?? EMPTY_MESSAGES;
  const messages = useMemo(() => {
    if (!liveOverlay) return storedMessages;
    const ids = new Set(liveOverlay.map((m) => m.id));
    return [...storedMessages.filter((m) => !ids.has(m.id)), ...liveOverlay];
  }, [storedMessages, liveOverlay]);

  const listRef = useRef<FlatList<ChatMessage>>(null);
  const convsRef = useRef(conversations);
  convsRef.current = conversations; // render 时同步（处理外部变更）
  const busy = useRef(false);
  const streamRef = useRef('');
  // 粘底：用户往上翻历史时置 false，流式增量不再把视图拽回底部
  const userAtBottom = useRef(true);
  const [pendingImages, setPendingImages] = useState<string[]>([]);
  const [liveId, setLiveId] = useState(''); // 正在流式的气泡首条 id：思考链自动展开
  const overlayRef = useRef<ChatMessage[] | null>(null); // liveOverlay 镜像：退后台/离开页面时 flushLive 用
  const liveStopRef = useRef<(() => void) | null>(null); // 停止按钮处理器：中止流或跳过放字动画
  const flushLiveRef = useRef<() => void>(() => {}); // flushLive 最新闭包（AppState effect 空依赖，靠 ref 拿）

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

  /**
   * 后台静默增量 Compact：
   * 当滑出 30 条窗口的未压缩消息攒满阈值（8 条）时，关思考模式在后台浓缩进 compactSummary。
   * 落盘时只更新 compactSummary 与 compactedCount，绝不覆盖并发新增的 messages。
   */
  const compactConversation = async (targetId?: string) => {
    const id = targetId ?? convId;
    if (!id || compactingConvIds.has(id) || !getLlmConfig()) return;
    const target = convsRef.current.find((c) => c.id === id);
    if (!target) return;
    const hasSummary = !!(target.compactSummary && target.compactSummary.trim());
    const startIdx = hasSummary ? (target.compactedCount ?? 0) : 0;
    const plan = planCompactSlice(target.messages ?? [], startIdx);
    if (!plan) return;

    compactingConvIds.add(id);
    try {
      const raw = await llmChat(buildCompactPrompt(target.compactSummary, plan.toCompact), 1024, false);
      const summary = raw?.trim();
      if (!summary) return;
      commit(
        convsRef.current.map((c) =>
          c.id === id
            ? { ...c, compactSummary: summary.slice(0, 500), compactedCount: plan.nextCompactedCount }
            : c
        )
      );
    } catch (e) {
      console.warn('[compact]', e);
    } finally {
      compactingConvIds.delete(id);
    }
  };

  // 流式气泡不落盘：退后台/离开页面前把半句气泡写进 storage，
  // 否则主动引擎看到的最后一条是你的话，会误判「TA还没回」多排一次回访
  const flushLive = () => {
    const overlay = overlayRef.current;
    if (!overlay || overlay.length === 0) return;
    const ids = new Set(overlay.map((m) => m.id));
    updateMessages([...currentMessages().filter((m) => !ids.has(m.id)), ...overlay]);
  };
  flushLiveRef.current = flushLive; // 每渲染同步，空依赖的 effect 里拿最新闭包

  /**
   * 让伙伴说话（所有内容均由大模型生成）。
   * 展示节奏：思考链流式实时可见（流式期间自动展开）；正文先攒够 50 字再匀速放出；
   * 【下一条】把一次回复拆成连发气泡（上限 5 条）。
   * 落盘策略：流式期间气泡只是 React state（liveOverlay），收尾/失败/退后台才写一次 storage。
   * 失败会真实重试一次（网络抖动/端点不支持多模态/半句中断）；用户按停止则收回不重试。
   * preLocked=true：send() 已在读图窗口期提前上锁 busy，跳过重复检查。
   */
  const companionSpeak = async (promptMsgs: LlmMessage[], preLocked = false) => {
    if (!preLocked && busy.current) return;
    busy.current = true;
    setTyping(true);
    setStreaming(true);
    scrollToEnd();

    const ctl: StreamCtl = {};
    const groupId = uid();
    const replyTs = Date.now();
    const segIds: string[] = [];
    let thinkingAccum = '';
    let finalThinking = '';
    let started = false; // 回复气泡是否已上屏（思考链到了，或正文开始放）
    let streamEnded = false;
    let finished = false;
    let pendingClean = ''; // 解析掉指令后的正文全文（展示源）
    let shown = 0; // 匀速已放出的字数
    let paintedShown = 0; // 上一拍已绘制的字数（脏检查，无变化不重绘）
    let paintedThinking = ''; // 上一拍已绘制的思考链
    let finalParsed: ReturnType<typeof parseDirectives> | null = null;
    let safety: ReturnType<typeof setTimeout> | null = null;
    streamRef.current = '';

    /** 唯一落盘口：以 storage 最新状态为底替换本函数建的气泡（flushLive 落过的半句也一并清掉） */
    const commitMsgs = (msgs: ChatMessage[]) => {
      const mine = new Set(segIds);
      updateMessages([...currentMessages().filter((m) => !mine.has(m.id)), ...msgs]);
    };

    /** 由展示文本生成本次回复的连发气泡：思考链挂第一条，poll 挂最终版最后一条 */
    const segMessages = (
      displayed: string,
      opts: { thinking?: string; poll?: { question: string; options: string[] }; final?: boolean }
    ): ChatMessage[] => {
      const segs = splitSegments(displayed);
      return segs.map((text, i) => ({
        id: segIds[i] ?? (segIds[i] = uid()),
        role: 'companion' as const,
        text,
        ts: replyTs,
        kind: 'chat' as const,
        group: groupId,
        thinking: i === 0 ? opts.thinking : undefined,
        poll: opts.final && i === segs.length - 1 ? opts.poll : undefined,
      }));
    };

    /** 流式绘制：纯 React state，零落盘；overlayRef 镜像供退后台时 flushLive */
    const paint = (displayed: string, thinking?: string) => {
      if (finished) return;
      if (!started) {
        started = true;
        setTyping(false);
      }
      const msgs = segMessages(displayed, { thinking });
      overlayRef.current = msgs;
      setLiveId(msgs[0]?.id ?? '');
      setLiveOverlay(msgs);
      scrollToEnd();
    };

    const cleanup = () => {
      finished = true;
      clearInterval(pace);
      if (safety) clearTimeout(safety);
      setLiveId('');
      overlayRef.current = null;
      setLiveOverlay(null);
      busy.current = false;
      setStreaming(false);
      setTyping(false);
      liveStopRef.current = null;
    };

    const doFinish = () => {
      if (finished || !finalParsed) return;
      const msgs = segMessages(finalParsed.clean, {
        thinking: finalThinking || undefined,
        poll: finalParsed.poll,
        final: true,
      });
      // 极端情况：正文空白且没有 poll 也没有思考链——不留空气泡（已 flush 落盘的半句也一并撤掉）
      const meaningful = msgs.some((m) => m.text || m.poll || m.thinking);
      commitMsgs(meaningful ? msgs : []); // 整个流式过程就这一次正常落盘
      cleanup();
      scrollToEnd();
      if (meaningful) void compactConversation(convId);
    };

    // 停止按钮：流中途 → 中止并收回气泡；流已完只剩放字动画 → 立即收尾（不再丢弃）
    liveStopRef.current = () => {
      ctl.aborted = true;
      ctl.cancel?.();
      if (streamEnded && finalParsed) doFinish();
    };

    // 匀速放字：先攒 50 字再开始（40ms/字）；积压太多稍微追；流结束后快速收尾。
    // 思考链不逐 delta 绘制：delta 只累积，由这里按拍脏检查统一上屏，无变化零开销
    const pace = setInterval(() => {
      if (finished) return;
      const pendingLen = pendingClean.length;
      if (shown < pendingLen && (streamEnded || pendingLen >= 50)) {
        const backlog = pendingLen - shown;
        shown = Math.min(pendingLen, shown + (streamEnded ? 8 : backlog > 150 ? 3 : 1));
      }
      if (shown !== paintedShown || thinkingAccum !== paintedThinking) {
        paintedShown = shown;
        paintedThinking = thinkingAccum;
        paint(pendingClean.slice(0, shown), thinkingAccum || undefined);
        return;
      }
      if (streamEnded && finalParsed && shown >= pendingLen) doFinish();
    }, 40);

    const onDelta = (delta: string) => {
      // 正文 delta：只累积展示源，上屏交给匀速节奏
      streamRef.current += delta;
      pendingClean = maskPartialDelim(parseDirectives(streamRef.current).clean);
    };
    const onThinking = (thinkingDelta: string) => {
      // 思考链 delta：只累积，40ms interval 会脏检查后实时上屏（展开可见）
      thinkingAccum += thinkingDelta;
    };

    // 重试前整体复位（segIds/groupId 保留：气泡 id 稳定，列表不闪）
    const resetForRetry = () => {
      streamRef.current = '';
      pendingClean = '';
      shown = 0;
      paintedShown = 0;
      paintedThinking = '';
      thinkingAccum = '';
      started = false;
      overlayRef.current = null;
      setLiveOverlay(null);
      setLiveId('');
      setTyping(true);
    };

    let result = await llmChatStream(promptMsgs, onDelta, onThinking, { ctl });
    // 失败只重试一次：网络抖动、端点不支持多模态（4xx）、半句中断（done=false）都重新真实生成，
    // 不是模板兜底；用户手动停止不重试。第一次的半句留作最后保底
    const a1Text = result && !result.done ? result.text : null;
    const a1Thinking = result && !result.done ? result.thinking : null;
    if ((!result?.text || !result.done) && !ctl.aborted) {
      resetForRetry();
      result = await llmChatStream(
        hasImageParts(promptMsgs) ? stripImageParts(promptMsgs) : promptMsgs,
        onDelta,
        onThinking,
        { ctl }
      );
    }

    streamEnded = true;
    const text = result?.text ?? a1Text;
    finalThinking = result?.thinking ?? (thinkingAccum || a1Thinking || '');

    // 失败、手动停止或要求沉默：收回气泡（含 flushLive 可能已落盘的半句）
    if (!text || text.includes('SILENT')) {
      if (ctl.aborted) console.log('[companionSpeak] 用户停止了生成');
      commitMsgs([]);
      cleanup();
      return;
    }
    // 兜底：用完整文本覆盖，确保不丢字；末尾指令拆走：
    // 【问一问】→ 底部弹层选择题；【定时】→ AI 自己上的定时器，挂系统通知到点送达
    // clean 再过一遍 maskPartialDelim：半句保底文本（a1Text）结尾可能挂着半截【下一条】
    const parsed = parseDirectives(text);
    finalParsed = { ...parsed, clean: maskPartialDelim(parsed.clean) };
    pendingClean = finalParsed.clean;
    if (finalParsed.timer && convId) {
      void scheduleAiTimer(convId, finalParsed.timer.minutes, finalParsed.timer.text);
    }
    // 剩下的字由匀速节奏收完；万一 interval 被后台节流卡住，15 秒兜底强收
    safety = setTimeout(doFinish, 15000);
  };

  useEffect(() => {
    // 第一次进入这段对话：让模型自己说第一句话
    if (!convId || messages.length > 0 || !getLlmConfig()) return;
    void buildOpeningPrompt(companion, storage.get<Memory[]>('memories', [])).then((p) => companionSpeak(p));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 进入聊天页时触发主动引擎检查，并对已超长的老会话按需后台 Compact
  useEffect(() => {
    void runProactiveEngine();
    void compactConversation(convId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 离开聊天页 / App 退到后台：让 AI 看看刚结束的对话，决定要不要回访
  // （伤心 → 3~4 分钟内赶到；平和 → 2~4 小时后轻回访；道别 → 不打扰）
  // 回到前台：把后台期间到点的主动消息立刻送达进对话（哪怕用户没点通知）
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      // 退后台先把流式中的半句落盘：否则引擎看到的最后一条是你的话，会误判「TA还没回」
      if (state === 'background') {
        flushLiveRef.current();
        void scheduleEmotionFollowup();
      }
      if (state === 'active') void deliverScheduled();
    });
    return () => {
      sub.remove();
      flushLiveRef.current(); // 离开聊天页同理：半句先落盘再交给引擎判断
      void scheduleEmotionFollowup();
    };
  }, []);

  // 主界面就是聊天：一段对话都没有时，直接去创建伙伴
  if (conversations.length === 0) return <Redirect href="/companion" />;

  const send = async (text?: string) => {
    if (busy.current) return; // 生成中不收新消息（此时发送键已切成停止键，键盘发送键也走这里）
    const content = (text ?? input).trim();
    const imgs = pendingImages;
    if ((!content && imgs.length === 0) || !convId) return;
    if (!getLlmConfig()) {
      router.push('/settings');
      return;
    }
    // 对方回话了：所有候补主动消息（破冰/回访/问候）立即撤销
    void cancelPendingForConversation(convId);
    const userMsg: ChatMessage = {
      id: uid(),
      role: 'user',
      text: content,
      ts: Date.now(),
      kind: 'chat',
      images: imgs.length > 0 ? imgs : undefined,
    };
    const next = [...currentMessages(), userMsg];
    updateMessages(next);
    setInput('');
    setPendingImages([]);
    scrollToEnd(true);
    // 读图/组提示词可能耗时数百 ms（大图 base64）：窗口期先上锁，防连点第二条挤进来
    busy.current = true;
    setTyping(true);
    let promptMsgs: LlmMessage[] | null = null;
    try {
      const activeConv =
        convsRef.current.find((c) => c.id === convId) ?? convsRef.current[convsRef.current.length - 1];
      promptMsgs = await toLlmMessages(companion, storage.get<Memory[]>('memories', []), next, {
        compactSummary: activeConv?.compactSummary,
        compactedCount: activeConv?.compactedCount,
      });
    } catch (e) {
      console.warn('[send] 组装提示词失败', e);
    }
    if (!promptMsgs) {
      busy.current = false;
      setTyping(false);
      return;
    }
    companionSpeak(promptMsgs, true); // busy 已由 send 上锁，跳过重复检查
    if (content) distillMemory(content); // 后台异步记住值得记的事
  };

  /** 相册选图（最多 4 张）：缩略图挂在输入框上方，随下一条消息一起发出 */
  const attach = async () => {
    try {
      const uris = await pickImages(4 - pendingImages.length);
      if (uris.length > 0) setPendingImages((p) => [...p, ...uris].slice(0, 4));
    } catch (e) {
      console.warn('[attach]', e);
    }
  };

  const renderItem = ({ item, index }: { item: ChatMessage; index: number }) => {
    const prev = messages[index - 1];
    // 同一次回复拆出的连发气泡：第二条起藏头像、左对齐
    const grouped = !!item.group && prev?.role === 'companion' && prev.group === item.group;
    return <MessageBubble item={item} companion={companion} colors={colors} live={item.id === liveId} grouped={grouped} />;
  };

  // 最近一条带【问一问】的 AI 消息 → 底部弹层选择题；点选/收起后去掉 poll，不再弹
  const lastMsg = messages[messages.length - 1];
  const activePoll = lastMsg?.role === 'companion' && lastMsg.poll ? lastMsg : null;
  const dismissPoll = (msgId: string) => {
    updateMessages(currentMessages().map((m) => (m.id === msgId ? { ...m, poll: undefined } : m)));
  };

  // 安卓已设 softwareKeyboardLayoutMode=resize，KAV 的 height 模式会在键盘收起后
  // 残留一段高度、露出屏幕容器的白底（深色模式下一条白带）——安卓直接关掉 behavior
  return (
    <KeyboardAvoidingView
      style={{ flex: 1, backgroundColor: colors.bg }}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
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

      {/* 输入区整体跟页面同色（纯色切换），不再和页面差一层白 */}
      <View style={[styles.inputBarWrap, { paddingBottom: insets.bottom + 8, backgroundColor: colors.bg, borderTopColor: colors.line }]}>
        {pendingImages.length > 0 && (
          <View style={styles.pendingRow}>
            {pendingImages.map((uri, i) => (
              <View key={uri} style={styles.pendingWrap}>
                <Image source={{ uri }} style={styles.pendingThumb} contentFit="cover" />
                <Pressable
                  style={[styles.pendingRemove, { backgroundColor: colors.btn }]}
                  onPress={() => setPendingImages((p) => p.filter((_, j) => j !== i))}
                >
                  <Text style={[styles.pendingRemoveText, { color: colors.onPrimary }]}>✕</Text>
                </Pressable>
              </View>
            ))}
          </View>
        )}
        <View style={styles.inputBar}>
          <Pressable onPress={() => void attach()} hitSlop={8} style={styles.attachBtn}>
            <Text style={[styles.attachIcon, { color: colors.subtext }]}>🖼</Text>
          </Pressable>
          <TextInput
            style={[styles.input, { backgroundColor: colors.card, color: colors.text }]}
            placeholder="和它说说话…"
            placeholderTextColor={colors.subtext}
            value={input}
            onChangeText={setInput}
            onSubmitEditing={() => void send()}
            returnKeyType="send"
          />
          {streaming ? (
            <Pressable style={[styles.sendBtn, { backgroundColor: colors.red }]} onPress={() => liveStopRef.current?.()}>
              <Text style={[styles.sendText, { color: colors.onPrimary }]}>停止</Text>
            </Pressable>
          ) : (
            <Pressable style={[styles.sendBtn, { backgroundColor: colors.btn }]} onPress={() => void send()}>
              <Text style={[styles.sendText, { color: colors.onPrimary }]}>发送</Text>
            </Pressable>
          )}
        </View>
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
  inputBarWrap: { borderTopWidth: 1 },
  inputBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 14,
    paddingTop: 10,
  },
  pendingRow: { flexDirection: 'row', gap: 8, paddingHorizontal: 14, paddingTop: 10 },
  pendingWrap: { position: 'relative' },
  pendingThumb: { width: 56, height: 56, borderRadius: radius.sm },
  pendingRemove: {
    position: 'absolute',
    top: -6,
    right: -6,
    width: 20,
    height: 20,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pendingRemoveText: { fontSize: 11, fontWeight: '700' },
  attachBtn: { paddingHorizontal: 2, paddingVertical: 6 },
  attachIcon: { fontSize: 20, lineHeight: 24 },
  msgImages: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 6 },
  msgImage: { width: 110, height: 110, borderRadius: radius.sm },
  bubbleRowGrouped: { marginLeft: 40 },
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

function MessageBubble({ item, companion, colors, live, grouped }: {
  item: ChatMessage;
  companion: Companion;
  colors: ReturnType<typeof useTheme>['colors'];
  /** 正在流式：思考链自动展开看实时内容 */
  live?: boolean;
  /** 与上一条同属一次回复的连发气泡：藏头像、左对齐 */
  grouped?: boolean;
}) {
  const isUser = item.role === 'user';
  const isProactive = item.kind === 'proactive';
  const [showThinking, setShowThinking] = useState(false);
  const [manual, setManual] = useState(false); // 用户手动开合过后，自动展开/收起不再接管
  const hasThinking = !!item.thinking;
  // 流式期间自动展开思考链；流结束收回（历史气泡仍可随时手动展开）
  useEffect(() => {
    if (manual) return;
    if (live && hasThinking) setShowThinking(true);
    if (!live) setShowThinking(false);
  }, [live, hasThinking, manual]);

  return (
    <View style={[styles.bubbleRow, isUser && styles.bubbleRowUser, grouped && styles.bubbleRowGrouped]}>
      {!isUser && !grouped && <Image source={companion.avatar} style={[styles.bubbleAvatar, { backgroundColor: colors.line }]} contentFit="cover" />}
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
            <Pressable
              onPress={() => {
                setManual(true);
                setShowThinking(!showThinking);
              }}
              style={[styles.thinkingToggle, { borderColor: colors.line }]}
            >
              <Text style={[styles.thinkingToggleText, { color: colors.subtext }]}>
                {showThinking ? '▼' : '▶'} think{live ? '…' : ''}
              </Text>
            </Pressable>
            {showThinking && (
              <Text style={[styles.thinkingText, { color: colors.subtext, backgroundColor: colors.bg }]}>
                {item.thinking}
              </Text>
            )}
          </>
        )}

        {item.images && item.images.length > 0 && (
          <View style={styles.msgImages}>
            {item.images.slice(0, 4).map((uri) => (
              <Image key={uri} source={{ uri }} style={styles.msgImage} contentFit="cover" />
            ))}
          </View>
        )}
        {item.text ? (
          <Text style={[styles.bubbleText, { color: isUser ? colors.onPrimary : colors.text }]}>{item.text}</Text>
        ) : null}
      </View>
    </View>
  );
}
