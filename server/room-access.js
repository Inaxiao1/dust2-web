import { randomBytes, timingSafeEqual } from 'node:crypto';

export function newRoomCode(rooms) {
  let code;
  do {
    code = randomBytes(3).toString('hex').toUpperCase();
  } while (rooms.has(code));
  return code;
}

export function roomPassword(value) {
  return typeof value === 'string'
    ? value
        .replace(/[\u0000-\u001f\u007f]/g, '')
        .trim()
        .slice(0, 24)
    : '';
}

export function tokensMatch(expected, actual) {
  if (typeof expected !== 'string' || typeof actual !== 'string') return false;
  const a = Buffer.from(expected),
    b = Buffer.from(actual);
  return a.length === b.length && timingSafeEqual(a, b);
}

// Both room types bind a password bypass to the authenticated resume seat.
export function roomPasswordError(room, { resumeToken, playerUid, password }) {
  if (!room?.password || room.hasValidResumeToken(resumeToken, playerUid)) return null;
  if (!password) return { type: 'error', code: 'PASSWORD_REQUIRED', message: '该房间已设置密码，请输入房间密码后加入。' };
  if (!tokensMatch(room.password, password))
    return { type: 'error', code: 'WRONG_PASSWORD', message: '房间密码错误，请核对后重试。' };
  return null;
}
