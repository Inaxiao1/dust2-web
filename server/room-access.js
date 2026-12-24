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

// Validate before allocating a player. A retained actor occupies a live seat,
// while a saved loadout still needs space in a joinable round.
export function roomAdmissionError(room, { resumeToken, playerUid, password, existing, resumeOnly }) {
  if (!room && existing)
    return { type: 'error', code: 'ROOM_GONE', message: '房间已经关闭，请在大厅重新选择。' };
  const resumed = Boolean(resumeToken && room?.hasValidResumeToken(resumeToken, playerUid));
  const held = Boolean(resumeToken && room?.holdsSeat?.(resumeToken));
  if (held && !resumed)
    return { type: 'error', code: 'RESUME_IDENTITY_MISMATCH', message: '恢复席位与当前账号不匹配，请返回大厅重新加入。' };
  if (resumeOnly === true && !resumed)
    return { type: 'error', code: 'RESUME_EXPIRED', message: '席位已释放，请重新加入房间。' };
  if (!room || held) return null;
  if (existing && !room.joinable)
    return { type: 'error', code: 'ROOM_UNAVAILABLE', message: '房间已满或对局已结束，请在大厅重新选择。' };
  if (!room.password || resumed) return null;
  if (!password) return { type: 'error', code: 'PASSWORD_REQUIRED', message: '该房间已设置密码，请输入房间密码后加入。' };
  if (!tokensMatch(room.password, password))
    return { type: 'error', code: 'WRONG_PASSWORD', message: '房间密码错误，请核对后重试。' };
  return null;
}
