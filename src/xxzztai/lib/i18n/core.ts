/**
 * Workbench localization core (no React, safe to import from server code).
 *
 * The DSH client locale service owns the active language (Settings → General).
 * This module mirrors it for the Xxzztai tree and exposes a synchronous `t()`.
 * React components should use `useT()` from `./index` so they re-render when
 * the language changes.
 *
 * Dictionary keys are the Chinese source strings written at the call site; a
 * missing English entry falls back to the Chinese text instead of a raw key.
 */
import { en } from "./en"

/** 词典本身也对外可见：闸门脚本要检查英文值里有没有漏出中文。 */
export { en }

export type XxzztaiLocale = "zh" | "en"
export type TranslateParams = Record<string, string | number | null | undefined>
export type Translate = (key: string, params?: TranslateParams) => string

/** A dictionary entry: plain text, or English singular/plural forms. */
export type TranslateValue = string | { one: string; other: string }

export interface LocaleBridge {
  /** Active DSH locale, normalized to a language Xxzztai ships. */
  getLocale: () => XxzztaiLocale
  /** DSH locale subscription (dictionary revisions included). */
  subscribe: (listener: () => void) => () => void
}

let bridge: LocaleBridge | null = null
const localListeners = new Set<() => void>()

function notify(): void {
  for (const listener of [...localListeners]) {
    try {
      listener()
    } catch {
      /* 一个订阅者抛错不应影响其他组件 */
    }
  }
}

/** Normalize a DSH locale id to the two languages the workbench ships. */
export function normalizeLocale(id: string | undefined): XxzztaiLocale {
  return id && id.toLowerCase().startsWith("en") ? "en" : "zh"
}

/**
 * Connect the workbench to the DSH locale service.
 * @returns disposer that detaches the bridge (plugin unload).
 */
export function installLocaleBridge(next: LocaleBridge): () => void {
  bridge = next
  notify()
  return () => {
    if (bridge !== next) return
    bridge = null
    notify()
  }
}

/** Active workbench locale. Reads live state, safe outside React. */
export function getXxzztaiLocale(): XxzztaiLocale {
  return bridge?.getLocale() ?? "zh"
}

/** Subscribe to language changes (used by useLocale/useT). */
export function subscribeLocale(listener: () => void): () => void {
  localListeners.add(listener)
  const off = bridge?.subscribe(listener)
  return () => {
    localListeners.delete(listener)
    off?.()
  }
}

function interpolate(template: string, params?: TranslateParams): string {
  if (!params) return template
  return template.replace(/\{(\w+)\}/g, (match, name: string) =>
    params[name] === undefined || params[name] === null ? match : String(params[name]),
  )
}

/**
 * 词典键带占位符时（如「{title}」…），服务端往往已经把值拼进消息里再发回来，
 * 直接查表必然落空。这里反查模板再把值填回去：英文界面就不会漏出中文原文。
 */
let templateIndex: { pattern: RegExp; names: string[]; value: string }[] | null = null;

function templatesFor(locale: XxzztaiLocale): { pattern: RegExp; names: string[]; value: string }[] {
  if (templateIndex) return templateIndex;
  const list: { pattern: RegExp; names: string[]; value: string }[] = [];
  for (const [template, value] of Object.entries(en)) {
    if (typeof value !== "string" || !template.includes("{")) continue;
    const names = [...template.matchAll(/\{(\w+)\}/g)].map((match) => match[1]);
    const source = template
      .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
      .replace(/\\\{(\w+)\\\}/g, "(.+)")
      .replace(/\\（/g, "（");
    list.push({ pattern: new RegExp(`^${source}$`), names, value });
  }
  templateIndex = list;
  void locale;
  return list;
}

function translateByTemplate(locale: XxzztaiLocale, key: string): string | null {
  if (locale !== "en" || !key.includes("「")) return null;
  for (const entry of templatesFor(locale)) {
    const match = entry.pattern.exec(key);
    if (!match) continue;
    let result = entry.value;
    entry.names.forEach((name, index) => {
      result = result.replace(`{${name}}`, match[index + 1] ?? "");
    });
    return result;
  }
  return null;
}

/** Server messages are composed from fragments; translate the common shapes. */
function translateComposite(locale: XxzztaiLocale, key: string): string | null {
  if (locale !== "en") return null
  let match = /^(.+)不能为空$/.exec(key)
  if (match) return `${translate(locale, match[1])} is required`
  match = /^(.+)取值不合法$/.exec(key)
  if (match) return `${translate(locale, match[1])} is not a valid value`
  match = /^缺少查询参数\s+(.+)$/.exec(key)
  if (match) {
    const label = translate(locale, match[1])
    return `Missing query parameter: ${label.charAt(0).toLowerCase()}${label.slice(1)}`
  }
  match = /^字段\s+(\S+)\s+(.+)$/.exec(key)
  if (match) return `Field ${match[1]} ${translate(locale, match[2])}`
  // Settings payloads report the offending path: "defaultContext.includeNovelOutline 必须是布尔值".
  match = /^([A-Za-z][\w.]*)\s+(必须.+)$/.exec(key)
  if (match) return `${match[1]} ${translate(locale, match[2])}`
  match = /^(余额查询失败|官方价格页面暂不可用)（HTTP (\d+)），(.+)$/.exec(key)
  if (match) return `${translate(locale, match[1])} (HTTP ${match[2]}), ${translate(locale, match[3])}`
  return null
}

function translate(locale: XxzztaiLocale, key: string, params?: TranslateParams): string {
  // Chinese is the identity dictionary; English falls back to the Chinese key
  // so an untranslated string stays readable instead of showing a token.
  let template: string = key
  if (locale === "en") {
    const value = en[key]
    if (typeof value === "string") template = value
    else if (value) template = (params?.count ?? params?.n) === 1 ? value.one : value.other
    else template = translateComposite(locale, key) ?? translateByTemplate(locale, key) ?? key
  }
  return interpolate(template, params)
}

/** Translate with the currently active locale. */
export function t(key: string, params?: TranslateParams): string {
  return translate(getXxzztaiLocale(), key, params)
}

/** Translate a known English template with an explicit locale (tests, e-mail). */
export function translateFor(locale: XxzztaiLocale, key: string, params?: TranslateParams): string {
  return translate(locale, key, params)
}

/** Whether the English dictionary covers a Chinese source string. */
export function hasTranslation(key: string): boolean {
  return Object.prototype.hasOwnProperty.call(en, key)
}

/** Pick a value for the active locale from a pair, for data tables and presets. */
export function localized(pair: { zh: string; en: string }): string {
  return getXxzztaiLocale() === "en" ? pair.en : pair.zh
}
