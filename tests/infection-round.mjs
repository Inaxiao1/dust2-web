import test from 'node:test';
import assert from 'node:assert/strict';
import { createInfectionRound } from '../server/infection-round.js';

function game(n = 8, seed = 42) {
  const ids = Array.from({ length: n }, (_, i) => String(i + 1));
  const { step, snapshot } = createInfectionRound({ ids, seed, round: 2 });
  const list = role => snapshot().players.filter(p => p.role === role);
  const get = id => snapshot().players.find(p => p.id === id);
  const cmd = (type, p, t, damage = 1000) =>
    ({ type, round: 2, id: p.id, life: p.life, target: t?.id, targetLife: t?.life, damage });
  step(15);
  const [alpha] = list('alpha');
  const scouts = list('scout');
  return { ids, step, snapshot, list, get, cmd, alpha, scouts };
}

test('infection: thresholds, locked seats and one origin for small rosters', () => {
  for (const [n, size] of [[4,0],[8,1],[9,2],[14,2],[15,3],[16,3]]) {
    const { snapshot, list } = game(n);
    assert.equal(snapshot().threshold, size);
    assert.equal(list('alpha').length, 1);
    assert.equal(list('carrier').length, n >= 12 ? 1 : 0);
  }
  for (const n of [3,17]) assert.throws(() => game(n));
  assert.throws(() => createInfectionRound({ ids: ['a','b','c','c'], seed: 0, round: 1 }));
});

test('infection: 100 seeded 16-seat finales, overlapping hits, transformation and no duplicate settlement', () => {
  for (let seed = 0; seed < 100; seed++) {
    const { step, alpha, scouts, cmd, snapshot, list, get } = game(16, seed * 7171);
    const targets = scouts.slice(3);
    const [carrier] = list('carrier');
    const attacks = targets.flatMap(t => [cmd('claw',alpha,t),cmd('claw',carrier,t)]);
    assert.equal(step(16, attacks).filter(e => e.kind === 'infect').length, 11);
    assert.equal(snapshot().phase, 'finale');
    assert.equal(snapshot().morale, 6);
    assert.equal(get(alpha.id).score, 22);
    const left = scouts.slice(0,3);
    step(17, left.flatMap(t => [cmd('transform',t),cmd('transform',t),cmd('claw',alpha,t)]));
    const guardians = list('guardian');
    assert.equal(guardians.length, 3);
    assert.ok(guardians.every(p => p.hp === 3600));
    const hits = guardians.flatMap(t => Array(4).fill(cmd('claw',alpha,t)));
    assert.equal(step(18, hits).filter(e => e.kind === 'result').length, 1);
    assert.equal(snapshot().winner, 'infected');
    assert.deepEqual(step(300,hits), []);
  }
});

test('infection: pending resurrection prevents victory, old lives cannot hit the new one', () => {
  const { step, snapshot, cmd, get, alpha, scouts:[a,b] } = game();
  const hits = Array(7).fill(cmd('shot',a,alpha));
  step(16,[...hits,cmd('blade',b,alpha)]);
  assert.equal(snapshot().winner, null);
  assert.equal(get(alpha.id).status, 'down');
  step(18,[cmd('disconnect',alpha)]);
  step(20,[cmd('reconnect',alpha)]);
  assert.equal(get(alpha.id).respawnAt,21);
  step(21,hits);
  const revived = get(alpha.id);
  assert.equal(revived.hp,7000);
  assert.equal(revived.life,alpha.life+1);
  step(22,Array(14).fill(cmd('blade',b,revived)));
  assert.equal(snapshot().winner,'survivors');
  assert.equal(get(b.id).score,3);
});

test('infection: shield cooldown, server clock, no reconnect refill, stale round and bad hits', () => {
  const { step, get, cmd, alpha, scouts:[a,b] } = game();
  const shot = cmd('shot',a,alpha);
  step(16,[cmd('shield',alpha),shot,cmd('disconnect',alpha)]);
  step(17,[cmd('reconnect',alpha),cmd('shield',alpha),{...shot,round:1},
    ...[NaN,0,-1,Infinity,1001].map(damage=>({...shot,damage})),cmd('shot',a,b)]);
  assert.equal(get(alpha.id).hp,6700);
  assert.equal(get(alpha.id).readyAt,40);
  step(20,[shot]);
  assert.equal(get(alpha.id).hp,5700);
  assert.throws(()=>step(19));
});

test('infection: evolution, morale, timeout and life isolation', () => {
  const { step, get, cmd, alpha, scouts:[a,b,c,d] ,snapshot } = game();
  step(16,[cmd('claw',alpha,a),cmd('shot',a,alpha)]);
  assert.equal(get(alpha.id).hp,7000);
  const carrier = get(a.id);
  step(17,[cmd('claw',carrier,b),cmd('claw',carrier,c),cmd('shot',d,carrier)]);
  assert.equal(get(a.id).hp,3400-1360);
  step(195,[cmd('claw',alpha,d)]);
  assert.equal(get(d.id).role,'scout');
  assert.equal(snapshot().winner,'survivors');
});

test('infection: last survivor can decline transformation or be infected before transforming', () => {
  const { step, cmd, alpha, scouts, snapshot } = game();
  step(16,scouts.slice(1).map(t=>cmd('claw',alpha,t)));
  step(17,[cmd('claw',alpha,scouts[0]),cmd('transform',scouts[0])]);
  assert.equal(snapshot().winner,'infected');
});

test('infection: disconnect grace expires before long tick, no late revival', () => {
  const { step, snapshot, alpha, cmd } = game();
  step(16,[cmd('disconnect',alpha)]);
  step(23,[cmd('disconnect',alpha)]);
  step(200,[cmd('reconnect',alpha)]);
  assert.equal(snapshot().time,28);
  assert.equal(snapshot().winner,'survivors');
});

test('infection: preparation, frozen snapshot copies, same-tick simultaneous exits', () => {
  const ids=['a','b','c','d'];
  const { step, snapshot } = createInfectionRound({ids,round:1,seed:9});
  step(14);assert.equal(snapshot().phase,'warmup');
  snapshot().players[0].hp = 1;
  assert.equal(snapshot().players[0].hp,100);
  step(15,ids.map(id=>({round:1,id,type:'disconnect'})));
  step(27);
  assert.equal(snapshot().winner,'draw');
});
