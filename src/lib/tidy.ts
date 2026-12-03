/**
 * 按类型整理（借鉴小智桌面/腾讯桌面整理的「一键整理」）：
 * 只收纳能明确判断类型的项目，快捷方式等无法判定的保留在桌面，避免误收纳。
 */

export interface TidyItem {
  name: string;
  path: string;
  is_dir: boolean;
}

export interface TidyBucket {
  name: string;
  paths: string[];
}

/** 文件夹单独一类，其余按扩展名归类 */
export const FOLDER_BUCKET = "文件夹";

/** 分类定义；顺序即整理后收纳箱的创建顺序（稳定，便于用户形成习惯） */
const CATEGORIES: { name: string; exts: readonly string[] }[] = [
  {
    name: "图片",
    exts: ["png", "jpg", "jpeg", "gif", "bmp", "webp", "svg", "ico", "tif", "tiff", "heic", "avif"],
  },
  {
    name: "文档",
    exts: ["doc", "docx", "xls", "xlsx", "ppt", "pptx", "pdf", "txt", "md", "rtf", "csv", "odt"],
  },
  {
    name: "音视频",
    exts: ["mp3", "wav", "flac", "aac", "ogg", "mp4", "mkv", "avi", "mov", "wmv", "webm"],
  },
  { name: "压缩包", exts: ["zip", "rar", "7z", "tar", "gz", "bz2", "xz"] },
  { name: "安装包", exts: ["exe", "msi", "msix", "appx"] },
];

/** 取小写扩展名（不含点）；无扩展名或以点开头的隐藏文件返回空串 */
export function fileExtension(name: string): string {
  const i = name.lastIndexOf(".");
  if (i <= 0 || i === name.length - 1) return "";
  return name.slice(i + 1).toLowerCase();
}

/** 单个项目归属的分类名；无法判定返回 null（保持原位） */
export function bucketOf(item: TidyItem): string | null {
  if (item.is_dir) return FOLDER_BUCKET;
  const ext = fileExtension(item.name);
  if (!ext) return null;
  const hit = CATEGORIES.find((c) => c.exts.includes(ext));
  return hit ? hit.name : null;
}

/** 生成整理计划：只含非空分类，按固定顺序输出 */
export function tidyPlan(items: TidyItem[]): TidyBucket[] {
  const order = [FOLDER_BUCKET, ...CATEGORIES.map((c) => c.name)];
  const map = new Map<string, string[]>();
  for (const item of items) {
    const bucket = bucketOf(item);
    if (!bucket) continue;
    const list = map.get(bucket);
    if (list) list.push(item.path);
    else map.set(bucket, [item.path]);
  }
  return order
    .filter((name) => map.has(name))
    .map((name) => ({ name, paths: map.get(name) ?? [] }));
}
