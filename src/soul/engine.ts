import { storage } from '@/utils/storage';
import {
  ChatMessage,
  Memory,
  CareSettings,
  DEFAULT_SETTINGS,
  Conversation,
} from '@/data/mock';
import { Companion, DEFAULT_COMPANION, sanitizeCompanion } from '@/data/companions';
import { llmChatFull, getLlmConfig } from '@/llm/client';
import { buildProactivePrompt, buildFollowupTriagePrompt } from '@/llm/prompt';
import {
  ScheduledProactive,
  scheduleProactiveNotification,
  cancelProactiveNotification,
} from '@/notifications';

/**
 * 主动引擎 v2
 *
 * 节奏设计（更像人，不像闹钟）：
 *   ① 即时场景——沉默太久/情绪低落/记忆追问到期/纪念日：当场生成、当场写入对话
 *   ② 稀疏问候——早/午/晚问候不再天天发，隔 2~3 天随机出现一次，落在勿扰之外，
 *      内容随近期对话变化（预生成 + 系统定时通知）
 *   ③ 破冰——注册后一直不开口的用户，推第一条关心的话（模板，直接发不走 API）
 *   ④ 情绪回访——退出聊天后由 AI 分诊：伤心 → 3~4 分钟内赶到；平和 → 2~4 小时后轻回访
 *
 * 全局约束：勿扰时段（用户自定义）内不投递；安静模式一票否决；每日额度限制。
 * 对方一回复，所有候补主动消息立即撤销。
 */

type ProactiveScene = 'greeting' | 'followup' | 'emotion' | 'silence' | 'anniversary';

const DAILY_LIMIT: Record<CareSettings['level'], number> = {
  low: 1,
  medium: 3,
  high: 6,
};
const MIN_INTERVAL = 2 * 3600 * 1000;        // 同一对话最小间隔 2 小时
const SILENCE_AFTER = 16 * 3600 * 1000;       // 16 小时没说话算沉默
const GREETING_GAP_MIN = 2 * 24 * 3600 * 1000; // 问候最少隔 2 天
const GREETING_GAP_MAX = 3 * 24 * 3600 * 1000; // 最多隔 3 天
const GREETING_PREGEN_LEAD = 24 * 3600 * 1000; // 24 小时内要发的问候提前生成
const FOLLOWUP_WINDOW = 30 * 60 * 1000;        // 最后一条用户消息 30 分钟内才算"刚聊过"

/**
 * 破冰文案（占位）：最终文案由产品确定，直接改这个数组即可，不走 API。
 */
const FIRST_TOUCH_TEMPLATES = [
  '我在。什么时候想说话，回来找我就好。',
];

function uid() {
  return `p${Date.now()}${Math.floor(Math.random() * 1e4)}`;
}

// ─── 本地时区日期（修复 UTC 导致早 8 点才换天的 bug）───
function localDateKey(ts: number): string {
  const d = new Date(ts);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}
function todayKey() {
  return localDateKey(Date.now());
}
function isSameLocalDay(ts: number, ref: number): boolean {
  return localDateKey(ts) === localDateKey(ref);
}

// ─── 勿扰时段（支持跨午夜，如 23:00 → 8:00）───

/** ts 是否落在勿扰时段内 */
export function inDnd(ts: number, settings: CareSettings): boolean {
  const s = settings.dndStart ?? 23;
  const e = settings.dndEnd ?? 8;
  if (s === e) return false; // 起止相同 = 关闭勿扰
  const h = new Date(ts).getHours();
  if (s < e) return h >= s && h < e; // 同日段（如 13~15）
  return h >= s || h < e;            // 跨午夜段（如 23~8）
}

/** 落在勿扰内 → 挪到勿扰结束时刻；否则原样返回 */
export function clampOutOfDnd(ts: number, settings: CareSettings): number {
  if (!inDnd(ts, settings)) return ts;
  const e = settings.dndEnd ?? 8;
  const d = new Date(ts);
  d.setHours(e, 0, 0, 0);
  if (d.getTime() <= ts) d.setDate(d.getDate() + 1);
  return d.getTime();
}

/** 今天的主动消息总数 = 已写进对话的 + 已预约未送达的 */
function countProactiveToday(messages: ChatMessage[]): number {
  const now = Date.now();
  const scheduled = storage.get<ScheduledProactive[]>('scheduled', []);
  const inConv = messages.filter((m) => m.kind === 'proactive' && isSameLocalDay(m.ts, now)).length;
  const inScheduled = scheduled.filter((s) => isSameLocalDay(s.deliverAt, now)).length;
  return inConv + inScheduled;
}

/**
 * 决策门（即时消息）：安静模式 / 每日额度（含已预约）/ 2 小时间隔
 */
function passGates(messages: ChatMessage[], settings: CareSettings): boolean {
  if (settings.quiet) return false;
  if (countProactiveToday(messages) >= DAILY_LIMIT[settings.level]) return false;
  const lastProactive = [...messages].reverse().find((m) => m.kind === 'proactive');
  if (lastProactive && Date.now() - lastProactive.ts < MIN_INTERVAL) return false;
  return true;
}

const SCENE_DESC: Record<ProactiveScene, string> = {
  greeting: '到了约定的问候时间,自然地打个招呼,可以结合最近的事',
  followup: 'TA之前跟你提过一件事,现在到了该关心结果的时候,问问进展',
  emotion: 'TA不久前心情不太好,你有点放心不下,回来问问TA现在怎么样',
  silence: 'TA快一天没来找你了,你想TA了,主动冒个泡',
  anniversary: 'TA的一个重要日子快到了,提前跟TA提起',
};

/**
 * 即时触发器：沉默/情绪/记忆追问/纪念日。
 * 问候不在这条路径上——统一走稀疏计划（planSparseGreeting），避免双发。
 */
function scanTriggers(
  _companion: Companion,
  _messages: ChatMessage[],
  memories: Memory[],
  settings: CareSettings
): { type: ProactiveScene; tag: string; memoryId?: string }[] {
  const scenes: { type: ProactiveScene; tag: string; memoryId?: string }[] = [];
  const firedKey = `fired:${todayKey()}`;
  const fired = storage.get<string[]>(firedKey, []);

  // 记忆追忆（followUp 到期）
  for (const m of memories) {
    if (m.followUpAt && !m.followUpDone && m.followUpAt <= Date.now() && !fired.includes(`followup:${m.id}`)) {
      scenes.push({
        type: m.category === 'date' ? 'anniversary' : 'followup',
        tag: `followup:${m.id}`,
        memoryId: m.id,
      });
      break; // 一次最多追问一件事
    }
  }

  // 情绪关怀（心情打卡后过一阵回来看看）
  if (settings.emotionCare && !fired.includes('emotion')) {
    const lastCheckin = storage.get<{ mood: string; ts: number } | null>('lastCheckin', null);
    if (lastCheckin && (lastCheckin.mood === 'low' || lastCheckin.mood === 'bad') && Date.now() - lastCheckin.ts > 2 * 3600 * 1000) {
      scenes.push({ type: 'emotion', tag: 'emotion' });
    }
  }

  // 沉默太久
  if (!fired.includes('silence')) {
    const lastActive = storage.get<number>('lastActive', Date.now());
    if (Date.now() - lastActive > SILENCE_AFTER) {
      scenes.push({ type: 'silence', tag: 'silence' });
    }
  }

  return scenes.filter((s) => !fired.includes(s.tag));
}

/** 从对话列表里找一个条目对应的通知标题（伙伴名） */
function titleForConv(conversations: Conversation[], convId: string): string {
  return sanitizeCompanion(conversations.find((c) => c.id === convId)?.companion).name;
}

/**
 * 送达：把已到期（deliverAt <= now）的预生成消息移进对应对话。
 * - 勿扰/安静中：不投递，改期到勿扰结束（或 30 分钟后重试），重约通知
 * - 问候送达后：写 lastGreetingTs、清 nextGreeting（下次引擎运行重新规划）
 * 纯本地操作、不调 LLM。
 */
export async function deliverScheduled(): Promise<void> {
  try {
    const scheduled = storage.get<ScheduledProactive[]>('scheduled', []);
    if (!scheduled.length) return;

    const now = Date.now();
    const settings = storage.get<CareSettings>('settings', DEFAULT_SETTINGS);
    const conversations = storage.get<Conversation[]>('conversations', []);
    const due = scheduled.filter((s) => s.deliverAt <= now);
    if (!due.length) return;

    const blocked = settings.quiet || inDnd(now, settings);
    const deliverable = blocked ? [] : due;
    const postponed: ScheduledProactive[] = [];

    if (blocked) {
      // 勿扰 → 挪到勿扰结束；安静模式 → 30 分钟后再看
      for (const s of due) {
        const base = inDnd(now, settings) ? now + 60 * 1000 : now + 30 * 60 * 1000;
        const newAt = clampOutOfDnd(base, settings);
        void cancelProactiveNotification(s.notifId);
        const notifId = await scheduleProactiveNotification({
          title: titleForConv(conversations, s.convId),
          body: s.text,
          deliverAt: newAt,
          dataId: s.tag,
        });
        postponed.push({ ...s, deliverAt: newAt, notifId: notifId ?? s.notifId });
      }
    } else {
      // 正常投递进对话
      let touched = false;
      const updated = conversations.map((c) => {
        const items = due.filter((s) => s.convId === c.id);
        if (!items.length) return c;
        touched = true;
        const msgs: ChatMessage[] = items.map((s) => ({
          id: `d${s.id}`,
          role: 'companion',
          kind: 'proactive',
          status: 'pending',
          proactiveType: s.proactiveType,
          text: s.text,
          thinking: s.thinking,
          ts: s.deliverAt,
        }));
        const latest = Math.max(...items.map((i) => i.deliverAt));
        return { ...c, messages: [...c.messages, ...msgs], lastTs: Math.max(c.lastTs, latest) };
      });
      if (touched) storage.set('conversations', updated);

      // 问候送达：记下时间、清掉计划（引擎下次运行规划下下次）
      if (due.some((s) => s.tag === 'greeting')) {
        storage.set('lastGreetingTs', Date.now());
        storage.set('nextGreeting', null);
      }
    }

    // 到期的移出队列，标记 fired 防即时路径重复
    for (const s of deliverable) {
      void cancelProactiveNotification(s.notifId);
      const fk = `fired:${localDateKey(s.deliverAt)}`;
      const arr = storage.get<string[]>(fk, []);
      if (!arr.includes(s.tag)) {
        arr.push(s.tag);
        storage.set(fk, arr);
      }
    }
    storage.set('scheduled', [...postponed, ...scheduled.filter((s) => s.deliverAt > now)]);
  } catch (e) {
    console.warn('[deliverScheduled]', e);
  }
}

/**
 * 规划下一次稀疏问候：上次送达 + 随机 2~3 天，早/午/晚随机抽一个时段，避开勿扰。
 */
function planNextGreeting(settings: CareSettings): { deliverAt: number; slot: string } {
  const last = storage.get<number>('lastGreetingTs', 0);
  const now = Date.now();
  let base = last
    ? last + GREETING_GAP_MIN + Math.random() * (GREETING_GAP_MAX - GREETING_GAP_MIN)
    : now;
  if (base < now) base = now;

  const slots = [
    { slot: 'greeting-am', hour: settings.morningHour },
    { slot: 'greeting-noon', hour: 12 },
    { slot: 'greeting-pm', hour: settings.nightHour },
  ];

  for (let dayOffset = 0; dayOffset < 6; dayOffset++) {
    const pick = slots[Math.floor(Math.random() * slots.length)];
    const d = new Date(base);
    d.setDate(d.getDate() + dayOffset);
    d.setHours(pick.hour, 0, 0, 0);
    if (d.getTime() <= now) continue;
    return { deliverAt: clampOutOfDnd(d.getTime(), settings), slot: pick.slot };
  }
  return { deliverAt: clampOutOfDnd(now + 24 * 3600 * 1000, settings), slot: 'greeting-noon' };
}

/**
 * 稀疏问候：确保有一个 2~3 天后的问候计划；临近（<24h）就预生成内容并预约系统通知。
 */
async function planSparseGreeting(
  conv: Conversation,
  companion: Companion,
  memories: Memory[],
  messages: ChatMessage[],
  settings: CareSettings
): Promise<void> {
  if (settings.quiet) return;

  const now = Date.now();
  let next = storage.get<{ deliverAt: number; slot: string } | null>('nextGreeting', null);
  if (!next || next.deliverAt <= now) {
    next = planNextGreeting(settings);
    storage.set('nextGreeting', next);
  }
  if (next.deliverAt - now > GREETING_PREGEN_LEAD) return; // 还早，下次打开再预生成

  const scheduled = storage.get<ScheduledProactive[]>('scheduled', []);
  const mine = next;
  if (scheduled.some((s) => s.tag === mine.slot && s.deliverAt === mine.deliverAt)) return;
  const firedKey = `fired:${localDateKey(mine.deliverAt)}`;
  const fired = storage.get<string[]>(firedKey, []);
  if (fired.includes(mine.slot)) return;
  if (countProactiveToday(messages) >= DAILY_LIMIT[settings.level]) return;

  // 内容随近期对话、记忆和送达时段变化：把上下文喂足，让它自己说，不套模板
  const slotLabel = mine.slot === 'greeting-am' ? '早上' : mine.slot === 'greeting-noon' ? '中午' : '晚上';
  const scene = `${SCENE_DESC.greeting}（这句话会在${slotLabel}送到。结合你们最近聊过的事、那个时段TA可能在做什么，自然地开口。）`;
  const res = await llmChatFull(
    await buildProactivePrompt(companion, memories, messages, scene, {
      compactSummary: conv.compactSummary,
      compactedCount: conv.compactedCount,
    })
  );
  const text = res?.text ?? null;
  if (!text || text.includes('SILENT')) {
    storage.set('nextGreeting', null); // 这次不说，重新规划
    return;
  }

  const notifId = await scheduleProactiveNotification({
    title: sanitizeCompanion(companion).name,
    body: text,
    deliverAt: mine.deliverAt,
    dataId: mine.slot,
  });

  scheduled.push({
    id: uid(),
    convId: conv.id,
    text,
    thinking: res?.thinking ?? undefined,
    tag: mine.slot,
    proactiveType: 'greeting',
    deliverAt: mine.deliverAt,
    notifId: notifId ?? '',
  });
  storage.set('scheduled', scheduled);
  fired.push(mine.slot);
  storage.set(firedKey, fired);
}

/**
 * 破冰：注册后一直不开口的用户，推第一条关心的话（模板，直接发不走 API）。
 * 时间：今天 9:00；已过 9 点则一小时后；避开勿扰。对方一回复即被撤销。
 */
async function firstTouch(conv: Conversation, settings: CareSettings): Promise<void> {
  if (settings.quiet) return;
  if (!storage.get<boolean>('onboarded', false)) return;
  if (storage.get<boolean>('firstTouchDone', false)) return;

  const conversations = storage.get<Conversation[]>('conversations', []);
  const anyUserMsg = conversations.some((c) => (c.messages ?? []).some((m) => m.role === 'user'));
  if (anyUserMsg) return; // 开口过就不算破冰对象

  const scheduled = storage.get<ScheduledProactive[]>('scheduled', []);
  if (scheduled.some((s) => s.tag === 'first-touch')) return;
  if (countProactiveToday(conv.messages ?? []) >= DAILY_LIMIT[settings.level]) return;

  const now = Date.now();
  const nine = new Date();
  nine.setHours(9, 0, 0, 0);
  let deliverAt = nine.getTime() > now ? nine.getTime() : now + 60 * 60 * 1000;
  deliverAt = clampOutOfDnd(deliverAt, settings);

  const text = FIRST_TOUCH_TEMPLATES[Math.floor(Math.random() * FIRST_TOUCH_TEMPLATES.length)];
  const notifId = await scheduleProactiveNotification({
    title: sanitizeCompanion(conv.companion).name,
    body: text,
    deliverAt,
    dataId: 'first-touch',
  });

  scheduled.push({
    id: uid(),
    convId: conv.id,
    text,
    tag: 'first-touch',
    proactiveType: 'greeting',
    deliverAt,
    notifId: notifId ?? '',
  });
  storage.set('scheduled', scheduled);
  storage.set('firstTouchDone', true);
}

/**
 * AI 自己上的定时器：对话中它在回复末尾附【定时】分钟数|内容，
 * 这里挂进送达管道（系统通知 + scheduled 队列），到点作为主动消息送达。
 * 和破冰/回访不同：这是 AI 当着用户许下的承诺，用户后续回话不撤销它。
 * 安静模式仍一票否决；勿扰时段照旧钳制；同一对话最多挂 3 个，超了顶掉最早的。
 */
export async function scheduleAiTimer(convId: string, minutes: number, text: string): Promise<void> {
  try {
    const settings = storage.get<CareSettings>('settings', DEFAULT_SETTINGS);
    if (settings.quiet) return;
    const conversations = storage.get<Conversation[]>('conversations', []);
    const conv = conversations.find((c) => c.id === convId);
    if (!conv) return;

    const delayMin = Math.min(4320, Math.max(1, Math.round(minutes))); // 1 分钟 ~ 3 天
    const deliverAt = clampOutOfDnd(Date.now() + delayMin * 60 * 1000, settings);

    const scheduled = storage.get<ScheduledProactive[]>('scheduled', []);
    const timers = scheduled.filter((s) => s.convId === convId && s.proactiveType === 'timer');
    if (timers.length >= 3) {
      const oldest = timers.reduce((a, b) => (a.deliverAt <= b.deliverAt ? a : b));
      void cancelProactiveNotification(oldest.notifId);
      const idx = scheduled.findIndex((s) => s.id === oldest.id);
      if (idx >= 0) scheduled.splice(idx, 1);
    }

    const tag = `ai-timer:${Date.now()}`;
    const notifId = await scheduleProactiveNotification({
      title: sanitizeCompanion(conv.companion).name,
      body: text,
      deliverAt,
      dataId: tag,
    });
    scheduled.push({
      id: uid(),
      convId,
      text,
      tag,
      proactiveType: 'timer',
      deliverAt,
      notifId: notifId ?? '',
    });
    storage.set('scheduled', scheduled);
  } catch (e) {
    console.warn('[scheduleAiTimer]', e);
  }
}

/**
 * 回复即取消：对方发话了，撤销该对话的候补主动消息（破冰/回访/问候）。
 * AI 定时器（proactiveType='timer'）例外——那是它当面许下的承诺，不能因为聊了两句就食言。
 */
export async function cancelPendingForConversation(convId: string): Promise<void> {
  try {
    const scheduled = storage.get<ScheduledProactive[]>('scheduled', []);
    const mine = scheduled.filter((s) => s.convId === convId && s.proactiveType !== 'timer');
    if (!mine.length) return;
    for (const s of mine) void cancelProactiveNotification(s.notifId);
    storage.set(
      'scheduled',
      scheduled.filter((s) => s.convId !== convId || s.proactiveType === 'timer')
    );
  } catch (e) {
    console.warn('[cancelPending]', e);
  }
}

/**
 * 勿扰设置变更后：把所有待发项重新钳制到勿扰之外，重约通知。
 */
export async function onCareSettingsChanged(): Promise<void> {
  try {
    const settings = storage.get<CareSettings>('settings', DEFAULT_SETTINGS);
    const scheduled = storage.get<ScheduledProactive[]>('scheduled', []);
    if (!scheduled.length) return;
    const conversations = storage.get<Conversation[]>('conversations', []);

    const updated: ScheduledProactive[] = [];
    for (const s of scheduled) {
      const newAt = clampOutOfDnd(Math.max(s.deliverAt, Date.now() + 60 * 1000), settings);
      if (newAt === s.deliverAt) {
        updated.push(s);
        continue;
      }
      void cancelProactiveNotification(s.notifId);
      const notifId = await scheduleProactiveNotification({
        title: titleForConv(conversations, s.convId),
        body: s.text,
        deliverAt: newAt,
        dataId: s.tag,
      });
      updated.push({ ...s, deliverAt: newAt, notifId: notifId ?? s.notifId });
    }
    storage.set('scheduled', updated);
  } catch (e) {
    console.warn('[onCareSettingsChanged]', e);
  }
}

/**
 * 情绪回访：退出聊天/退到后台时由 AI 分诊刚结束的对话。
 * 伤心 → 3~4 分钟内赶到；平和 → 2~4 小时后轻回访；道别/平常 → 不打扰。
 */
export async function scheduleEmotionFollowup(): Promise<void> {
  try {
    if (!getLlmConfig()) return;
    const settings = storage.get<CareSettings>('settings', DEFAULT_SETTINGS);
    if (settings.quiet) return;

    const conversations = storage.get<Conversation[]>('conversations', []);
    const activeId = storage.get<string>('activeId', '');
    const conv = conversations.find((c) => c.id === activeId) ?? conversations[0];
    if (!conv) return;

    const messages = conv.messages ?? [];
    const lastUser = [...messages].reverse().find((m) => m.role === 'user');
    if (!lastUser || Date.now() - lastUser.ts > FOLLOWUP_WINDOW) return; // 不是刚聊过

    // 同一条"最后消息"只分诊一次（卸载/后台两路触发去重）
    if (storage.get<string>('followupSeenFor', '') === lastUser.id) return;
    storage.set('followupSeenFor', lastUser.id);

    const scheduled = storage.get<ScheduledProactive[]>('scheduled', []);
    if (scheduled.some((s) => s.convId === conv.id && s.tag === 'followup-recent')) return;
    if (countProactiveToday(messages) >= DAILY_LIMIT[settings.level]) return;

    const memories = storage.get<Memory[]>('memories', []);
    const triage = await llmChatFull(
      await buildFollowupTriagePrompt(sanitizeCompanion(conv.companion), memories, messages, {
        compactSummary: conv.compactSummary,
        compactedCount: conv.compactedCount,
      })
    );
    const raw = triage?.text ?? null;
    if (!raw) return;

    let json: { care?: boolean; delayMinutes?: number; text?: string };
    try {
      json = JSON.parse(raw.replace(/```json|```/g, '').trim());
    } catch {
      return;
    }
    const text = String(json.text ?? '').trim();
    if (!json.care || !text) return;

    const delayMin = Math.min(240, Math.max(2, Number(json.delayMinutes) || 120));
    const deliverAt = clampOutOfDnd(Date.now() + delayMin * 60 * 1000, settings);

    const notifId = await scheduleProactiveNotification({
      title: sanitizeCompanion(conv.companion).name,
      body: text,
      deliverAt,
      dataId: 'followup-recent',
    });

    scheduled.push({
      id: uid(),
      convId: conv.id,
      text,
      thinking: triage?.thinking ?? undefined,
      tag: 'followup-recent',
      proactiveType: 'emotion',
      deliverAt,
      notifId: notifId ?? '',
    });
    storage.set('scheduled', scheduled);
  } catch (e) {
    console.warn('[scheduleEmotionFollowup]', e);
  }
}

/**
 * 核心入口：运行主动引擎。
 * 调用方：chat.tsx（聊天页，每次进入时）
 */
export async function runProactiveEngine(): Promise<void> {
  // ① 先送达已到期的预生成消息（纯本地，不依赖 Key）
  await deliverScheduled();

  try {
    // 未配置 Key：不再调模型生成新内容
    if (!getLlmConfig()) return;

    const settings = storage.get<CareSettings>('settings', DEFAULT_SETTINGS);
    const memories = storage.get<Memory[]>('memories', []);
    const conversations = storage.get<Conversation[]>('conversations', []);
    const activeId = storage.get<string>('activeId', '');

    const conv = conversations.find((c) => c.id === activeId) ?? conversations[0];
    if (!conv) return;

    // 人设权威 = 对话内嵌快照（和聊天页一致），全局 companion 只作兜底
    const companion = sanitizeCompanion(conv.companion ?? storage.get<Companion>('companion', DEFAULT_COMPANION));

    const messages = conv.messages ?? [];

    // ② 即时场景：当场生成、当场写入对话
    const scenes = scanTriggers(companion, messages, memories, settings);
    const firedKey = `fired:${todayKey()}`;
    const fired = storage.get<string[]>(firedKey, []);

    let updatedMessages = [...messages];

    for (const scene of scenes) {
      if (!passGates(updatedMessages, settings)) break;

      fired.push(scene.tag);
      storage.set(firedKey, fired);

      const memory = scene.memoryId ? memories.find((m) => m.id === scene.memoryId) : undefined;
      const sceneText = memory
        ? `${SCENE_DESC[scene.type]}（那件事是：${memory.title}——${memory.detail}）`
        : SCENE_DESC[scene.type];

      const res = await llmChatFull(
        await buildProactivePrompt(companion, memories, updatedMessages, sceneText, {
          compactSummary: conv.compactSummary,
          compactedCount: conv.compactedCount,
        })
      );
      const text = res?.text ?? null;
      if (!text || text.includes('SILENT')) continue;

      const newMsg: ChatMessage = {
        id: uid(),
        role: 'companion',
        kind: 'proactive',
        status: 'pending',
        proactiveType: scene.type,
        text,
        thinking: res?.thinking ?? undefined,
        ts: Date.now(),
      };
      updatedMessages = [...updatedMessages, newMsg];

      if (scene.memoryId) {
        storage.set(
          'memories',
          memories.map((m) => (m.id === scene.memoryId ? { ...m, followUpDone: true } : m))
        );
      }
    }

    if (updatedMessages.length > messages.length) {
      const updatedConvs = conversations.map((c) =>
        c.id === conv.id
          ? { ...c, messages: updatedMessages, lastTs: Date.now() }
          : c
      );
      storage.set('conversations', updatedConvs);
    }

    // ③ 稀疏问候：规划 + 临近预生成
    await planSparseGreeting(conv, companion, memories, updatedMessages, settings);

    // ④ 破冰：注册后一直沉默的用户
    await firstTouch(conv, settings);

    storage.set('lastActive', Date.now());
  } catch (e) {
    console.error('[proactiveEngine]', e);
  }
}
