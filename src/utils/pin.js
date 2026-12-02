// 4-digit PIN lock — a CONVENIENCE layer on top of the real login (OTP/password).
// It does NOT replace authentication; it just stops a walk-up on an already
// signed-in admin/team screen. Vendors never get a PIN.
//
// Stored on the user's own users/{id} doc as a SALTED SHA-256 hash — never the
// plaintext PIN. Verification re-hashes the entered PIN with the stored salt.
import { doc, updateDoc, serverTimestamp } from 'firebase/firestore';
import { db } from '../firebase';

const toHex = (buf) => Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');

export function randomSalt() {
  const a = new Uint8Array(16);
  (window.crypto || window.msCrypto).getRandomValues(a);
  return Array.from(a).map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function hashPin(pin, salt) {
  const enc = new TextEncoder().encode(`${salt}:${String(pin)}`);
  const buf = await window.crypto.subtle.digest('SHA-256', enc);
  return toHex(buf);
}

export function hasPin(profile) {
  return !!(profile && profile.pinHash && profile.pinSalt);
}

export function isValidPin(pin) {
  return /^\d{4}$/.test(String(pin || ''));
}

// Set (or replace) a user's PIN — writes the hash + a fresh salt.
export async function setUserPin(userId, pin) {
  if (!isValidPin(pin)) throw new Error('PIN must be 4 digits.');
  const pinSalt = randomSalt();
  const pinHash = await hashPin(pin, pinSalt);
  await updateDoc(doc(db, 'users', userId), { pinHash, pinSalt, pinSetAt: serverTimestamp() });
}

// Verify an entered PIN against the stored hash on a profile.
export async function verifyPin(profile, pin) {
  if (!hasPin(profile) || !isValidPin(pin)) return false;
  const h = await hashPin(pin, profile.pinSalt);
  return h === profile.pinHash;
}

// Admin reset (or self-clear): remove the PIN so the user sets a new one on next
// unlock. Never exposes a PIN — just clears the hash.
export async function clearUserPin(userId) {
  await updateDoc(doc(db, 'users', userId), { pinHash: null, pinSalt: null, pinSetAt: null });
}
