import * as ImagePicker from 'expo-image-picker';
import * as FileSystem from 'expo-file-system/legacy';
import { manipulateAsync, SaveFormat } from 'expo-image-manipulator';

/**
 * 聊天发图工具：相册选图（安卓 13+ 走系统照片选择器，无需存储权限）→
 * 长边超 1024（或尺寸未知）先等比缩小 + JPEG 0.8 重编码；小图原样保留原格式（PNG 截图不糊）→
 * 拷进 documents 目录持久化（picker/manipulate 输出的是缓存路径，可能被系统清掉）→
 * 发送时现读 base64 按真实 MIME 拼 data URI 喂多模态模型（内存缓存，避免每轮重读）。
 */

const MAX_EDGE = 1024; // 缩小后长边；1024 下模型看细节完全够用
// base64 很吃内存（一张 0.8 质量的照片 ≈ 数百 KB 字符串），设上限按插入序淘汰最旧的
const BASE64_CACHE_MAX = 12;
const base64Cache = new Map<string, string>();

/** 扩展名 → MIME。data URI 必须按文件真实格式声明：严格端点会校验魔数，
 * PNG 字节标成 image/jpeg 会被 4xx 拒掉（重试去图后这条图片上下文就全丢了） */
const EXT_MIME: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
};

/** 取 URI 扩展名；认不出的一律按 jpg（picker 拷缓存时绝大多数已转 JPEG） */
function extOf(uri: string): string {
  const m = /\.([a-zA-Z0-9]+)(?:[?#].*)?$/.exec(uri);
  const ext = m?.[1]?.toLowerCase() ?? '';
  return EXT_MIME[ext] ? ext : 'jpg';
}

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
    out.push(await persistImage(asset.uri, asset.width, asset.height, asset.mimeType));
  }
  return out;
}

/** 大图（或尺寸未知）等比缩小 + JPEG 重编码，小图保持原格式，拷到 documents 目录持久化 */
async function persistImage(uri: string, width?: number, height?: number, mimeType?: string): Promise<string> {
  const w = width ?? 0;
  const h = height ?? 0;
  const maxEdge = Math.max(w, h);
  // 小图不重编码、保留原格式（PNG 截图压成 JPEG 会糊字）；MIME 缺失时看 URI 扩展名
  const sub = mimeType?.split('/')[1]?.toLowerCase();
  const keepExt = sub && EXT_MIME[sub] ? sub : extOf(uri);
  try {
    let src = uri;
    let ext = keepExt;
    // 部分安卓 picker 返回 0 尺寸：当成可能的大图，照样走缩小（重编码后顺带拿到真实尺寸）
    if (maxEdge === 0 || maxEdge > MAX_EDGE) {
      // resize 只给一边，另一边按比例自动算；方向由解码器按 EXIF 处理，无需手动旋转
      const resized = await manipulateAsync(
        uri,
        [w >= h ? { resize: { width: MAX_EDGE } } : { resize: { height: MAX_EDGE } }],
        { compress: 0.8, format: SaveFormat.JPEG }
      );
      src = resized.uri;
      ext = 'jpg'; // 已重编码成 JPEG，扩展名跟着真实格式走
      // 尺寸未知时按宽赌的，竖长图可能长边仍超，再按高补一道
      if (maxEdge === 0 && Math.max(resized.width, resized.height) > MAX_EDGE) {
        const r2 = await manipulateAsync(src, [{ resize: { height: MAX_EDGE } }], {
          compress: 0.8,
          format: SaveFormat.JPEG,
        });
        src = r2.uri;
      }
    }
    const dest = `${FileSystem.documentDirectory}img_${Date.now()}_${Math.floor(Math.random() * 1e6)}.${ext}`;
    await FileSystem.copyAsync({ from: src, to: dest });
    return dest;
  } catch (e) {
    console.warn('[persistImage] 处理失败，退回原路径', e);
    return uri;
  }
}

/** 读成 data URI（MIME 按文件真实扩展名声明），带内存缓存 */
export async function imageDataUri(uri: string): Promise<string> {
  const hit = base64Cache.get(uri);
  if (hit) return hit;
  const b64 = await FileSystem.readAsStringAsync(uri, { encoding: FileSystem.EncodingType.Base64 });
  const data = `data:${EXT_MIME[extOf(uri)]};base64,${b64}`;
  if (base64Cache.size >= BASE64_CACHE_MAX) {
    const oldest = base64Cache.keys().next().value;
    if (oldest !== undefined) base64Cache.delete(oldest);
  }
  base64Cache.set(uri, data);
  return data;
}
