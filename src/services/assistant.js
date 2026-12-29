/**
 * JS Bridge for Encrypto's Play Protect–Safe Native Android Integration
 *
 * - Official Android AutofillService (reads app names, website URLs, and masked passwords cleanly)
 * - Quick Settings Tile in the notification panel (1-tap vault access anywhere)
 * - Share-to-Encrypto (Share page title & URL from Chrome directly to Encrypto)
 * - Android 13+ EXTRA_IS_SENSITIVE hidden clipboard copying
 * - Dynamic Nothing-inspired Dark / Light launcher icon switching
 */

import { Capacitor, registerPlugin } from '@capacitor/core';

const EncryptoAssistant = registerPlugin('EncryptoAssistant');
const ICON_THEME_STORAGE_KEY = 'encrypto_icon_theme';

function extractDomain(url) {
  if (!url) return '';
  try {
    const withProto = /^https?:\/\//i.test(url) ? url : `https://${url}`;
    const host = new URL(withProto).hostname.toLowerCase();
    return host.startsWith('www.') ? host.slice(4) : host;
  } catch {
    return '';
  }
}

export function isAndroidNative() {
  return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
}

/**
 * Sync ONLY non-secret metadata (id, title, username, url, domain) to Android's local
 * Autofill matching index. Passwords are NEVER included.
 */
export async function syncAssistantIndex(items) {
  if (!isAndroidNative()) return;
  try {
    const entries = (items || []).map((item) => ({
      id: item.id,
      title: item.title || '',
      username: item.username || '',
      url: item.url || '',
      domain: extractDomain(item.url),
    }));
    await EncryptoAssistant.syncIndex({ entries });
  } catch (err) {
    console.warn('syncAssistantIndex failed:', err);
  }
}

export async function clearAssistantIndex() {
  if (!isAndroidNative()) return;
  try {
    await EncryptoAssistant.clearIndex();
  } catch {
    // Ignore on cleanup
  }
}

export async function getAssistantStatus() {
  if (!isAndroidNative()) {
    return {
      supported: false,
      autofillSupported: false,
      autofillEnabled: false,
      notificationsEnabled: false,
      canRequestAddTile: false,
      androidSdkInt: 0,
    };
  }
  try {
    const res = await EncryptoAssistant.getStatus();
    return {
      supported: true,
      autofillSupported: Boolean(res?.autofillSupported),
      autofillEnabled: Boolean(res?.autofillEnabled),
      notificationsEnabled: Boolean(res?.notificationsEnabled),
      canRequestAddTile: Boolean(res?.canRequestAddTile),
      androidSdkInt: Number(res?.androidSdkInt) || 0,
    };
  } catch {
    return {
      supported: true,
      autofillSupported: false,
      autofillEnabled: false,
      notificationsEnabled: false,
      canRequestAddTile: false,
      androidSdkInt: 0,
    };
  }
}

export async function openAutofillSettings() {
  if (!isAndroidNative()) return;
  await EncryptoAssistant.openAutofillSettings();
}

export async function requestAddQuickTile() {
  if (!isAndroidNative()) return { added: false, manualRequired: true };
  try {
    return await EncryptoAssistant.requestAddQuickTile();
  } catch {
    return { added: false, manualRequired: true };
  }
}

export async function requestAssistantNotificationPermission() {
  if (!isAndroidNative()) return false;
  try {
    const res = await EncryptoAssistant.requestNotificationPermission();
    return Boolean(res?.granted);
  } catch {
    return false;
  }
}

export async function openNotificationSettings() {
  if (!isAndroidNative()) return;
  await EncryptoAssistant.openNotificationSettings();
}

export async function completeAutofill({ title, username, password }) {
  if (!isAndroidNative()) return;
  await EncryptoAssistant.completeAutofill({
    title: String(title || 'Encrypto'),
    username: String(username || ''),
    password: String(password || ''),
  });
}

export async function cancelAutofill() {
  if (!isAndroidNative()) return;
  try {
    await EncryptoAssistant.cancelAutofill();
  } catch {
    // Ignore
  }
}

export async function consumePendingAssistantAction() {
  if (!isAndroidNative()) return null;
  try {
    const res = await EncryptoAssistant.getPendingAction();
    if (res?.action?.action) {
      await EncryptoAssistant.clearPendingAction();
      return res.action;
    }
    return null;
  } catch {
    return null;
  }
}

export function listenAssistantActions(callback) {
  if (!isAndroidNative()) return () => {};
  let handle = null;
  EncryptoAssistant.addListener('assistantAction', async (payload) => {
    try {
      await EncryptoAssistant.clearPendingAction();
    } catch {
      // Ignore
    }
    if (payload?.action) {
      callback(payload);
    }
  }).then((h) => {
    handle = h;
  });

  return () => {
    if (handle) {
      handle.remove();
    }
  };
}

export async function copySensitiveAndroid(text) {
  if (!isAndroidNative()) return false;
  try {
    await EncryptoAssistant.copySensitive({ text: String(text) });
    return true;
  } catch {
    return false;
  }
}

export async function minimizeToPreviousApp() {
  if (!isAndroidNative()) return;
  try {
    await EncryptoAssistant.minimizeToPreviousApp();
  } catch {
    // Non-fatal
  }
}

export async function getAppIconTheme() {
  if (isAndroidNative()) {
    try {
      const res = await EncryptoAssistant.getIconTheme();
      return res?.theme === 'light' ? 'light' : 'dark';
    } catch {
      return 'dark';
    }
  }
  try {
    return localStorage.getItem(ICON_THEME_STORAGE_KEY) === 'light' ? 'light' : 'dark';
  } catch {
    return 'dark';
  }
}

export async function setAppIconTheme(theme) {
  const normalized = theme === 'light' ? 'light' : 'dark';
  try {
    localStorage.setItem(ICON_THEME_STORAGE_KEY, normalized);
  } catch {
    // Ignore storage errors
  }
  if (isAndroidNative()) {
    const res = await EncryptoAssistant.setIconTheme({ theme: normalized });
    return res?.theme === 'light' ? 'light' : 'dark';
  }
  return normalized;
}
