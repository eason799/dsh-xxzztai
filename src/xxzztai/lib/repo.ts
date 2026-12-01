/**
 * 小说写作台 Xxzztai — 服务端数据访问层（基于 node:sqlite，同步 API）。
 * 所有 Route Handler 通过本文件读写数据库；客户端不要 import 本文件。
 *
 * 0.6.1 起按域拆到 lib/repo/*：本文件只剩 barrel，保证
 * `import * as repo from "@/lib/repo"` 的调用点一行都不用改。
 */
export * from "./repo/novels"
export * from "./repo/writing-log"
export * from "./repo/codex"
export * from "./repo/emergence"
export * from "./repo/atlas"
export * from "./repo/assertions"
export * from "./repo/items"
export * from "./repo/seals"
export * from "./repo/chat"
export * from "./repo/stats"
export * from "./repo/readers"
