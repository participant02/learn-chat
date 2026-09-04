import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { Redirect } from 'expo-router';
import { useTheme } from '@/constants/theme';
import { useStorage } from '@/hooks/use-storage';
import { Conversation } from '@/data/mock';
import { storage } from '@/utils/storage';

/**
 * 入口页：无 UI，只做路由。
 * 主界面 = 聊天（对话框）；其余功能全部收在侧边抽屉。
 */
export default function Entry() {
  const { colors } = useTheme();
  const [onboarded, setOnboarded] = useState<boolean | null>(null);
  const [conversations] = useStorage<Conversation[]>('conversations', []);

  useEffect(() => {
    setOnboarded(storage.get<boolean>('onboarded', false));
  }, []);

  if (onboarded === null) return <View style={{ flex: 1, backgroundColor: colors.bg }} />;
  if (!onboarded) return <Redirect href="/onboarding/privacy" />;
  if (conversations.length > 0) return <Redirect href="/chat" />;
  return <Redirect href="/companion" />;
}
