/**
 * Cryptographically Secure Strong Password Generator & Strength Evaluator
 * Uses crypto.getRandomValues with rejection sampling to eliminate modulo bias.
 */

const CHARSETS = {
  uppercase: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ',
  lowercase: 'abcdefghijklmnopqrstuvwxyz',
  numbers: '0123456789',
  symbols: '!@#$%^&*()-_=+[]{}|;:,.<>?',
};

const AMBIGUOUS = new Set(['0', 'O', '1', 'l', 'I']);

function secureRandomInt(maxExclusive) {
  if (maxExclusive <= 1) return 0;
  const maxUint32 = 0xffffffff;
  const limit = maxUint32 - ((maxUint32 + 1) % maxExclusive);
  const buf = new Uint32Array(1);
  while (true) {
    globalThis.crypto.getRandomValues(buf);
    if (buf[0] <= limit) {
      return buf[0] % maxExclusive;
    }
  }
}

function filterAmbiguous(chars, excludeAmbiguous) {
  if (!excludeAmbiguous) return chars;
  return [...chars].filter((ch) => !AMBIGUOUS.has(ch)).join('');
}

export function generateStrongPassword(options = {}) {
  const {
    length = 20,
    uppercase = true,
    lowercase = true,
    numbers = true,
    symbols = true,
    excludeAmbiguous = false,
  } = options;

  const clampedLength = Math.max(8, Math.min(64, Number(length) || 20));
  const activeSets = [];

  if (uppercase) activeSets.push(filterAmbiguous(CHARSETS.uppercase, excludeAmbiguous));
  if (lowercase) activeSets.push(filterAmbiguous(CHARSETS.lowercase, excludeAmbiguous));
  if (numbers) activeSets.push(filterAmbiguous(CHARSETS.numbers, excludeAmbiguous));
  if (symbols) activeSets.push(filterAmbiguous(CHARSETS.symbols, excludeAmbiguous));

  if (activeSets.length === 0) {
    activeSets.push(filterAmbiguous(CHARSETS.lowercase, excludeAmbiguous));
    activeSets.push(filterAmbiguous(CHARSETS.numbers, excludeAmbiguous));
  }

  const combinedPool = activeSets.join('');
  const result = [];

  // Guarantee at least one character from each enabled character set
  for (const set of activeSets) {
    result.push(set[secureRandomInt(set.length)]);
  }

  while (result.length < clampedLength) {
    result.push(combinedPool[secureRandomInt(combinedPool.length)]);
  }

  // Fisher-Yates shuffle using CSPRNG
  for (let i = result.length - 1; i > 0; i -= 1) {
    const j = secureRandomInt(i + 1);
    const tmp = result[i];
    result[i] = result[j];
    result[j] = tmp;
  }

  return result.join('');
}

export function evaluatePasswordStrength(password) {
  if (!password) {
    return { score: 0, label: 'Empty', color: 'var(--text-muted)', entropyBits: 0 };
  }

  let poolSize = 0;
  if (/[a-z]/.test(password)) poolSize += 26;
  if (/[A-Z]/.test(password)) poolSize += 26;
  if (/[0-9]/.test(password)) poolSize += 10;
  if (/[^a-zA-Z0-9]/.test(password)) poolSize += 32;

  const entropyBits = Math.round(password.length * Math.log2(Math.max(poolSize, 1)));

  if (entropyBits < 40 || password.length < 8) {
    return { score: 1, label: 'Weak', color: 'var(--danger)', entropyBits };
  }
  if (entropyBits < 60) {
    return { score: 2, label: 'Fair', color: 'var(--warning)', entropyBits };
  }
  if (entropyBits < 85) {
    return { score: 3, label: 'Strong', color: 'var(--accent)', entropyBits };
  }
  return { score: 4, label: 'Very Strong', color: 'var(--success)', entropyBits };
}
