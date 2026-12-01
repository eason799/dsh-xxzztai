/**
 * 插图文件存储：与 SQLite 数据库同目录的 illustrations/ 子目录。
 * DB 里只存文件名，二进制走文件系统，避免大 BLOB 拖慢备份和查询。
 */
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { mkdirSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { getDbPath } from "@/lib/db";

export function illustrationsDir(): string {
  return path.join(path.dirname(getDbPath()), "illustrations");
}

function safeName(fileName: string): string {
  return path.basename(fileName);
}

/**
 * 同步写图：备份导入/复制要在 SQLite 事务里把图片落盘，
 * 事务回调不能是 async，所以这里给一套同步版本。
 */
export function writeIllustrationFileSync(fileName: string, bytes: Uint8Array): void {
  const dir = illustrationsDir();
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, safeName(fileName)), bytes);
}

/**
 * 把目录里没人引用的图片移进回收目录（`illustrations-retired-<时间戳>`，
 * 和数据目录同级），恢复整库后用一次。
 * 不直接删：整库恢复会替换数据库，万一恢复错了，图还躺在回收目录里可以捞回来；
 * 只按文件名比对，目录里的其他文件也一并移走（这个目录专用于插图）。
 */
export function pruneIllustrationFiles(keep: Set<string>): number {
  let moved = 0;
  let names: string[] = [];
  try {
    names = readdirSync(illustrationsDir());
  } catch {
    return 0;
  }
  const orphans = names.filter(name => !keep.has(name));
  if (!orphans.length) return 0;
  const retired = path.join(path.dirname(illustrationsDir()), `illustrations-retired-${new Date().toISOString().replace(/[:.]/g, "-")}`);
  try {
    mkdirSync(retired, { recursive: true });
  } catch {
    return 0;
  }
  for (const name of orphans) {
    try {
      renameSync(path.join(illustrationsDir(), name), path.join(retired, name));
      moved += 1;
    } catch {
      /* 被占用/只读都跳过，下次恢复再清 */
    }
  }
  return moved;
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
