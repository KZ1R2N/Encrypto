/**
 * Zero-Knowledge Client-Side Cryptography (Web Crypto API)
 *
 * - Vault key derivation: PBKDF2-HMAC-SHA256, 600,000 iterations, 16-byte random salt -> 256-bit AES-GCM key.
 * - Entry encryption: AES-256-GCM with a fresh random 12-byte IV per encryption.
 * - Canary verification: Encrypts a known constant so Master Password correctness is verified locally.
 * - Local PIN hashing: PBKDF2-HMAC-SHA256, 150,000 iterations, 16-byte random salt, constant-time compare.
 * - PIN-wrapped Master Password: AES-256-GCM encrypted using a PIN-derived key so PIN unlock works seamlessly
 *   without ever storing the Master Password in plaintext.
 */

export const VAULT_PBKDF2_ITERATIONS = 600_000;
export const PIN_PBKDF2_ITERATIONS = 150_000;
export const SALT_BYTES = 16;
export const IV_BYTES = 12;
export const CANARY_PLAINTEXT = 'ENCRYPTO_VAULT_CANARY_V1::VERIFIED';

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function getCrypto() {
  const c = globalThis.crypto;
  if (!c || !c.subtle) {
    throw new Error(
      'Web Crypto API is unavailable. Encrypto requires a secure context (HTTPS or localhost).'
    );
  }
  return c;
}

export function bytesToBase64(bytes) {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

export function base64ToBytes(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function randomBytes(length) {
  const bytes = new Uint8Array(length);
  getCrypto().getRandomValues(bytes);
  return bytes;
}

export function generateSaltBase64(length = SALT_BYTES) {
  return bytesToBase64(randomBytes(length));
}

function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

/**
 * Derive a non-extractable 256-bit AES-GCM CryptoKey from a password/PIN and base64 salt.
 */
export async function deriveAesKey(secret, saltBase64, iterations = VAULT_PBKDF2_ITERATIONS) {
  if (typeof secret !== 'string' || secret.length === 0) {
    throw new Error('Secret must be a non-empty string.');
  }
  const cryptoApi = getCrypto();
  const saltBytes = base64ToBytes(saltBase64);

  const keyMaterial = await cryptoApi.subtle.importKey(
    'raw',
    textEncoder.encode(secret),
    { name: 'PBKDF2' },
    false,
    ['deriveKey']
  );

  return cryptoApi.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: saltBytes,
      iterations,
      hash: 'SHA-256',
    },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

/**
 * Encrypt an arbitrary UTF-8 string using AES-256-GCM with a fresh random 12-byte IV.
 */
export async function encryptString(cryptoKey, plaintext) {
  const cryptoApi = getCrypto();
  const iv = randomBytes(IV_BYTES);
  const encryptedBuffer = await cryptoApi.subtle.encrypt(
    { name: 'AES-GCM', iv },
    cryptoKey,
    textEncoder.encode(plaintext)
  );

  return {
    ciphertext: bytesToBase64(new Uint8Array(encryptedBuffer)),
    iv: bytesToBase64(iv),
  };
}

/**
 * Decrypt an AES-256-GCM base64 ciphertext + iv back into a UTF-8 string.
 */
export async function decryptString(cryptoKey, ciphertextBase64, ivBase64) {
  const cryptoApi = getCrypto();
  const ciphertextBytes = base64ToBytes(ciphertextBase64);
  const ivBytes = base64ToBytes(ivBase64);

  if (ivBytes.length !== IV_BYTES) {
    throw new Error('Invalid IV length for AES-256-GCM.');
  }

  const decryptedBuffer = await cryptoApi.subtle.decrypt(
    { name: 'AES-GCM', iv: ivBytes },
    cryptoKey,
    ciphertextBytes
  );

  return textDecoder.decode(decryptedBuffer);
}

/**
 * Encrypt a vault entry object ({ title, username, password, url, notes }) into { ciphertext, iv }.
 */
export async function encryptVaultEntry(cryptoKey, entry) {
  const normalized = {
    title: String(entry.title ?? '').trim(),
    username: String(entry.username ?? '').trim(),
    password: String(entry.password ?? ''),
    url: String(entry.url ?? '').trim(),
    notes: String(entry.notes ?? ''),
  };
  return encryptString(cryptoKey, JSON.stringify(normalized));
}

/**
 * Decrypt a vault entry from { ciphertext, iv }.
 */
export async function decryptVaultEntry(cryptoKey, ciphertextBase64, ivBase64) {
  const raw = await decryptString(cryptoKey, ciphertextBase64, ivBase64);
  const parsed = JSON.parse(raw);
  return {
    title: String(parsed.title ?? ''),
    username: String(parsed.username ?? ''),
    password: String(parsed.password ?? ''),
    url: String(parsed.url ?? ''),
    notes: String(parsed.notes ?? ''),
  };
}

/**
 * Create an encrypted verification canary stored in Firestore under vaults/{uid}/meta/canary.
 */
export async function createCanary(cryptoKey) {
  return encryptString(cryptoKey, CANARY_PLAINTEXT);
}

/**
 * Verify a derived AES key against the stored verification canary.
 */
export async function verifyCanary(cryptoKey, canaryDoc) {
  if (!canaryDoc?.ciphertext || !canaryDoc?.iv) {
    return false;
  }
  try {
    const decrypted = await decryptString(cryptoKey, canaryDoc.ciphertext, canaryDoc.iv);
    return decrypted === CANARY_PLAINTEXT;
  } catch {
    return false;
  }
}

/**
 * Derive a salted PBKDF2-SHA256 hash for local App PIN verification (never stores plaintext PIN).
 */
export async function hashPin(pin, saltBase64 = generateSaltBase64(), iterations = PIN_PBKDF2_ITERATIONS) {
  if (typeof pin !== 'string' || !/^\d{4,6}$/.test(pin)) {
    throw new Error('PIN must be 4 to 6 digits.');
  }
  const cryptoApi = getCrypto();
  const saltBytes = base64ToBytes(saltBase64);

  const keyMaterial = await cryptoApi.subtle.importKey(
    'raw',
    textEncoder.encode(pin),
    { name: 'PBKDF2' },
    false,
    ['deriveBits']
  );

  const derivedBits = await cryptoApi.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: saltBytes,
      iterations,
      hash: 'SHA-256',
    },
    keyMaterial,
    256
  );

  return {
    hash: bytesToBase64(new Uint8Array(derivedBits)),
    salt: saltBase64,
    iterations,
    length: pin.length,
  };
}

/**
 * Verify a candidate PIN against a stored PBKDF2 PIN hash record in constant time.
 */
export async function verifyPinHash(pin, record) {
  if (!record?.hash || !record?.salt || !/^\d{4,6}$/.test(String(pin ?? ''))) {
    return false;
  }
  try {
    const computed = await hashPin(pin, record.salt, record.iterations || PIN_PBKDF2_ITERATIONS);
    return timingSafeEqual(base64ToBytes(computed.hash), base64ToBytes(record.hash));
  } catch {
    return false;
  }
}

/**
 * Encrypt the Master Password locally using a key derived from the App PIN (separate salt).
 * Allows seamless PIN unlock without storing the Master Password in plaintext.
 */
export async function wrapMasterPasswordWithPin(masterPassword, pin) {
  const wrapSalt = generateSaltBase64();
  const pinKey = await deriveAesKey(pin, wrapSalt, PIN_PBKDF2_ITERATIONS);
  const { ciphertext, iv } = await encryptString(pinKey, masterPassword);
  return {
    ciphertext,
    iv,
    salt: wrapSalt,
    iterations: PIN_PBKDF2_ITERATIONS,
  };
}

/**
 * Decrypt the PIN-wrapped Master Password after PIN verification.
 */
export async function unwrapMasterPasswordWithPin(wrappedRecord, pin) {
  if (!wrappedRecord?.ciphertext || !wrappedRecord?.iv || !wrappedRecord?.salt) {
    throw new Error('Missing wrapped vault key data.');
  }
  const pinKey = await deriveAesKey(
    pin,
    wrappedRecord.salt,
    wrappedRecord.iterations || PIN_PBKDF2_ITERATIONS
  );
  return decryptString(pinKey, wrappedRecord.ciphertext, wrappedRecord.iv);
}
