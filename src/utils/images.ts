import * as ImagePicker from 'expo-image-picker';
import * as FileSystem from 'expo-file-system/legacy';

/**
 * 聊天发图工具：相册选图（安卓 13+ 走系统照片选择器，无需存储权限）→
 * 拷进 documents 目录持久化（picker 返回的是缓存路径，可能被系统清掉）→
 * 发送时现读 base64 拼 data URI 喂多模态模型（内存缓存，避免每轮重读）。
 */

// base64 很吃内存（一张 0.8 质量的照片 ≈ 数百 KB 字符串），设上限按插入序淘汰最旧的
const BASE64_CACHE_MAX = 12;
const base64Cache = new Map<string, string>();

/** 从相册选最多 max 张图，返回持久化后的本地 URI 数组（用户取消 → 空数组） */
export async function pickImages(max = 4): Promise<string[]> {
  const res = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ['images'],
    quality: 0.8,
    allowsMultipleSelection: true,
    selectionLimit: max,
  });
  if (res.canceled || !res.assets?.length) return [];
  const out: string[] = [];
  for (const asset of res.assets) {
    out.push(await persistImage(asset.uri));
  }
  return out;
}

/** 拷贝到 documents 目录，历史消息里的图不被系统缓存清理回收 */
async function persistImage(uri: string): Promise<string> {
  const dest = `${FileSystem.documentDirectory}img_${Date.now()}_${Math.floor(Math.random() * 1e6)}.jpg`;
  try {
    await FileSystem.copyAsync({ from: uri, to: dest });
    return dest;
  } catch (e) {
    console.warn('[persistImage] 拷贝失败，退回缓存路径', e);
    return uri;
  }
}

/** 读成 data URI（image/jpeg;base64,…），带内存缓存 */
export async function imageDataUri(uri: string): Promise<string> {
  const hit = base64Cache.get(uri);
  if (hit) return hit;
  const b64 = await FileSystem.readAsStringAsync(uri, { encoding: FileSystem.EncodingType.Base64 });
  const data = `data:image/jpeg;base64,${b64}`;
  if (base64Cache.size >= BASE64_CACHE_MAX) {
    const oldest = base64Cache.keys().next().value;
    if (oldest !== undefined) base64Cache.delete(oldest);
  }
  base64Cache.set(uri, data);
  return data;
}
