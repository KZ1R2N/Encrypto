import test from 'node:test';
import assert from 'node:assert/strict';
import {
  VAULT_PBKDF2_ITERATIONS,
  SALT_BYTES,
  IV_BYTES,
  base64ToBytes,
  generateSaltBase64,
  deriveAesKey,
  encryptVaultEntry,
  decryptVaultEntry,
  createCanary,
  verifyCanary,
  hashPin,
  verifyPinHash,
  wrapMasterPasswordWithPin,
  unwrapMasterPasswordWithPin,
} from '../src/services/crypto.js';
import {
  generateStrongPassword,
  evaluatePasswordStrength,
} from '../src/services/passwordGenerator.js';

test('Vault PBKDF2-SHA256 (600,000 iterations) + AES-256-GCM encryption & canary verification', async () => {
  assert.equal(VAULT_PBKDF2_ITERATIONS, 600_000);

  const salt = generateSaltBase64();
  assert.equal(base64ToBytes(salt).length, SALT_BYTES);

  const masterPassword = 'Correct-Horse-Battery-Staple!2026';
  const key = await deriveAesKey(masterPassword, salt, VAULT_PBKDF2_ITERATIONS);
  const wrongKey = await deriveAesKey('Wrong-Password-123!', salt, 10_000);

  // Canary verification
  const canary = await createCanary(key);
  assert.equal(base64ToBytes(canary.iv).length, IV_BYTES);
  assert.equal(await verifyCanary(key, canary), true);
  assert.equal(await verifyCanary(wrongKey, canary), false);

  // Entry encryption & fresh 12-byte IV per call
  const sampleEntry = {
    title: 'GitHub',
    username: 'kz1r2n@example.com',
    password: 'S3cur3#P@ssword!<>&"',
    url: 'https://github.com',
    notes: '2FA backup codes stored offline',
  };

  const enc1 = await encryptVaultEntry(key, sampleEntry);
  const enc2 = await encryptVaultEntry(key, sampleEntry);

  assert.equal(base64ToBytes(enc1.iv).length, IV_BYTES);
  assert.equal(base64ToBytes(enc2.iv).length, IV_BYTES);
  assert.notEqual(enc1.iv, enc2.iv, 'Each encryption must use a fresh random 12-byte IV');
  assert.notEqual(enc1.ciphertext, enc2.ciphertext, 'Ciphertexts must differ with unique IVs');

  const decrypted = await decryptVaultEntry(key, enc1.ciphertext, enc1.iv);
  assert.deepEqual(decrypted, sampleEntry);

  // Decryption must fail with wrong key
  await assert.rejects(() => decryptVaultEntry(wrongKey, enc1.ciphertext, enc1.iv));
});

test('App PIN PBKDF2 hashing and PIN-wrapped Master Password roundtrip', async () => {
  for (const pin of ['1234', '54321', '908172']) {
    const record = await hashPin(pin);
    assert.equal(record.length, pin.length);
    assert.equal(await verifyPinHash(pin, record), true);
    assert.equal(await verifyPinHash('0000', record), false);
  }

  await assert.rejects(() => hashPin('123'));
  await assert.rejects(() => hashPin('1234567'));
  await assert.rejects(() => hashPin('12ab'));

  const master = 'Ultra$ecretVaultMaster!99';
  const wrapped = await wrapMasterPasswordWithPin(master, '482910');
  assert.notEqual(wrapped.ciphertext, master);

  const unwrapped = await unwrapMasterPasswordWithPin(wrapped, '482910');
  assert.equal(unwrapped, master);

  await assert.rejects(() => unwrapMasterPasswordWithPin(wrapped, '000000'));
});

test('Strong password generator produces compliant high-entropy passwords', () => {
  const pw = generateStrongPassword({
    length: 24,
    uppercase: true,
    lowercase: true,
    numbers: true,
    symbols: true,
    excludeAmbiguous: true,
  });

  assert.equal(pw.length, 24);
  assert.match(pw, /[A-Z]/);
  assert.match(pw, /[a-z]/);
  assert.match(pw, /[0-9]/);
  assert.match(pw, /[^a-zA-Z0-9]/);
  assert.doesNotMatch(pw, /[0O1lI]/);

  const strength = evaluatePasswordStrength(pw);
  assert.equal(strength.score, 4);
  assert.equal(strength.label, 'Very Strong');
});
