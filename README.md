# Encrypto

Zero-knowledge Android Password Manager built with **Vite + vanilla HTML/CSS/JavaScript**, **Web Crypto API**, **Firebase Auth & Cloud Firestore**, **Capacitor 6 (Android)**, and **`@capgo/capacitor-native-biometric`**.

- **App Name:** `Encrypto`
- **Android Package ID:** `com.kz1r2n.encrypto`

## Security Architecture

1. **Zero-Knowledge Client-Side Encryption (`src/services/crypto.js`):**
   - After Google Sign-In, the user sets or enters a **Master Password** that is never sent to Firebase and never stored in plaintext.
   - Derives a non-extractable 256-bit AES-GCM key via **PBKDF2 (SHA-256, 600,000 iterations)** using a unique random 16-byte salt stored at `vaults/{uid}/meta/salt`.
   - Verifies the Master Password immediately via an encrypted canary stored at `vaults/{uid}/meta/canary`.
   - Encrypts every entry (`title`, `username`, `password`, `url`, `notes`) client-side using **AES-256-GCM** with a fresh random 12-byte IV per save. Firestore stores strictly `{ ciphertext, iv, updatedAt }` under `vaults/{uid}/items/{itemId}`.

2. **Biometric Fingerprint + App PIN Protection (`src/services/security.js`):**
   - On first unlock, sets up a 4-to-6 digit **App PIN** (stored locally as a salted PBKDF2-SHA256 hash) and optionally enables **Android Fingerprint / BiometricPrompt Unlock** backed by Android Keystore (`@capgo/capacitor-native-biometric`).
   - Automatically locks the vault and wipes in-memory keys whenever the app goes to the background or after **2 minutes of inactivity**, requiring Fingerprint or App PIN (with a **Use PIN** fallback) to unlock.
   - **Per-Password Gate:** Inside the unlocked vault, all passwords remain masked (`••••••••••••`). Tapping **Show** or **Copy** on any password triggers a fresh Fingerprint or App PIN verification modal before revealing or copying that specific password. Revealed passwords automatically re-mask after **15 seconds**.
   - Android `FLAG_SECURE` is enabled in `MainActivity.java` to prevent screenshots and hide vault contents in Recents, and `android:allowBackup="false"` is configured in `AndroidManifest.xml`.

## Firebase & Android Google Sign-In Setup

1. In **Firebase Console** (`encrypto-acbf3`):
   - Enable **Authentication → Sign-in method → Google**.
   - Register your Android app (`com.kz1r2n.encrypto`) and add your debug/release SHA-1 certificate fingerprint under **Project Settings → Your apps → Android**.
   - Copy the **Web client ID** (`...apps.googleusercontent.com`) from **Authentication → Sign-in method → Google → Web SDK configuration**.
   - Either:
     - Add it as a GitHub Repository Variable named `VITE_GOOGLE_WEB_CLIENT_ID` (baked automatically into APK builds), **or**
     - Paste it once directly inside the Encrypto Android Sign-In screen under **Android Google OAuth Client ID**.
2. Deploy the Firestore security rules from [`firestore.rules`](./firestore.rules) in Firebase Console → Firestore Database → Rules.

## Local Development

```bash
npm install
npm test
npm run dev
```

Build and sync Capacitor Android:

```bash
npm run build
npx cap sync android
```

## Automated Android APK Builds

Every push to `main` triggers [`.github/workflows/build-apk.yml`](./.github/workflows/build-apk.yml), which runs unit tests, builds the Vite bundle, syncs Capacitor Android, compiles `android/app/build/outputs/apk/debug/app-debug.apk`, and uploads it as the downloadable GitHub Actions artifact **`Encrypto-debug-apk`**.
