/**
 * JS Bridge for Encrypto's Native Android Notification Panel Assistant
 *
 * Keeps Google Password Manager untouched while offering:
 * - Quiet notification panel "Copy Password" prompt when opening a matching site or app
 * - Quiet notification panel "Save / Generate & Save" prompt on login/signup pages
 * - Android 13+ EXTRA_IS_SENSITIVE hidden clipboard copying
 */

import { Capacitor, registerPlugin } from '@capacitor/core';

const EncryptoAssistant = registerPlugin('EncryptoAssistant');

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
 * notification lookup store. Passwords are NEVER included.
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
      accessibilityEnabled: false,
      notificationsEnabled: false,
      androidSdkInt: 0,
    };
  }
  try {
    const res = await EncryptoAssistant.getStatus();
    return {
      supported: true,
      accessibilityEnabled: Boolean(res?.accessibilityEnabled),
      notificationsEnabled: Boolean(res?.notificationsEnabled),
      androidSdkInt: Number(res?.androidSdkInt) || 0,
    };
  } catch {
    return {
      supported: true,
      accessibilityEnabled: false,
      notificationsEnabled: false,
      androidSdkInt: 0,
    };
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

export async function openAccessibilitySettings() {
  if (!isAndroidNative()) return;
  await EncryptoAssistant.openAccessibilitySettings();
}

export async function openAppDetailsSettings() {
  if (!isAndroidNative()) return;
  await EncryptoAssistant.openAppDetailsSettings();
}

export async function openNotificationSettings() {
  if (!isAndroidNative()) return;
  await EncryptoAssistant.openNotificationSettings();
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

/**
 * Copy a password to the Android clipboard marked EXTRA_IS_SENSITIVE so Android hides it
 * as dots in clipboard popups and keyboard history.
 */
export async function copySensitiveAndroid(text) {
  if (!isAndroidNative()) return false;
  try {
    await EncryptoAssistant.copySensitive({ text: String(text) });
    return true;
  } catch {
    return false;
  }
}

/**
 * Return smoothly to the previous app (e.g. Chrome or the login app) after copying a password.
 */
export async function minimizeToPreviousApp() {
  if (!isAndroidNative()) return;
  try {
    await EncryptoAssistant.minimizeToPreviousApp();
  } catch {
    // Non-fatal
  }
}

const ICON_THEME_STORAGE_KEY = 'encrypto_icon_theme';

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
