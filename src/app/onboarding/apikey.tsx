import { useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  Pressable,
  TextInput,
  ScrollView,
  ActivityIndicator,
} from 'react-native';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme, radius } from '@/constants/theme';
import { LLM_PROVIDERS, LlmConfig, probeLlm } from '@/llm/client';
import { storage } from '@/utils/storage';

export default function ApiKeyPage() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { colors, shadow } = useTheme();
  const [provider, setProvider] = useState(LLM_PROVIDERS[0].key);
  const [baseUrl, setBaseUrl] = useState(LLM_PROVIDERS[0].baseUrl);
  const [model, setModel] = useState(LLM_PROVIDERS[0].model);
  const [apiKey, setApiKey] = useState('');
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; hint?: string } | null>(null);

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
    }
    setTesting(false);
  };

  const next = () => {
    // 老用户从设置进来改 Key：返回上一页；新用户：继续 Onboarding
    if (storage.get<boolean>('onboarded', false)) {
      router.back();
    } else {
      router.push('/onboarding/care');
    }
  };

  return (
    <View style={[s.page, { backgroundColor: colors.bg, paddingTop: insets.top + 20, paddingBottom: insets.bottom + 20 }]}>
      <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ gap: 20 }}>
        <View style={{ gap: 8 }}>
          <Text style={[s.title, { color: colors.text }]}>给它一个大脑</Text>
          <Text style={[s.sub, { color: colors.subtext }]}>
            它的每一句话都由大模型真实生成。Key 只保存在你的手机里，对话不经过任何第三方服务器。
          </Text>
        </View>

        <View style={s.section}>
          <Text style={[s.label, { color: colors.text }]}>选择服务商</Text>
          <View style={s.providerGrid}>
            {LLM_PROVIDERS.map((p) => {
              const active = p.key === provider;
              return (
                <Pressable
                  key={p.key}
                  style={[s.providerChip, { backgroundColor: colors.card, borderColor: colors.line }, active && { backgroundColor: colors.primary, borderColor: colors.primary }]}
                  onPress={() => pick(p.key)}
                >
                  <Text style={[s.providerText, { color: colors.text }, active && { color: colors.onPrimary }]}>{p.label}</Text>
                </Pressable>
              );
            })}
          </View>
        </View>

        <View style={s.section}>
          <Text style={[s.label, { color: colors.text }]}>API Key</Text>
          <TextInput
            style={[s.input, { backgroundColor: colors.card, color: colors.text, borderColor: colors.line }]}
            placeholder="sk-..."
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
        </View>

        <View style={s.section}>
          <Text style={[s.label, { color: colors.text }]}>Base URL</Text>
          <TextInput
            style={[s.input, { backgroundColor: colors.card, color: colors.text, borderColor: colors.line }]}
            placeholder="https://api.deepseek.com"
            placeholderTextColor={colors.subtext}
            value={baseUrl}
            onChangeText={(t) => {
              setBaseUrl(t);
              setResult(null);
            }}
            autoCapitalize="none"
            autoCorrect={false}
          />
          <Text style={[s.modelHint, { color: colors.subtext }]}>一般保持默认，用中转/代理时改成对应地址</Text>
        </View>

        <View style={s.section}>
          <Text style={[s.label, { color: colors.text }]}>模型名</Text>
          <TextInput
            style={[s.input, { backgroundColor: colors.card, color: colors.text, borderColor: colors.line }]}
            placeholder="如 deepseek-chat / qwen-plus"
            placeholderTextColor={colors.subtext}
            value={model}
            onChangeText={(t) => {
              setModel(t);
              setResult(null);
            }}
            autoCapitalize="none"
            autoCorrect={false}
          />
          <Text style={[s.modelHint, { color: colors.subtext }]}>模型名需你自己填写，可到服务商控制台查看</Text>
        </View>

        <Pressable
          style={[s.testBtn, { backgroundColor: colors.primarySoft }, (!apiKey.trim() || testing) && { opacity: 0.5 }]}
          onPress={test}
          disabled={!apiKey.trim() || testing}
        >
          {testing ? (
            <ActivityIndicator color={colors.primary} />
          ) : (
            <Text style={[s.testBtnText, { color: colors.primary }]}>测试连接</Text>
          )}
        </Pressable>

        {result && (
          <View style={[s.resultBox, { borderColor: result.ok ? colors.green : colors.red, backgroundColor: colors.card, ...shadow }]}>
            <Text style={{ color: result.ok ? colors.green : colors.red, fontSize: 13 }}>
              {result.ok ? '✓ 连接成功，它醒过来了' : `✗ ${result.hint ?? '连接失败'}`}
            </Text>
          </View>
        )}

      </ScrollView>

      <Pressable
        style={[s.btn, { backgroundColor: colors.primary }, !(result?.ok && model.trim()) && { opacity: 0.5 }]}
        onPress={next}
        disabled={!(result?.ok && model.trim())}
      >
        <Text style={[s.btnText, { color: colors.onPrimary }]}>
          {result?.ok && model.trim() ? '继续' : result?.ok ? '请填写模型名' : '请先测试连接成功'}
        </Text>
      </Pressable>
    </View>
  );
}

const s = StyleSheet.create({
  page: { flex: 1, paddingHorizontal: 24 },
  title: { fontSize: 24, fontWeight: '700' },
  sub: { fontSize: 13, lineHeight: 20 },
  section: { gap: 10 },
  label: { fontSize: 15, fontWeight: '600' },
  providerGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  providerChip: {
    borderRadius: radius.full,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderWidth: 1,
  },
  providerActive: {},
  providerText: { fontSize: 13, fontWeight: '600' },
  modelHint: { fontSize: 12 },
  input: {
    borderRadius: radius.md,
    paddingHorizontal: 16,
    paddingVertical: 14,
    fontSize: 15,
    borderWidth: 1,
  },
  testBtn: {
    borderRadius: radius.full,
    paddingVertical: 13,
    alignItems: 'center',
  },
  testBtnText: { fontSize: 14, fontWeight: '700' },
  resultBox: {
    borderWidth: 1,
    borderRadius: radius.md,
    padding: 12,
  },
  btn: {
    borderRadius: radius.full,
    paddingVertical: 16,
    alignItems: 'center',
    marginTop: 12,
  },
  btnText: { fontSize: 16, fontWeight: '700' },
});
