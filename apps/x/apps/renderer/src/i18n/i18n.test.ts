import { describe, expect, it, beforeEach } from 'vitest'
import { en } from './locales/en'
import { zhCN } from './locales/zh-CN'
import { getLocale, setLocale, t, getIntlLocale } from './index'

describe('i18n', () => {
  beforeEach(() => {
    localStorage.clear()
    setLocale('zh-CN')
  })

  it('defaults to zh-CN and translates strings', () => {
    expect(getLocale()).toBe('zh-CN')
    expect(getIntlLocale()).toBe('zh-CN')
    expect(t('common.cancel')).toBe('取消')
    expect(t('web.continueWith', { provider: 'Google' })).toBe('使用 Google 继续')
  })

  it('switches to en and persists to localStorage', () => {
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
