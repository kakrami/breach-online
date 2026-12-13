import { ROOM_CODE_LENGTH } from '../game-config.js';
import { ROOM_ALPHABET } from './limits.js';
export function makeRoomCode() {
  const bytes = new Uint8Array(ROOM_CODE_LENGTH);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (value) => ROOM_ALPHABET[value % ROOM_ALPHABET.length]).join('');
}
export function normalizeRoomCode(value) {
  return String(value || '')
    .toUpperCase()
    .replace(/[^A-HJ-NP-Z2-9]/g, '')
    .slice(0, ROOM_CODE_LENGTH);
}
export function safeClientId(value) {
  return String(value || '')
    .replace(/[^A-Za-z0-9_-]/g, '')
    .slice(0, 80);
}
export function safeClientAuth(value) {
  return String(value || '')
    .replace(/[^A-Fa-f0-9]/g, '')
    .slice(0, 128);
}
export function safeJoinTicket(value) {
  return String(value || '')
    .replace(/[^A-Fa-f0-9]/g, '')
    .slice(0, 64);
}
export function makeJoinTicket() {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}
export async function sha256Hex(value) {
  const bytes = new TextEncoder().encode(String(value || ''));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}
export function normalizeClientAuthHashes(meta) {
  const raw = meta?.clientAuthHashes && typeof meta.clientAuthHashes === 'object' ? meta.clientAuthHashes : {};
  const out = {};
  for (const [id, hash] of Object.entries(raw)) {
    const safeId = safeClientId(id);
    const safeHash = String(hash || '')
      .toLowerCase()
      .replace(/[^a-f0-9]/g, '')
      .slice(0, 64);
    if (safeId && safeHash.length === 64) out[safeId] = safeHash;
  }
  return out;
}
export function safeChatText(value) {
  return String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
}
