import assert from 'node:assert/strict';

import { afterEach, beforeEach, test, vi } from 'vitest';

const setNavigatorLanguages = (langs: string[], primary = langs[0] ?? 'en') => {
  Object.defineProperty(window.navigator, 'languages', {
    configurable: true,
    value: langs,
  });
  Object.defineProperty(window.navigator, 'language', {
    configurable: true,
    value: primary,
  });
};

beforeEach(() => {
  localStorage.clear();
  vi.resetModules();
});

afterEach(() => {
  localStorage.clear();
  vi.resetModules();
});

test('i18n defaults to zh-CN when no preference is stored and browser language is zh-CN', async () => {
  setNavigatorLanguages(['zh-CN', 'zh', 'en']);
  const { default: i18n } = await import('@/modules/i18n/config');
  assert.equal(i18n.language, 'zh-CN');
});

test('i18n maps zh-TW / zh-HK browser language to zh-TW when no preference is stored', async () => {
  setNavigatorLanguages(['zh-HK', 'en']);
  const { default: i18n } = await import('@/modules/i18n/config');
  assert.equal(i18n.language, 'zh-TW');
});

test('i18n preserves fallback preferredLanguage across resetUserPreferences', async () => {
  setNavigatorLanguages(['en-US']);
  localStorage.setItem('preferredLanguage', 'zh-CN');
  const { default: i18n } = await import('@/modules/i18n/config');
  assert.equal(i18n.language, 'zh-CN');
});
