/**
 * Capacitor-Compatible Google Sign-In & Firebase Auth Service
 *
 * - On Android (Capacitor native): uses @capgo/capacitor-social-login (Android Credential Manager /
 *   Google Identity Services) to obtain a Google ID token natively (no WebView OAuth 403 error),
 *   then authenticates with Firebase using signInWithCredential(GoogleAuthProvider.credential(idToken)).
 * - On Web: uses Firebase signInWithPopup with automatic fallback to signInWithRedirect.
 */

import { Capacitor } from '@capacitor/core';
import { Preferences } from '@capacitor/preferences';
import { SocialLogin } from '@capgo/capacitor-social-login';
import {
  GoogleAuthProvider,
  signInWithCredential,
  signInWithPopup,
  signInWithRedirect,
  getRedirectResult,
  onAuthStateChanged,
  signOut,
} from 'firebase/auth';
import { auth } from './firebase.js';

const WEB_CLIENT_ID_STORAGE_KEY = 'encrypto_google_web_client_id';
const ENV_GOOGLE_WEB_CLIENT_ID = (import.meta.env?.VITE_GOOGLE_WEB_CLIENT_ID || '').trim();

let socialLoginInitializedFor = null;

export function isNativePlatform() {
  return Capacitor.isNativePlatform();
}

export async function getGoogleWebClientId() {
  if (ENV_GOOGLE_WEB_CLIENT_ID) {
    return ENV_GOOGLE_WEB_CLIENT_ID;
  }
  try {
    const { value } = await Preferences.get({ key: WEB_CLIENT_ID_STORAGE_KEY });
    return (value || '').trim();
  } catch {
    return '';
  }
}

export async function saveGoogleWebClientId(clientId) {
  const cleaned = String(clientId || '').trim();
  if (cleaned) {
    await Preferences.set({ key: WEB_CLIENT_ID_STORAGE_KEY, value: cleaned });
  } else {
    await Preferences.remove({ key: WEB_CLIENT_ID_STORAGE_KEY });
  }
  socialLoginInitializedFor = null;
  return cleaned;
}

async function ensureSocialLoginInitialized(webClientId) {
  if (socialLoginInitializedFor === webClientId) {
    return;
  }
  await SocialLogin.initialize({
    google: {
      webClientId,
      mode: 'online',
    },
  });
  socialLoginInitializedFor = webClientId;
}

/**
 * Resolve any pending web redirect result on app boot.
 */
export async function resolvePendingRedirectSignIn() {
  if (isNativePlatform()) {
    return null;
  }
  try {
    const result = await getRedirectResult(auth);
    return result?.user || null;
  } catch {
    return null;
  }
}

/**
 * Subscribe to Firebase Auth state changes.
 */
export function subscribeAuthState(callback) {
  return onAuthStateChanged(auth, callback);
}

/**
 * Execute Google Sign-In using native Credential Manager on Android or popup/redirect on web.
 */
export async function signInWithGoogle() {
  if (isNativePlatform()) {
    const webClientId = await getGoogleWebClientId();
    if (!webClientId) {
      const err = new Error(
        'Google OAuth Web Client ID is required for native Android Google Sign-In. Paste it from Firebase Console -> Authentication -> Sign-in method -> Google -> Web SDK configuration.'
      );
      err.code = 'MISSING_WEB_CLIENT_ID';
      throw err;
    }

    await ensureSocialLoginInitialized(webClientId);

    const response = await SocialLogin.login({
      provider: 'google',
      options: {
        scopes: ['email', 'profile'],
      },
    });

    const idToken = response?.result?.idToken;
    const accessToken = response?.result?.accessToken?.token || null;

    if (!idToken) {
      throw new Error(
        'Google Sign-In did not return an ID token. Verify your OAuth Web Client ID and SHA-1 fingerprint in Firebase Console.'
      );
    }

    const credential = GoogleAuthProvider.credential(idToken, accessToken);
    const userCredential = await signInWithCredential(auth, credential);
    return userCredential.user;
  }

  // Web browser flow
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });

  try {
    const userCredential = await signInWithPopup(auth, provider);
    return userCredential.user;
  } catch (error) {
    if (
      error?.code === 'auth/popup-blocked' ||
      error?.code === 'auth/operation-not-supported-in-this-environment'
    ) {
      await signInWithRedirect(auth, provider);
      return null;
    }
    throw error;
  }
}

/**
 * Sign out of both Firebase Auth and native Google SocialLogin.
 */
export async function signOutUser() {
  if (isNativePlatform()) {
    try {
      await SocialLogin.logout({ provider: 'google' });
    } catch {
      // Ignore if native provider wasn't initialized yet
    }
  }
  await signOut(auth);
}
