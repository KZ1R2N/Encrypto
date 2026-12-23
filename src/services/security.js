/**
 * Biometric Fingerprint + App PIN Security Service
 *
 * - Native Android BiometricPrompt & Android Keystore storage via @capgo/capacitor-native-biometric
 * - Local App PIN stored strictly as a salted PBKDF2-SHA256 hash in @capacitor/preferences
 * - Master Password stored securely in Android Keystore (via setCredentials/getCredentials) for
 *   biometric unlock AND encrypted locally with a PIN-derived AES-256-GCM key for PIN unlock.
 */

import { Capacitor } from '@capacitor/core';
import { Preferences } from '@capacitor/preferences';
import { Clipboard } from '@capacitor/clipboard';
import { NativeBiometric, BiometryType } from '@capgo/capacitor-native-biometric';
import {
  hashPin,
  verifyPinHash,
  wrapMasterPasswordWithPin,
  unwrapMasterPasswordWithPin,
} from './crypto.js';
import { copySensitiveAndroid } from './assistant.js';

function pinHashKey(uid) {
  return `encrypto_pin_hash_${uid}`;
}

function pinWrapKey(uid) {
  return `encrypto_pin_wrap_${uid}`;
}

function biometricEnabledKey(uid) {
  return `encrypto_bio_enabled_${uid}`;
}

function keystoreServerId(uid) {
  return `com.kz1r2n.encrypto.vault.${uid}`;
}

export function getBiometryLabel(biometryType) {
  switch (biometryType) {
    case BiometryType.FINGERPRINT:
    case BiometryType.TOUCH_ID:
      return 'Fingerprint';
    case BiometryType.FACE_AUTHENTICATION:
    case BiometryType.FACE_ID:
      return 'Face Unlock';
    case BiometryType.IRIS_AUTHENTICATION:
      return 'Iris';
    case BiometryType.MULTIPLE:
      return 'Biometrics';
    default:
      return 'Fingerprint';
  }
}

/**
 * Check if native biometric hardware is available and enrolled on this device.
 */
export async function checkBiometricAvailability() {
  if (!Capacitor.isNativePlatform()) {
    return {
      isAvailable: false,
      biometryType: BiometryType.NONE,
      label: 'Fingerprint',
    };
  }

  try {
    const result = await NativeBiometric.isAvailable({ useFallback: false });
    return {
      isAvailable: Boolean(result?.isAvailable),
      biometryType: result?.biometryType ?? BiometryType.NONE,
      label: getBiometryLabel(result?.biometryType),
      errorCode: result?.errorCode,
    };
  } catch {
    return {
      isAvailable: false,
      biometryType: BiometryType.NONE,
      label: 'Fingerprint',
    };
  }
}

/**
 * Read local App Lock configuration for a signed-in user.
 */
export async function getSecurityConfig(uid) {
  const [pinHashRes, pinWrapRes, bioEnabledRes, bioAvail] = await Promise.all([
    Preferences.get({ key: pinHashKey(uid) }),
    Preferences.get({ key: pinWrapKey(uid) }),
    Preferences.get({ key: biometricEnabledKey(uid) }),
    checkBiometricAvailability(),
  ]);

  let pinRecord = null;
  if (pinHashRes.value) {
    try {
      pinRecord = JSON.parse(pinHashRes.value);
    } catch {
      pinRecord = null;
    }
  }

  const hasPin = Boolean(pinRecord?.hash && pinRecord?.salt && pinWrapRes.value);
  const biometricEnabled = bioEnabledRes.value === 'true' && bioAvail.isAvailable;

  return {
    hasPin,
    pinLength: pinRecord?.length || 4,
    biometricEnabled,
    biometricAvailable: bioAvail.isAvailable,
    biometricLabel: bioAvail.label,
  };
}

/**
 * Store Master Password in Android Keystore via NativeBiometric.setCredentials.
 */
async function storeKeystoreMasterPassword(uid, masterPassword) {
  if (!Capacitor.isNativePlatform()) return;
  await NativeBiometric.setCredentials({
    server: keystoreServerId(uid),
    username: uid,
    password: masterPassword,
  });
}

/**
 * Delete Master Password from Android Keystore.
 */
async function deleteKeystoreMasterPassword(uid) {
  if (!Capacitor.isNativePlatform()) return;
  try {
    await NativeBiometric.deleteCredentials({
      server: keystoreServerId(uid),
    });
  } catch {
    // Ignore if no credentials were stored
  }
}

/**
 * Configure App Lock (4-to-6 digit PIN + optional Fingerprint Unlock) on first unlock.
 */
export async function setupAppLock(uid, { pin, masterPassword, enableBiometric = false }) {
  const pinHashRecord = await hashPin(pin);
  const wrappedMaster = await wrapMasterPasswordWithPin(masterPassword, pin);

  let biometricSaved = false;
  if (enableBiometric) {
    const bioAvail = await checkBiometricAvailability();
    if (bioAvail.isAvailable) {
      await NativeBiometric.verifyIdentity({
        title: 'Enable Fingerprint Unlock',
        subtitle: 'Confirm your fingerprint to secure Encrypto',
        description: 'Your Master Password will be protected by Android Keystore.',
        negativeButtonText: 'Cancel',
        maxAttempts: 3,
      });
      await storeKeystoreMasterPassword(uid, masterPassword);
      biometricSaved = true;
    }
  }

  await Promise.all([
    Preferences.set({ key: pinHashKey(uid), value: JSON.stringify(pinHashRecord) }),
    Preferences.set({ key: pinWrapKey(uid), value: JSON.stringify(wrappedMaster) }),
    Preferences.set({ key: biometricEnabledKey(uid), value: biometricSaved ? 'true' : 'false' }),
  ]);

  return {
    hasPin: true,
    pinLength: pin.length,
    biometricEnabled: biometricSaved,
  };
}

/**
 * Verify a candidate App PIN against the stored salted PBKDF2 hash.
 */
export async function verifyAppPin(uid, pin) {
  const { value } = await Preferences.get({ key: pinHashKey(uid) });
  if (!value) return false;
  try {
    const record = JSON.parse(value);
    return await verifyPinHash(pin, record);
  } catch {
    return false;
  }
}

/**
 * Verify App PIN and unwrap the Master Password so the vault can be decrypted.
 */
export async function unlockMasterPasswordWithPin(uid, pin) {
  const isValid = await verifyAppPin(uid, pin);
  if (!isValid) {
    const err = new Error('Incorrect App PIN.');
    err.code = 'INVALID_PIN';
    throw err;
  }

  const { value } = await Preferences.get({ key: pinWrapKey(uid) });
  if (!value) {
    const err = new Error('Local vault key record missing. Please unlock with Master Password.');
    err.code = 'MISSING_WRAPPED_KEY';
    throw err;
  }

  const wrappedRecord = JSON.parse(value);
  return unwrapMasterPasswordWithPin(wrappedRecord, pin);
}

/**
 * Prompt Android BiometricPrompt and retrieve the Master Password from Android Keystore.
 */
export async function unlockMasterPasswordWithBiometric(
  uid,
  {
    title = 'Unlock Encrypto',
    subtitle = 'Authenticate to access your encrypted vault',
    negativeButtonText = 'Use PIN',
  } = {}
) {
  if (!Capacitor.isNativePlatform()) {
    const err = new Error('Biometrics are only available on native mobile devices.');
    err.code = 'BIOMETRICS_UNAVAILABLE';
    throw err;
  }

  await NativeBiometric.verifyIdentity({
    title,
    subtitle,
    negativeButtonText,
    useFallback: false,
    maxAttempts: 3,
  });

  const credentials = await NativeBiometric.getCredentials({
    server: keystoreServerId(uid),
  });

  if (!credentials?.password) {
    const err = new Error('No biometric credentials found. Unlock with PIN or Master Password.');
    err.code = 'MISSING_BIOMETRIC_CREDENTIALS';
    throw err;
  }

  return credentials.password;
}

/**
 * Fresh native BiometricPrompt verification used by the Per-Password Gate
 * (before revealing or copying any password inside the unlocked vault).
 */
export async function verifyBiometricForPasswordGate({
  title = 'Verify Identity',
  subtitle = 'Authenticate to access this password',
  negativeButtonText = 'Use PIN',
} = {}) {
  if (!Capacitor.isNativePlatform()) {
    throw new Error('Biometrics unavailable on web.');
  }

  await NativeBiometric.verifyIdentity({
    title,
    subtitle,
    negativeButtonText,
    useFallback: false,
    maxAttempts: 3,
  });
  return true;
}

/**
 * Change the user's App PIN (verifies current PIN, re-hashes new PIN, re-wraps Master Password).
 */
export async function changeAppPin(uid, { currentPin, newPin, masterPassword }) {
  const isCurrentValid = await verifyAppPin(uid, currentPin);
  if (!isCurrentValid) {
    const err = new Error('Current PIN is incorrect.');
    err.code = 'INVALID_PIN';
    throw err;
  }

  const resolvedMaster = masterPassword || (await unlockMasterPasswordWithPin(uid, currentPin));
  const newPinHash = await hashPin(newPin);
  const newWrapped = await wrapMasterPasswordWithPin(resolvedMaster, newPin);

  await Promise.all([
    Preferences.set({ key: pinHashKey(uid), value: JSON.stringify(newPinHash) }),
    Preferences.set({ key: pinWrapKey(uid), value: JSON.stringify(newWrapped) }),
  ]);

  return { pinLength: newPin.length };
}

/**
 * Enable or disable Fingerprint Unlock from Settings.
 */
export async function setBiometricEnabled(uid, enable, masterPassword) {
  if (enable) {
    const bioAvail = await checkBiometricAvailability();
    if (!bioAvail.isAvailable) {
      throw new Error('Biometric hardware is not available or not enrolled on this device.');
    }
    if (!masterPassword) {
      throw new Error('Vault must be unlocked to enable Fingerprint Unlock.');
    }
    await NativeBiometric.verifyIdentity({
      title: 'Enable Fingerprint Unlock',
      subtitle: 'Verify your fingerprint to turn on biometric unlock',
      negativeButtonText: 'Cancel',
      useFallback: false,
      maxAttempts: 3,
    });
    await storeKeystoreMasterPassword(uid, masterPassword);
    await Preferences.set({ key: biometricEnabledKey(uid), value: 'true' });
    return true;
  }

  await deleteKeystoreMasterPassword(uid);
  await Preferences.set({ key: biometricEnabledKey(uid), value: 'false' });
  return false;
}

/**
 * Wipe all local PIN, wrapped key, and Android Keystore credentials for this user.
 */
export async function clearLocalSecurityData(uid) {
  if (!uid) return;
  await Promise.all([
    Preferences.remove({ key: pinHashKey(uid) }),
    Preferences.remove({ key: pinWrapKey(uid) }),
    Preferences.remove({ key: biometricEnabledKey(uid) }),
    deleteKeystoreMasterPassword(uid),
  ]);
}

/**
 * Copy text to clipboard using Android sensitive clipboard (EXTRA_IS_SENSITIVE) for passwords,
 * Capacitor Clipboard on native, or browser Clipboard API on web.
 */
export async function copyToClipboard(text, { sensitive = false } = {}) {
  if (sensitive && Capacitor.isNativePlatform()) {
    const ok = await copySensitiveAndroid(text);
    if (ok) return;
  }
  if (Capacitor.isNativePlatform()) {
    await Clipboard.write({ string: String(text) });
    return;
  }
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(String(text));
    return;
  }
  const textarea = document.createElement('textarea');
  textarea.value = String(text);
  textarea.style.position = 'fixed';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  textarea.focus();
  textarea.select();
  document.execCommand('copy');
  document.body.removeChild(textarea);
}
