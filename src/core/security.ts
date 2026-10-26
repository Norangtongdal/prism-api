import { scrypt } from "node:crypto";

const KEY_LENGTH = 32;
const SALT_LENGTH = 16;
const MAX_MEMORY = 64 * 1024 * 1024;

type ScryptProfile = {
  ln: number;
  N: number;
  r: number;
  p: number;
};

const ALLOWED_PROFILES: readonly ScryptProfile[] = [
  { ln: 15, N: 1 << 15, r: 8, p: 3 },
  { ln: 14, N: 1 << 14, r: 8, p: 5 },
];
const ACTIVE_PROFILE = ALLOWED_PROFILES[0];
const DUMMY_SALT = new Uint8Array(SALT_LENGTH);
const DUMMY_HASH = new Uint8Array(KEY_LENGTH);
const HASH_PATTERN = /^scrypt\$ln=(\d{1,2}),r=(\d{1,2}),p=(\d{1,2})\$([A-Za-z0-9_-]{22})\$([A-Za-z0-9_-]{43})$/;

const encode = (value: Uint8Array): string => btoa(String.fromCharCode(...value))
  .replaceAll("+", "-")
  .replaceAll("/", "_")
  .replace(/=+$/, "");

const decode = (value: string): Uint8Array => {
  const base64 = value.replaceAll("-", "+").replaceAll("_", "/");
  return Uint8Array.from(atob(base64), character => character.charCodeAt(0));
};

export const equal = (left: Uint8Array, right: Uint8Array): boolean => {
  let difference = left.length ^ right.length;
  for (let index = 0; index < Math.max(left.length, right.length); index++) {
    difference |= (left[index] ?? 0) ^ (right[index] ?? 0);
  }
  return difference === 0;
};

function profileFor(ln: number, r: number, p: number): ScryptProfile | null {
  if (!Number.isInteger(ln) || ln < 14 || ln > 15) return null;
  if (!Number.isInteger(r) || r < 1 || r > 8) return null;
  if (!Number.isInteger(p) || p < 1 || p > 5) return null;
  return ALLOWED_PROFILES.find(profile => profile.ln === ln && profile.r === r && profile.p === p) ?? null;
}

async function derive(password: string, salt: Uint8Array, profile: ScryptProfile): Promise<Uint8Array> {
  const input = new TextEncoder().encode(password);
  return new Promise((resolve, reject) => {
    scrypt(input, salt, KEY_LENGTH, {
      N: profile.N,
      r: profile.r,
      p: profile.p,
      maxmem: MAX_MEMORY,
    }, (error, result) => {
      if (error) {
        reject(error);
        return;
      }
      resolve(new Uint8Array(result));
    });
  });
}

export async function hashPassword(password: string, salt: Uint8Array): Promise<string> {
  if (salt.length !== SALT_LENGTH) throw new RangeError("Password salt must be 16 bytes");
  const digest = await derive(password, salt, ACTIVE_PROFILE);
  return `scrypt$ln=${ACTIVE_PROFILE.ln},r=${ACTIVE_PROFILE.r},p=${ACTIVE_PROFILE.p}$${encode(salt)}$${encode(digest)}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const match = HASH_PATTERN.exec(stored);
  const profile = match ? profileFor(Number(match[1]), Number(match[2]), Number(match[3])) : null;
  const salt = profile && match ? decode(match[4]) : DUMMY_SALT;
  const expected = profile && match ? decode(match[5]) : DUMMY_HASH;
  const digest = await derive(password, salt, profile ?? ACTIVE_PROFILE);
  return equal(digest, expected) && profile !== null;
}
