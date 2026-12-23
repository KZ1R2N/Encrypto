/**
 * Cloud Firestore Zero-Knowledge Vault Service
 *
 * Schema:
 *   vaults/{uid}/meta/salt   -> { salt, iterations, algorithm, createdAt }
 *   vaults/{uid}/meta/canary -> { ciphertext, iv, createdAt }
 *   vaults/{uid}/items/{id}  -> { ciphertext, iv, updatedAt }  (strictly encrypted payload only)
 */

import {
  doc,
  collection,
  getDoc,
  setDoc,
  addDoc,
  deleteDoc,
  onSnapshot,
  serverTimestamp,
  query,
  orderBy,
} from 'firebase/firestore';
import { db } from './firebase.js';
import {
  VAULT_PBKDF2_ITERATIONS,
  generateSaltBase64,
  deriveAesKey,
  createCanary,
  verifyCanary,
  encryptVaultEntry,
  decryptVaultEntry,
} from './crypto.js';

function saltDocRef(uid) {
  return doc(db, 'vaults', uid, 'meta', 'salt');
}

function canaryDocRef(uid) {
  return doc(db, 'vaults', uid, 'meta', 'canary');
}

function itemsCollectionRef(uid) {
  return collection(db, 'vaults', uid, 'items');
}

function itemDocRef(uid, itemId) {
  return doc(db, 'vaults', uid, 'items', itemId);
}

/**
 * Fetch vault salt and verification canary metadata from Firestore.
 */
export async function fetchVaultMeta(uid) {
  const [saltSnap, canarySnap] = await Promise.all([
    getDoc(saltDocRef(uid)),
    getDoc(canaryDocRef(uid)),
  ]);

  const hasSalt = saltSnap.exists() && Boolean(saltSnap.data()?.salt);
  const hasCanary = canarySnap.exists() && Boolean(canarySnap.data()?.ciphertext);

  return {
    isInitialized: hasSalt && hasCanary,
    saltDoc: hasSalt ? saltSnap.data() : null,
    canaryDoc: hasCanary ? canarySnap.data() : null,
  };
}

/**
 * Initialize a brand-new user vault: generate 16-byte salt, derive 256-bit AES key
 * (PBKDF2-SHA256, 600,000 iterations), encrypt the verification canary, and store meta docs.
 */
export async function initializeVault(uid, masterPassword) {
  const salt = generateSaltBase64();
  const cryptoKey = await deriveAesKey(masterPassword, salt, VAULT_PBKDF2_ITERATIONS);
  const canary = await createCanary(cryptoKey);

  await Promise.all([
    setDoc(saltDocRef(uid), {
      salt,
      iterations: VAULT_PBKDF2_ITERATIONS,
      algorithm: 'PBKDF2-SHA256',
      createdAt: serverTimestamp(),
    }),
    setDoc(canaryDocRef(uid), {
      ciphertext: canary.ciphertext,
      iv: canary.iv,
      createdAt: serverTimestamp(),
    }),
  ]);

  return { cryptoKey, salt };
}

/**
 * Derive the vault key from the user's Master Password and verify it immediately
 * against the encrypted verification canary stored in Firestore.
 */
export async function unlockVaultWithMasterPassword(uid, masterPassword, cachedMeta = null) {
  const meta = cachedMeta || (await fetchVaultMeta(uid));
  if (!meta.isInitialized || !meta.saltDoc || !meta.canaryDoc) {
    const err = new Error('Vault is not initialized yet.');
    err.code = 'VAULT_NOT_INITIALIZED';
    throw err;
  }

  const iterations = Number(meta.saltDoc.iterations) || VAULT_PBKDF2_ITERATIONS;
  const cryptoKey = await deriveAesKey(masterPassword, meta.saltDoc.salt, iterations);
  const isValid = await verifyCanary(cryptoKey, meta.canaryDoc);

  if (!isValid) {
    const err = new Error('Incorrect Master Password. Unable to decrypt vault.');
    err.code = 'INVALID_MASTER_PASSWORD';
    throw err;
  }

  return { cryptoKey, salt: meta.saltDoc.salt };
}

/**
 * Subscribe to encrypted vault items in Firestore and decrypt them client-side.
 */
export function subscribeVaultItems(uid, cryptoKey, onItems, onError) {
  const q = query(itemsCollectionRef(uid), orderBy('updatedAt', 'desc'));

  return onSnapshot(
    q,
    async (snapshot) => {
      try {
        const decryptedItems = [];
        for (const docSnap of snapshot.docs) {
          const data = docSnap.data();
          if (!data?.ciphertext || !data?.iv) continue;
          try {
            const payload = await decryptVaultEntry(cryptoKey, data.ciphertext, data.iv);
            const updatedAtMs =
              typeof data.updatedAt?.toMillis === 'function'
                ? data.updatedAt.toMillis()
                : Date.now();
            decryptedItems.push({
              id: docSnap.id,
              ...payload,
              updatedAt: updatedAtMs,
            });
          } catch (decryptErr) {
            console.warn(`Skipping entry ${docSnap.id} that failed decryption:`, decryptErr);
          }
        }
        onItems(decryptedItems);
      } catch (err) {
        onError?.(err);
      }
    },
    (err) => {
      onError?.(err);
    }
  );
}

/**
 * Encrypt a vault item client-side (fresh 12-byte IV) and store ONLY { ciphertext, iv, updatedAt }.
 */
export async function saveVaultItem(uid, cryptoKey, entry, existingId = null) {
  const { ciphertext, iv } = await encryptVaultEntry(cryptoKey, entry);
  const record = {
    ciphertext,
    iv,
    updatedAt: serverTimestamp(),
  };

  if (existingId) {
    await setDoc(itemDocRef(uid, existingId), record);
    return existingId;
  }

  const ref = await addDoc(itemsCollectionRef(uid), record);
  return ref.id;
}

/**
 * Permanently delete an encrypted vault item from Firestore.
 */
export async function deleteVaultItem(uid, itemId) {
  await deleteDoc(itemDocRef(uid, itemId));
}
