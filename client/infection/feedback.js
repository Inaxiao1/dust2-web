import { MatchAudio } from '../match-audio.js';
import { GameAudio } from '../audio.js';
import { preferences } from '../persistence.js';

// The lobby already serves the original sound banks. Standalone QA uses its loopback fixture.
export function feedback(primary) {
  const audio = new GameAudio({
    initialBanks: [primary, 'deagle', 'knife', 'bodyHit', 'kill', 'headHit', 'heExplosion'],
  });
  const music = new MatchAudio(audio);
  let cue = '';
  const steps = new Map();
  let current = '',
    preparing;
  function unlock() {
    audio.setVolume(preferences.getItem('dust2.volume') ?? 0.6);
    void audio.resume().catch(() => {});
    if (!preparing) {
      preparing = audio
        .prepareSamples()
        .then(() => {
          for (const gun of new Set([primary, 'deagle', 'knife', current])) if (gun) audio.prepareWeapon(gun);
        })
        .catch(() => {
          preparing = null;
        });
    }
  }
  function position(p, me, yaw) {
    const x = p.x - me.x,
      z = p.z - me.z,
      distance = Math.hypot(x, p.y - me.y, z);
    return { distance, pan: (x * Math.cos(yaw) - z * Math.sin(yaw)) / Math.max(1, distance) };
  }
  function update(state, me, yaw, teamOf, waiting, listener) {
    if (!audio.ready) return;
    if (!waiting) {
      const nextCue = state.winner
        ? state.winner === 'draw'
          ? 'draw'
          : (state.winner === 'survivors') === (teamOf(me) === 'CT')
            ? 'roundWon'
            : 'roundLost'
        : state.phase === 'warmup'
          ? 'roundStart'
          : state.remaining <= 10
            ? 'roundWarning'
            : 'startAction';
      if (nextCue !== cue) {
        cue = nextCue;
        if (cue === 'draw') music.stop();
        else music.playPhase(cue);
      }
    }
    const next = listener.status === 'alive' ? listener.weapon || 'knife' : '';
    if (current !== next) {
      audio.cancelReload();
      audio.cancelDraw();
      if (next) {
        audio.prepareWeapon(next);
        audio.draw(next);
      }
      current = next;
    }
    for (const p of state.players) {
      if (p.status !== 'alive') {
        steps.delete(p.id);
        continue;
      }
      const previous = steps.get(p.id);
      const landed = previous && previous.life === p.life && !previous.ground && p.ground;
      const walking = p.moving && p.ground && !p.quiet && !p.ladder;
      if (landed || (walking && previous && previous.life === p.life && state.time >= previous.at)) {
        const pos = position(p, listener, yaw);
        if (pos.distance < 28)
          audio.footstep({
            ...pos,
            isSelf: p.id === listener.id,
            isEnemy: teamOf(p) !== teamOf(listener),
            kind: landed ? 'landing' : 'footstep',
          });
      }
      steps.set(p.id, {
        life: p.life,
        ground: p.ground,
        at:
          !walking || landed || !previous || state.time >= previous.at
            ? state.time + (walking ? 0.34 : 0.1)
            : previous.at,
      });
    }
  }
  function reset() {
    steps.clear();
    cue = '';
    music.stop();
    current = '';
    audio.stopAll({ keepSession: true });
  }
  return { audio, music, unlock, update, position, reset, tone: (...args) => audio.beep(...args) };
}
