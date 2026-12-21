export function nicknameKey(value) {
  return typeof value === 'string' ? value.normalize('NFKC').trim().toLowerCase() : '';
}

export function nicknameMatches(events, key) {
  const latest = new Map();
  for (const event of events) {
    if (typeof event.uid !== 'string' || !event.uid || event.uid === 'anon' || nicknameKey(event.name) !== key) continue;
    const previous = latest.get(event.uid);
    if (!previous || event.at > previous.at) {
      latest.set(event.uid, { uid: event.uid, name: event.name, at: event.at });
    }
  }
  return [...latest.values()].sort((a, b) => b.at - a.at);
}
