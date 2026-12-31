import { useSyncExternalStore } from 'react'
import { en, type MessageKey } from './locales/en'
import { zhCN } from './locales/zh-CN'

export type Locale = 'zh-CN' | 'en'
export type { MessageKey }
export type TranslationVars = Record<string, string | number>

const STORAGE_KEY = 'rowboat-locale'
const FALLBACK_LOCALE: Locale = 'en'

const CATALOGS: Record<Locale, Record<MessageKey, string>> = {
  en,
  'zh-CN': zhCN,
}

const listeners = new Set<() => void>()

function isLocale(value: string | null | undefined): value is Locale {
  return value === 'zh-CN' || value === 'en'
}

export function detectBrowserLocale(): Locale {
  try {
    if (typeof navigator !== 'undefined') {
      const lang = navigator.language || navigator.languages?.[0]
      if (typeof lang === 'string' && lang.trim().toLowerCase().startsWith('zh')) {
        return 'zh-CN'
      }
    }
  } catch {
    // Ignore navigator access errors
  }
  return FALLBACK_LOCALE
}

export function resolveInitialLocale(): Locale {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const stored = window.localStorage.getItem(STORAGE_KEY)
      if (isLocale(stored)) return stored
    }
  } catch {
    // Ignore storage access errors
  }
  return detectBrowserLocale()
}

let currentLocale: Locale = resolveInitialLocale()

function syncDocumentLang(locale: Locale): void {
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.lang = locale
  }
}

syncDocumentLang(currentLocale)

export function getLocale(): Locale {
  return currentLocale
}

export function getIntlLocale(): string {
  return currentLocale === 'zh-CN' ? 'zh-CN' : 'en-US'
}

export function setLocale(next: Locale): void {
  if (next === currentLocale) return
  currentLocale = next
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(STORAGE_KEY, next)
    }
  } catch {
    // Ignore storage access errors
  }
  syncDocumentLang(next)
  for (const listener of listeners) listener()
}

export function subscribeLocale(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function useLocale(): Locale {
  return useSyncExternalStore(subscribeLocale, getLocale, () => FALLBACK_LOCALE)
}

function interpolate(template: string, vars?: TranslationVars): string {
  if (!vars) return template
  return template.replace(/\{(\w+)\}/g, (match, name: string) => {
    const val = vars[name]
    return val === undefined ? match : String(val)
  })
}

export function t(key: MessageKey, vars?: TranslationVars): string {
  const catalog = CATALOGS[currentLocale] ?? CATALOGS.en
  const template = catalog[key] ?? CATALOGS.en[key] ?? key
  return interpolate(template, vars)
}

export function useI18n() {
  const locale = useLocale()
  return {
    locale,
    setLocale,
    t,
    intlLocale: locale === 'zh-CN' ? 'zh-CN' : 'en-US',
  }
}
