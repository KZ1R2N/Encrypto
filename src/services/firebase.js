/**
 * Firebase v10+ Modular SDK Initialization for Encrypto
 */

import { initializeApp, getApps, getApp } from 'firebase/app';
import {
  initializeAuth,
  getAuth,
  indexedDBLocalPersistence,
  browserLocalPersistence,
  browserPopupRedirectResolver,
} from 'firebase/auth';
import {
  initializeFirestore,
  getFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
} from 'firebase/firestore';

export const firebaseConfig = {
  apiKey: 'AIzaSyCPJchVy05Aqt8OoGxA7Ee5QxMBp_y__cA',
  authDomain: 'encrypto-acbf3.firebaseapp.com',
  projectId: 'encrypto-acbf3',
  storageBucket: 'encrypto-acbf3.firebasestorage.app',
  messagingSenderId: '357263393545',
  appId: '1:357263393545:web:2eb52b1476e7b493a8c9d8',
};

export const firebaseApp = getApps().length ? getApp() : initializeApp(firebaseConfig);

let authInstance;
try {
  authInstance = initializeAuth(firebaseApp, {
    persistence: [indexedDBLocalPersistence, browserLocalPersistence],
    popupRedirectResolver: browserPopupRedirectResolver,
  });
} catch {
  authInstance = getAuth(firebaseApp);
}

let dbInstance;
try {
  dbInstance = initializeFirestore(firebaseApp, {
    localCache: persistentLocalCache({
      tabManager: persistentMultipleTabManager(),
    }),
  });
} catch {
  dbInstance = getFirestore(firebaseApp);
}

export const auth = authInstance;
export const db = dbInstance;
