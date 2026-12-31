import { describe, expect, it, beforeEach, afterEach } from 'vitest'
import { en } from './locales/en'
import { zhCN } from './locales/zh-CN'
import {
  getLocale,
  setLocale,
  t,
  getIntlLocale,
  detectBrowserLocale,
  resolveInitialLocale,
} from './index'

describe('i18n', () => {
  const originalLanguage = Object.getOwnPropertyDescriptor(navigator, 'language')
  const originalLanguages = Object.getOwnPropertyDescriptor(navigator, 'languages')

  function mockNavigatorLanguage(language: string, languages: string[] = [language]) {
    Object.defineProperty(navigator, 'language', { value: language, configurable: true })
    Object.defineProperty(navigator, 'languages', { value: languages, configurable: true })
  }

  beforeEach(() => {
    localStorage.clear()
    setLocale('en')
  })

  afterEach(() => {
    if (originalLanguage) {
      Object.defineProperty(navigator, 'language', originalLanguage)
    }
    if (originalLanguages) {
      Object.defineProperty(navigator, 'languages', originalLanguages)
    }
  })

  it('detects zh-CN for Chinese browser languages and en otherwise', () => {
    mockNavigatorLanguage('zh-CN')
    expect(detectBrowserLocale()).toBe('zh-CN')
    expect(resolveInitialLocale()).toBe('zh-CN')

    mockNavigatorLanguage('zh-Hans-CN')
    expect(detectBrowserLocale()).toBe('zh-CN')

    mockNavigatorLanguage('en-US')
    expect(detectBrowserLocale()).toBe('en')
    expect(resolveInitialLocale()).toBe('en')

    mockNavigatorLanguage('ja-JP')
    expect(detectBrowserLocale()).toBe('en')
  })

  it('prefers stored localStorage locale over browser language', () => {
    mockNavigatorLanguage('en-US')
    localStorage.setItem('rowboat-locale', 'zh-CN')
    expect(resolveInitialLocale()).toBe('zh-CN')

    mockNavigatorLanguage('zh-CN')
    localStorage.setItem('rowboat-locale', 'en')
    expect(resolveInitialLocale()).toBe('en')
  })

  it('switches locale, translates strings, and persists to localStorage', () => {
    setLocale('zh-CN')
    expect(getLocale()).toBe('zh-CN')
    expect(getIntlLocale()).toBe('zh-CN')
    expect(t('common.cancel')).toBe('取消')
    expect(t('web.continueWith', { provider: 'Google' })).toBe('使用 Google 继续')
    expect(localStorage.getItem('rowboat-locale')).toBe('zh-CN')

    setLocale('en')
    expect(getLocale()).toBe('en')
    expect(getIntlLocale()).toBe('en-US')
    expect(t('common.cancel')).toBe('Cancel')
    expect(localStorage.getItem('rowboat-locale')).toBe('en')
  })

  it('has 100% key parity between en and zh-CN with no empty values', () => {
    const enKeys = Object.keys(en).sort()
    const zhKeys = Object.keys(zhCN).sort()
    expect(zhKeys).toEqual(enKeys)
    for (const key of zhKeys) {
      expect(zhCN[key as keyof typeof zhCN].trim().length).toBeGreaterThan(0)
    }
  })
})
