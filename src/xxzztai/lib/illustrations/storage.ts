/**
 * 插图文件存储：与 SQLite 数据库同目录的 illustrations/ 子目录。
 * DB 里只存文件名，二进制走文件系统，避免大 BLOB 拖慢备份和查询。
 */
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { getDbPath } from "@/lib/db";

export function illustrationsDir(): string {
  return path.join(path.dirname(getDbPath()), "illustrations");
}

function safeName(fileName: string): string {
  return path.basename(fileName);
}

/** 按文件头识别图片类型；图像接口不一定只回 PNG。 */
export function sniffImageMime(bytes: Uint8Array): { mime: string; ext: string } {
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return { mime: "image/png", ext: "png" };
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return { mime: "image/jpeg", ext: "jpg" };
  if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46) {
    return { mime: "image/webp", ext: "webp" };
  }
  return { mime: "image/png", ext: "png" };
}

export async function writeIllustrationFile(id: string, bytes: Uint8Array): Promise<string> {
  const { ext } = sniffImageMime(bytes);
  const fileName = `${id}.${ext}`;
  const dir = illustrationsDir();
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, fileName), bytes);
  return fileName;
}

export async function readIllustrationFile(fileName: string): Promise<{ bytes: Uint8Array; mime: string } | null> {
  try {
    const bytes = await readFile(path.join(illustrationsDir(), safeName(fileName)));
    return { bytes: new Uint8Array(bytes), mime: sniffImageMime(new Uint8Array(bytes)).mime };
  } catch {
    return null;
  }
}

export async function removeIllustrationFile(fileName: string): Promise<void> {
  if (!fileName) return;
  await rm(path.join(illustrationsDir(), safeName(fileName)), { force: true });
}
