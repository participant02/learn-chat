import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';

/**
 * 通知层：把"什么时候发"交给安卓系统。
 *
 * AI 内容在 App 活着时预生成好，这里只负责向系统预约一个到点必响的
 * 本地通知（系统时钟保证，App 被杀也照响，无需自启动权限）。
 */

export interface ScheduledProactive {
  id: string;
  /** 目标对话 id（调度时的 activeId） */
  convId: string;
  /** AI 已生成好的消息正文 */
  text: string;
  /** 用于防重复调度的场景标记（如 greeting-am / greeting-pm） */
  tag: string;
  proactiveType: 'greeting' | 'followup' | 'emotion' | 'silence' | 'anniversary' | 'timer';
  /** 应送达时间戳（也是通知触发时间） */
  deliverAt: number;
  /** expo-notifications 返回的通知 id，用于取消 */
  notifId: string;
  /** 生成这条消息时的 AI 思考链（送达后在气泡里可展开看） */
  thinking?: string;
}

const CHANNEL_ID = 'proactive';

let inited = false;

/** 初始化通知渠道与前台显示策略（整个应用生命周期调一次即可） */
export async function initNotifications(): Promise<void> {
  if (Platform.OS !== 'android' && Platform.OS !== 'ios') return;
  if (inited) return;
  inited = true;

  try {
    // 前台也允许横幅展示（用户正开着 App 时到点的调度消息也能冒出来）
    Notifications.setNotificationHandler({
      handleNotification: async () => ({
        shouldShowAlert: true,
        shouldShowBanner: true,
        shouldShowList: true,
        shouldPlaySound: false,
        shouldSetBadge: false,
      }),
    });

    if (Platform.OS === 'android') {
      await Notifications.setNotificationChannelAsync(CHANNEL_ID, {
        name: '主动关心',
        importance: Notifications.AndroidImportance.HIGH,
        vibrationPattern: [0, 120, 80, 120],
        enableVibrate: true,
      });
    }
  } catch (e) {
    console.warn('[notifications] init failed', e);
  }
}

/** 请求通知权限（Android 13+ 需要 POST_NOTIFICATIONS 运行时权限），返回是否已授权 */
export async function ensureNotificationPermission(): Promise<boolean> {
  if (Platform.OS !== 'android' && Platform.OS !== 'ios') return false;
  try {
    const { status } = await Notifications.requestPermissionsAsync();
    return status === 'granted';
  } catch (e) {
    console.warn('[notifications] permission failed', e);
    return false;
  }
}

/**
 * 预约一条到点通知。
 * title = 伙伴名，body = AI 生成好的那句话。返回系统通知 id（失败返回 null）。
 */
export async function scheduleProactiveNotification(opts: {
  title: string;
  body: string;
  deliverAt: number;
  dataId: string;
}): Promise<string | null> {
  if (Platform.OS !== 'android' && Platform.OS !== 'ios') return null;
  try {
    await initNotifications();
    return await Notifications.scheduleNotificationAsync({
      content: {
        title: opts.title,
        body: opts.body,
        sound: false,
        data: { id: opts.dataId },
        ...(Platform.OS === 'android' ? { channelId: CHANNEL_ID } : {}),
      },
      trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date: new Date(opts.deliverAt) },
    });
  } catch (e) {
    console.warn('[notifications] schedule failed', e);
    return null;
  }
}

/**
 * 设置页自检：5 秒后弹一条真·系统通知（走同一渠道）。
 * 能看到横幅/通知栏条目 = 权限、渠道、ROM 显示层全链路通。
 */
export async function sendTestNotification(): Promise<boolean> {
  if (Platform.OS !== 'android' && Platform.OS !== 'ios') return false;
  try {
    await initNotifications();
    await Notifications.scheduleNotificationAsync({
      content: {
        title: 'learn-chat',
        body: '测试通知：能看到这条，说明主动消息的通知链路是通的 ✓',
        sound: false,
        ...(Platform.OS === 'android' ? { channelId: CHANNEL_ID } : {}),
      },
      trigger: {
        type: Notifications.SchedulableTriggerInputTypes.TIME_INTERVAL,
        seconds: 5,
        repeats: false,
      },
    });
    return true;
  } catch (e) {
    console.warn('[notifications] test schedule failed', e);
    return false;
  }
}

/** 取消一条尚未触发的通知 */
export async function cancelProactiveNotification(notifId: string): Promise<void> {
  if (!notifId) return;
  if (Platform.OS !== 'android' && Platform.OS !== 'ios') return;
  try {
    await Notifications.cancelScheduledNotificationAsync(notifId);
  } catch (e) {
    console.warn('[notifications] cancel failed', e);
  }
}

/** 查询通知权限是否已授权（设置页展示用） */
export async function getNotificationGranted(): Promise<boolean> {
  if (Platform.OS !== 'android' && Platform.OS !== 'ios') return true;
  try {
    const s = await Notifications.getPermissionsAsync();
    return s.granted;
  } catch (e) {
    console.warn('[notifications] get permission failed', e);
    return false;
  }
}

/** 监听用户点击通知（点击后根路由会自动落到聊天页，这里只做钩子） */
export function onNotificationTap(handler: (id?: string) => void): () => void {
  if (Platform.OS !== 'android' && Platform.OS !== 'ios') return () => {};
  const sub = Notifications.addNotificationResponseReceivedListener((res) => {
    const id = (res.notification.request.content.data as { id?: string } | undefined)?.id;
    handler(id);
  });
  return () => sub.remove();
}

/**
 * 前台到达监听：App 正开着时调度通知到点响了，横幅照弹，
 * 同时让业务层立刻把这条消息送达进对话（不等用户点通知或重进页面）。
 */
export function onNotificationArrived(handler: () => void): () => void {
  if (Platform.OS !== 'android' && Platform.OS !== 'ios') return () => {};
  const sub = Notifications.addNotificationReceivedListener(() => handler());
  return () => sub.remove();
}
