import { useState } from 'react';
import { useEffect } from 'react';
import {
  View,
  Text,
  StyleSheet,
  Pressable,
  ScrollView,
  Switch,
  TextInput,
  ActivityIndicator,
  Alert,
  Platform,
} from 'react-native';
import DateTimePicker from '@react-native-community/datetimepicker';
import { Image } from 'expo-image';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme, radius } from '@/constants/theme';
import { useStorage } from '@/hooks/use-storage';
import { Companion, DEFAULT_COMPANION, sanitizeCompanion } from '@/data/companions';
import { CareSettings, DEFAULT_SETTINGS, Conversation } from '@/data/mock';
import { LLM_PROVIDERS, LlmConfig, probeLlm, getLlmConfig } from '@/llm/client';
import { storage } from '@/utils/storage';
import { onCareSettingsChanged } from '@/soul/engine';
import { getNotificationGranted, sendTestNotification, ScheduledProactive } from '@/notifications';

export default function SettingsPage() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { colors, isDark, toggleTheme, shadow } = useTheme();
  const [globalCompanion, setGlobalCompanion] = useStorage<Companion>('companion', DEFAULT_COMPANION);
  const [conversations, setConversations] = useStorage<Conversation[]>('conversations', []);
  const [settings, setSettings] = useStorage<CareSettings>('settings', DEFAULT_SETTINGS);

  // 聊天页与主动引擎的权威人设是对话内嵌的 companion 快照，设置页展示/编辑的就是它
  const activeId = storage.get<string>('activeId', '');
  const activeConv =
    conversations.find((c) => c.id === activeId) ?? conversations[conversations.length - 1];
  const companion = sanitizeCompanion(activeConv?.companion ?? globalCompanion);

  // 背景记忆编辑：对话快照 + 全局 companion 两处都写，聊天和引擎立刻同步
  const [editingBg, setEditingBg] = useState(false);
  const [bgDraft, setBgDraft] = useState('');

  const saveBackground = () => {
    const updated: Companion = { ...companion, background: bgDraft.trim() || undefined };
    setGlobalCompanion(updated);
    if (activeConv) {
      setConversations(
        conversations.map((c) => (c.id === activeConv.id ? { ...c, companion: updated } : c))
      );
    }
    setEditingBg(false);
  };

  const saved = getLlmConfig();
  const [provider, setProvider] = useState(saved?.provider ?? LLM_PROVIDERS[0].key);
  const [baseUrl, setBaseUrl] = useState(saved?.baseUrl ?? LLM_PROVIDERS[0].baseUrl);
  const [model, setModel] = useState(saved?.model ?? LLM_PROVIDERS[0].model);
  const [apiKey, setApiKey] = useState(saved?.apiKey ?? '');
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; hint?: string } | null>(null);

  const patch = (p: Partial<CareSettings>) => setSettings({ ...settings, ...p });

  const applyDnd = (key: 'dndStart' | 'dndEnd', hour: number) => {
    patch(key === 'dndStart' ? { dndStart: hour } : { dndEnd: hour });
    void onCareSettingsChanged(); // 勿扰变了：待发项全部重新钳制时间
  };

  const [picking, setPicking] = useState<'dndStart' | 'dndEnd' | null>(null);

  // 主动状态：通知权限 + 待发队列（真机排查用）
  const [perm, setPerm] = useState<boolean | null>(null);
  const [testNotif, setTestNotif] = useState<'idle' | 'sent' | 'fail'>('idle');
  const [pending] = useState(() => storage.get<ScheduledProactive[]>('scheduled', []));
  useEffect(() => {
    void getNotificationGranted().then(setPerm);
  }, []);
  const nextAt = pending.length ? Math.min(...pending.map((p) => p.deliverAt)) : null;

  const pick = (key: string) => {
    const p = LLM_PROVIDERS.find((x) => x.key === key)!;
    setProvider(key);
    setBaseUrl(p.baseUrl);
    setModel(p.model);
    setResult(null);
  };

  const save = (modelName: string) => {
    const cfg: LlmConfig = { baseUrl: baseUrl.trim(), apiKey: apiKey.trim(), model: modelName, provider };
    storage.set('llm', cfg);
  };

  const test = async () => {
    setTesting(true);
    setResult(null);
    const r = await probeLlm(baseUrl.trim(), apiKey.trim());
    setResult(r);
    if (r.ok) {
      save(model.trim());
      Alert.alert('已保存', '连接成功，配置已更新');
    }
    setTesting(false);
  };

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg, paddingTop: insets.top + 10 }}>
      <View style={[styles.header, { backgroundColor: colors.bg }]}>
        <Pressable onPress={() => router.back()} style={styles.backBtn}>
          <Text style={[styles.backText, { color: colors.primary }]}>‹ 返回</Text>
        </Pressable>
        <Text style={[styles.headerTitle, { color: colors.text }]}>设置</Text>
        <View style={{ width: 60 }} />
      </View>

      <ScrollView contentContainerStyle={{ padding: 20, gap: 18 }} showsVerticalScrollIndicator={false}>
        {/* 伙伴信息（背景记忆 = 创建时设定，每段对话都会注入提示词） */}
        <View style={[styles.card, { backgroundColor: colors.card, ...shadow }]}>
          <View style={styles.companionRow}>
            <Image source={companion.avatar} style={[styles.avatar, { backgroundColor: colors.line }]} contentFit="cover" />
            <View style={{ flex: 1 }}>
              <Text style={[styles.companionName, { color: colors.text }]}>{companion.name}</Text>
              <Text style={[styles.companionMeta, { color: colors.subtext }]} numberOfLines={editingBg ? undefined : 1}>
                {companion.background ? companion.background : '你的陪伴伙伴'}
              </Text>
            </View>
            <Pressable
              style={[styles.bgEditBtn, { backgroundColor: colors.bg, borderColor: colors.line }]}
              onPress={() => {
                setBgDraft(companion.background ?? '');
                setEditingBg(!editingBg);
              }}
            >
              <Text style={[styles.bgEditBtnText, { color: colors.primary }]}>{editingBg ? '收起' : '改设定'}</Text>
            </Pressable>
          </View>
          {editingBg && (
            <>
              <TextInput
                style={[styles.bgInput, { backgroundColor: colors.bg, color: colors.text, borderColor: colors.primary }]}
                placeholder="想让它知道什么？（经历、习惯、重要的人和事）"
                placeholderTextColor={colors.subtext}
                value={bgDraft}
                onChangeText={setBgDraft}
                multiline
                maxLength={500}
                autoFocus
              />
              <View style={styles.bgBtnRow}>
                <Text style={[styles.bgHint, { color: colors.subtext }]}>
                  每段对话它都带着这个设定 · {bgDraft.length}/500
                </Text>
                <Pressable style={[styles.bgSaveBtn, { backgroundColor: colors.btn }]} onPress={saveBackground}>
                  <Text style={[styles.bgSaveText, { color: colors.onPrimary }]}>保存</Text>
                </Pressable>
              </View>
            </>
          )}
        </View>

        {/* API Key */}
        <View style={[styles.card, { backgroundColor: colors.card, ...shadow }]}>
          <Text style={[styles.cardTitle, { color: colors.text }]}>🔑 AI 大脑</Text>
          <View style={[styles.providerGrid]}>
            {LLM_PROVIDERS.map((p) => {
              const active = p.key === provider;
              return (
                <Pressable
                  key={p.key}
                  style={[styles.providerChip, { backgroundColor: colors.bg, borderColor: colors.line }, active && { backgroundColor: colors.btn, borderColor: colors.btn }]}
                  onPress={() => pick(p.key)}
                >
                  <Text style={[styles.providerText, { color: colors.text }, active && { color: colors.onPrimary }]}>{p.label}</Text>
                </Pressable>
              );
            })}
          </View>
          <TextInput
            style={[styles.input, { backgroundColor: colors.bg, color: colors.text, borderColor: colors.line }]}
            placeholder="API Key（sk-...）"
            placeholderTextColor={colors.subtext}
            value={apiKey}
            onChangeText={(t) => {
              setApiKey(t);
              setResult(null);
            }}
            autoCapitalize="none"
            autoCorrect={false}
            secureTextEntry
          />
          <TextInput
            style={[styles.input, { backgroundColor: colors.bg, color: colors.text, borderColor: colors.line }]}
            placeholder="Base URL（如 https://api.deepseek.com）"
            placeholderTextColor={colors.subtext}
            value={baseUrl}
            onChangeText={(t) => {
              setBaseUrl(t);
              setResult(null);
            }}
            autoCapitalize="none"
            autoCorrect={false}
          />
          <TextInput
            style={[styles.input, { backgroundColor: colors.bg, color: colors.text, borderColor: colors.line }]}
            placeholder="模型名（如 deepseek-chat）"
            placeholderTextColor={colors.subtext}
            value={model}
            onChangeText={(t) => {
              setModel(t);
              setResult(null);
            }}
            autoCapitalize="none"
            autoCorrect={false}
          />
          <Pressable
            style={[styles.testBtn, { backgroundColor: colors.primarySoft }, (!apiKey.trim() || testing) && { opacity: 0.5 }]}
            onPress={test}
            disabled={!apiKey.trim() || testing}
          >
            {testing ? <ActivityIndicator color={colors.primary} /> : <Text style={[styles.testBtnText, { color: colors.primary }]}>测试并保存</Text>}
          </Pressable>
          {result && (
            <Text style={{ fontSize: 13, color: result.ok ? colors.green : colors.red }}>
              {result.ok ? '✓ 连接成功，配置已保存' : `✗ ${result.hint ?? '连接失败'}`}
            </Text>
          )}
        </View>

        {/* 外观 */}
        <View style={[styles.card, { backgroundColor: colors.card, ...shadow }]}>
          <Text style={[styles.cardTitle, { color: colors.text }]}>🎨 外观</Text>
          <View style={styles.switchLine}>
            <Text style={[styles.switchLabel, { color: colors.text }]}>深色模式</Text>
            <Switch
              value={isDark}
              onValueChange={toggleTheme}
              trackColor={{ true: colors.blue, false: colors.line }}
              thumbColor={colors.onPrimary}
            />
          </View>
        </View>

        {/* 主动关心 */}
        <View style={[styles.card, { backgroundColor: colors.card, ...shadow }]}>
          <Text style={[styles.cardTitle, { color: colors.text }]}>💭 主动关心</Text>
          <View style={styles.switchLine}>
            <Text style={[styles.switchLabel, { color: colors.text }]}>安静模式（暂停主动消息）</Text>
            <Switch
              value={settings.quiet}
              onValueChange={(v) => patch({ quiet: v })}
              trackColor={{ true: colors.btn, false: colors.line }}
              thumbColor={colors.onPrimary}
            />
          </View>
          <View style={styles.switchLine}>
            <View style={{ flex: 1, gap: 3 }}>
              <Text style={[styles.switchLabel, { color: colors.text }]}>勿扰时段</Text>
              <Text style={{ fontSize: 12, color: colors.subtext }}>这段时间不打扰你（可跨深夜）</Text>
            </View>
            <Pressable style={[styles.dndTime, { backgroundColor: colors.bg, borderColor: colors.line }]} onPress={() => setPicking('dndStart')}>
              <Text style={[styles.dndTimeText, { color: colors.text }]}>{String(settings.dndStart ?? 23).padStart(2, '0')}:00</Text>
            </Pressable>
            <Text style={[styles.dndDash, { color: colors.subtext }]}>–</Text>
            <Pressable style={[styles.dndTime, { backgroundColor: colors.bg, borderColor: colors.line }]} onPress={() => setPicking('dndEnd')}>
              <Text style={[styles.dndTimeText, { color: colors.text }]}>{String(settings.dndEnd ?? 8).padStart(2, '0')}:00</Text>
            </Pressable>
          </View>
          {picking && Platform.OS !== 'web' && (
            <DateTimePicker
              mode="time"
              value={new Date(new Date().setHours(settings[picking] ?? (picking === 'dndStart' ? 23 : 8), 0, 0, 0))}
              onChange={(_e, d) => {
                const key = picking;
                setPicking(null);
                if (d && key) applyDnd(key, d.getHours());
              }}
            />
          )}
          {picking && Platform.OS === 'web' && (
            <View style={styles.hourGrid}>
              {Array.from({ length: 24 }, (_, h) => {
                const cur = settings[picking] ?? (picking === 'dndStart' ? 23 : 8);
                return (
                  <Pressable
                    key={h}
                    style={[styles.hourChip, { backgroundColor: colors.bg, borderColor: colors.line }, cur === h && { backgroundColor: colors.btn, borderColor: colors.btn }]}
                    onPress={() => {
                      if (picking) applyDnd(picking, h);
                      setPicking(null);
                    }}
                  >
                    <Text style={[styles.hourText, { color: colors.text }, cur === h && { color: colors.onPrimary }]}>{h}:00</Text>
                  </Pressable>
                );
              })}
            </View>
          )}
        </View>

        {/* 主动状态 */}
        <View style={[styles.card, { backgroundColor: colors.card, ...shadow }]}>
          <Text style={[styles.cardTitle, { color: colors.text }]}>主动状态</Text>
          <Text style={{ fontSize: 13, color: perm === false ? colors.red : colors.green }}>
            {perm === null ? '通知权限：检查中…' : perm ? '✓ 通知权限已开启' : '✗ 通知权限未开启——主动消息送不达，去系统设置打开'}
          </Text>
          <Text style={{ fontSize: 13, color: colors.subtext }}>
            {nextAt
              ? `已排 ${pending.length} 条主动消息，最近一条 ${new Date(nextAt).getMonth() + 1}/${new Date(nextAt).getDate()} ${new Date(nextAt).getHours()}:00 左右到`
              : '当前没有排队的主动消息（聊过天、退出后它会自己安排）'}
          </Text>
          <Text style={{ fontSize: 12, color: colors.subtext }}>
            小米手机还需在系统设置里给 learn-chat 开「自启动」和通知权限，否则系统可能拦通知
          </Text>
          <Pressable
            onPress={() => {
              void sendTestNotification().then((ok) => setTestNotif(ok ? 'sent' : 'fail'));
            }}
            style={{
              marginTop: 10,
              borderRadius: 999,
              backgroundColor: colors.btn,
              paddingVertical: 10,
              paddingHorizontal: 16,
              alignItems: 'center',
            }}
          >
            <Text style={{ fontSize: 13, fontWeight: '600', color: colors.onPrimary }}>
              发送测试通知（5 秒后弹）
            </Text>
          </Pressable>
          {testNotif === 'sent' && (
            <Text style={{ fontSize: 12, color: colors.green, marginTop: 6 }}>
              已预约 ✓ 锁屏或切到后台等 5 秒，看通知栏/锁屏有没有弹出
            </Text>
          )}
          {testNotif === 'fail' && (
            <Text style={{ fontSize: 12, color: colors.red, marginTop: 6 }}>
              调度失败：通知 API 被系统拒绝，去系统设置检查 learn-chat 的通知权限
            </Text>
          )}
        </View>

        <Text style={[styles.footnote, { color: colors.subtext }]}>所有数据仅保存在本机 · learn-chat</Text>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingBottom: 12,
  },
  backBtn: { width: 60 },
  backText: { fontSize: 16, fontWeight: '600' },
  headerTitle: { fontSize: 17, fontWeight: '700' },
  card: { borderRadius: radius.lg, padding: 18, gap: 14 },
  cardTitle: { fontSize: 16, fontWeight: '700' },
  companionRow: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  avatar: { width: 56, height: 56, borderRadius: 28 },
  companionName: { fontSize: 17, fontWeight: '700' },
  companionMeta: { fontSize: 13, marginTop: 3 },
  bgEditBtn: { borderRadius: radius.full, paddingHorizontal: 12, paddingVertical: 7, borderWidth: 1 },
  bgEditBtnText: { fontSize: 12, fontWeight: '700' },
  bgInput: {
    borderRadius: radius.md,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 14,
    borderWidth: 1,
    minHeight: 90,
    textAlignVertical: 'top',
  },
  bgBtnRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  bgHint: { flex: 1, fontSize: 11 },
  bgSaveBtn: { borderRadius: radius.full, paddingHorizontal: 22, paddingVertical: 9 },
  bgSaveText: { fontSize: 13, fontWeight: '700' },
  providerGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  providerChip: {
    borderRadius: radius.full,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderWidth: 1,
  },
  providerActive: {},
  providerText: { fontSize: 12, fontWeight: '600' },
  input: {
    borderRadius: radius.md,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 14,
    borderWidth: 1,
  },
  testBtn: {
    borderRadius: radius.full,
    paddingVertical: 12,
    alignItems: 'center',
  },
  testBtnText: { fontSize: 14, fontWeight: '700' },
  switchLine: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  switchLabel: { fontSize: 14, fontWeight: '600', flex: 1 },
  hourChip: {
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: radius.full,
    borderWidth: 1,
  },
  hourText: { fontSize: 12, fontWeight: '600' },
  hourGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  dndTime: {
    borderRadius: radius.full,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderWidth: 1,
  },
  dndTimeText: { fontSize: 13, fontWeight: '700' },
  dndDash: { fontSize: 13, fontWeight: '600' },
  footnote: { textAlign: 'center', fontSize: 11, paddingVertical: 8 },
});
