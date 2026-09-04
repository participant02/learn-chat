import { useState } from 'react';
import { View, Text, StyleSheet, Pressable, ScrollView, Switch, Platform } from 'react-native';
import DateTimePicker from '@react-native-community/datetimepicker';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme, radius } from '@/constants/theme';
import { CareSettings, DEFAULT_SETTINGS } from '@/data/mock';
import { storage } from '@/utils/storage';
import { useStorage } from '@/hooks/use-storage';
import { ensureNotificationPermission } from '@/notifications';
import { onCareSettingsChanged } from '@/soul/engine';

const LEVELS = [
  { key: 'low', label: '安静一点', desc: '每天最多 1 条，只挑重要的说' },
  { key: 'medium', label: '刚刚好', desc: '每天最多 3 条，关心但不打扰' },
  { key: 'high', label: '黏人一点', desc: '每天最多 6 条，经常来陪你' },
] as const;

const HOURS = [7, 8, 9, 21, 22, 23];

export default function CareSettingsPage() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { colors, shadow } = useTheme();
  const [settings, setSettings] = useStorage<CareSettings>('settings', DEFAULT_SETTINGS);
  const [picking, setPicking] = useState<'dndStart' | 'dndEnd' | null>(null);
  const onboarded = storage.get<boolean>('onboarded', false);

  const patch = (p: Partial<CareSettings>) => setSettings({ ...settings, ...p });

  const applyDnd = (key: 'dndStart' | 'dndEnd', hour: number) => {
    patch(key === 'dndStart' ? { dndStart: hour } : { dndEnd: hour });
    void onCareSettingsChanged(); // 勿扰变了：待发项全部重新钳制时间
  };

  const start = () => {
    // 主动消息依赖系统通知：在这里（用户最有动力授权的时刻）请求权限
    void ensureNotificationPermission();
    if (onboarded) {
      router.back();
      return;
    }
    storage.set('onboarded', true);
    router.dismissAll();
    router.replace('/');
  };

  return (
    <View style={[s.page, { backgroundColor: colors.bg, paddingTop: insets.top + 12, paddingBottom: insets.bottom + 20 }]}>
      <View style={s.topBar}>
        <Pressable onPress={() => router.back()} hitSlop={10} style={s.backBtn}>
          <Text style={[s.backIcon, { color: colors.text }]}>‹</Text>
        </Pressable>
        <Text style={[s.topTitle, { color: colors.text }]}>主动关心</Text>
        <View style={s.backBtn} />
      </View>
      <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ gap: 22 }}>
        <View style={{ gap: 8 }}>
          <Text style={[s.title, { color: colors.text }]}>希望它多主动？</Text>
          <Text style={[s.sub, { color: colors.subtext }]}>它会很想你，但分寸由你定</Text>
        </View>

        <View style={{ gap: 10 }}>
          {LEVELS.map((l) => {
            const active = settings.level === l.key;
            return (
              <Pressable
                key={l.key}
                style={[
                  s.levelCard,
                  { backgroundColor: colors.card, ...shadow },
                  active && { borderColor: colors.primary, backgroundColor: colors.primarySoft },
                ]}
                onPress={() => patch({ level: l.key })}
              >
                <Text style={[s.levelLabel, { color: colors.text }, active && { color: colors.primary }]}>{l.label}</Text>
                <Text style={[s.levelDesc, { color: colors.subtext }]}>{l.desc}</Text>
              </Pressable>
            );
          })}
        </View>

        <View style={s.section}>
          <Text style={[s.label, { color: colors.text }]}>早安问候 · {settings.morningHour}:00</Text>
          <View style={s.hourRow}>
            {HOURS.slice(0, 3).map((h) => (
              <Pressable
                key={h}
                style={[
                  s.hourChip,
                  { backgroundColor: colors.card, borderColor: colors.line },
                  settings.morningHour === h && { backgroundColor: colors.primary, borderColor: colors.primary },
                ]}
                onPress={() => patch({ morningHour: h })}
              >
                <Text style={[s.hourText, { color: colors.text }, settings.morningHour === h && { color: '#fff' }]}>{h}:00</Text>
              </Pressable>
            ))}
          </View>
        </View>

        <View style={s.section}>
          <Text style={[s.label, { color: colors.text }]}>晚安陪伴 · {settings.nightHour}:00</Text>
          <View style={s.hourRow}>
            {HOURS.slice(3).map((h) => (
              <Pressable
                key={h}
                style={[
                  s.hourChip,
                  { backgroundColor: colors.card, borderColor: colors.line },
                  settings.nightHour === h && { backgroundColor: colors.primary, borderColor: colors.primary },
                ]}
                onPress={() => patch({ nightHour: h })}
              >
                <Text style={[s.hourText, { color: colors.text }, settings.nightHour === h && { color: '#fff' }]}>{h}:00</Text>
              </Pressable>
            ))}
          </View>
        </View>

        <View style={[s.switchRow, { backgroundColor: colors.card, ...shadow }]}>
          <View style={{ flex: 1, gap: 4 }}>
            <Text style={[s.label, { color: colors.text }]}>情绪关怀</Text>
            <Text style={[s.sub, { color: colors.subtext }]}>察觉你难过时，过一会儿再回来看看你</Text>
          </View>
          <Switch
            value={settings.emotionCare}
            onValueChange={(v) => patch({ emotionCare: v })}
            trackColor={{ true: colors.primary, false: colors.line }}
            thumbColor="#fff"
          />
        </View>

        <View style={[s.switchRow, { backgroundColor: colors.card, ...shadow }]}>
          <View style={{ flex: 1, gap: 4 }}>
            <Text style={[s.label, { color: colors.text }]}>勿扰时段</Text>
            <Text style={[s.sub, { color: colors.subtext }]}>这段时间它不打扰你（可跨深夜，如 23 点到 8 点）</Text>
          </View>
          <Pressable style={[s.dndTime, { backgroundColor: colors.bg, borderColor: colors.line }]} onPress={() => setPicking('dndStart')}>
            <Text style={[s.dndTimeText, { color: colors.text }]}>{String(settings.dndStart ?? 23).padStart(2, '0')}:00</Text>
          </Pressable>
          <Text style={[s.dndDash, { color: colors.subtext }]}>–</Text>
          <Pressable style={[s.dndTime, { backgroundColor: colors.bg, borderColor: colors.line }]} onPress={() => setPicking('dndEnd')}>
            <Text style={[s.dndTimeText, { color: colors.text }]}>{String(settings.dndEnd ?? 8).padStart(2, '0')}:00</Text>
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
          <View style={s.hourGrid}>
            {Array.from({ length: 24 }, (_, h) => {
              const cur = settings[picking] ?? (picking === 'dndStart' ? 23 : 8);
              return (
                <Pressable
                  key={h}
                  style={[s.hourChip, { backgroundColor: colors.bg, borderColor: colors.line }, cur === h && { backgroundColor: colors.primary, borderColor: colors.primary }]}
                  onPress={() => {
                    if (picking) applyDnd(picking, h);
                    setPicking(null);
                  }}
                >
                  <Text style={[s.hourText, { color: colors.text }, cur === h && { color: '#fff' }]}>{h}:00</Text>
                </Pressable>
              );
            })}
          </View>
        )}
      </ScrollView>

      <Pressable style={[s.btn, { backgroundColor: colors.primary }]} onPress={start}>
        <Text style={s.btnText}>{onboarded ? '保存' : '开始我们的故事'}</Text>
      </Pressable>
    </View>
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
  title: { fontSize: 24, fontWeight: '700' },
  sub: { fontSize: 13, lineHeight: 19 },
  section: { gap: 10 },
  label: { fontSize: 15, fontWeight: '600' },
  levelCard: {
    borderRadius: radius.md,
    padding: 16,
    gap: 4,
    borderWidth: 2,
    borderColor: 'transparent',
  },
  levelLabel: { fontSize: 16, fontWeight: '700' },
  levelDesc: { fontSize: 13 },
  hourRow: { flexDirection: 'row', gap: 10 },
  hourChip: {
    flex: 1,
    borderRadius: radius.full,
    paddingVertical: 10,
    alignItems: 'center',
    borderWidth: 1,
  },
  hourText: { fontSize: 14, fontWeight: '600' },
  hourGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  dndTime: {
    borderRadius: radius.full,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderWidth: 1,
  },
  dndTimeText: { fontSize: 13, fontWeight: '700' },
  dndDash: { fontSize: 13, fontWeight: '600' },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: radius.md,
    padding: 16,
    gap: 12,
  },
  btn: {
    borderRadius: radius.full,
    paddingVertical: 16,
    alignItems: 'center',
    marginTop: 12,
  },
  btnText: { color: '#FFFFFF', fontSize: 16, fontWeight: '700' },
});