/**
 * Capacitor-Compatible Google Sign-In & Firebase Auth Service
 *
 * - On Android (Capacitor native): uses @capgo/capacitor-social-login (Android Credential Manager /
 *   Google Identity Services) to obtain a Google ID token natively (no WebView OAuth 403 error),
 *   then authenticates with Firebase using signInWithCredential(GoogleAuthProvider.credential(idToken)).
 * - On Web: uses Firebase signInWithPopup with automatic fallback to signInWithRedirect.
 */

import { Capacitor } from '@capacitor/core';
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

export const DEFAULT_GOOGLE_WEB_CLIENT_ID =
  '357263393545-ce71j9pt6e6csagbfn1ur4oedves99nk.apps.googleusercontent.com';

let socialLoginInitializedFor = null;

export function isNativePlatform() {
  return Capacitor.isNativePlatform();
}

export function getGoogleWebClientId() {
  const envClientId = (import.meta.env?.VITE_GOOGLE_WEB_CLIENT_ID || '').trim();
  return envClientId || DEFAULT_GOOGLE_WEB_CLIENT_ID;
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
    const webClientId = getGoogleWebClientId();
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
        'Google Sign-In did not return an ID token. Verify com.kz1r2n.encrypto and the debug SHA-1 fingerprint are registered in Firebase Console.'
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
