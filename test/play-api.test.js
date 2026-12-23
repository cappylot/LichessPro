import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { after, describe } from 'node:test';
import { startServer } from '../src/server.js';
import { FakeLichess, waitFor } from './helpers/fake-lichess.js';

/** A live game with Alice (White) as the host, driven through the HTTP API. */
async function liveGame() {
  const fake = new FakeLichess({ tokens: { lip_alice: 'white', lip_bob: 'black' } });
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lichesspro-play-'));
  const instance = await startServer({ port: 0, dataDir, lichessHost: await fake.start() });

  let cookie = null;
  const call = async (method, url, body, as = cookie) => {
    const res = await fetch(`${instance.url}${url}`, {
      method,
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(as ? { cookie: as } : {}) },
      body: body && JSON.stringify(body),
      redirect: 'manual',
    });
    const json = res.headers.get('content-type')?.includes('json') ? await res.json() : null;
    return { res, status: res.status, json };
  };

  const created = await call('POST', '/api/matches', { spec: { base: 5400, increment: 30 }, color: 'white' });
  cookie = created.res.headers.getSetCookie()[0].split(';')[0];
  const base = `/api/matches/${created.json.id}`;
  const login = await call('GET', `/auth/login?match=${created.json.id}`);
  const state = new URL(login.res.headers.get('location')).searchParams.get('state');
  await call('GET', `/auth/callback?code=x&state=${state}`);
  await call('POST', `${base}/token`, { token: 'lip_bob' });
  await call('POST', `${base}/start`);

  const view = async (as) => (await call('GET', base, undefined, as)).json;
  await waitFor(async () => (await view()).playAs, { label: 'colours' });
  return {
    fake,
    view,
    post: (action, body, as) => call('POST', `${base}/${action}`, body, as),
    async stop() {
      await instance.close();
      await fake.stop();
      await fs.rm(dataDir, { recursive: true, force: true });
    },
  };
}

describe('playing over the HTTP API', () => {
  test('the host moves, sees the reply, and gets Lichess clocks', async () => {
    const g = await liveGame();
    after(g.stop);
    assert.equal((await g.view()).playAs, 'white');

    assert.equal((await g.post('move', { uci: 'e2e4', ply: 0 })).status, 200);
    g.fake.state.btime = 5_390_000;
    g.fake.playMove('e7e5');
    await waitFor(async () => (await g.view()).match.moves === 'e2e4 e7e5', { label: 'reply' });
    const { match } = await g.view();
    assert.equal(match.clocks.black, 5_390_000);
    assert.ok(match.clockAgeMs >= 0 && match.clockAgeMs < 5000);
  });

  test('nobody but the host can play', async () => {
    const g = await liveGame();
    after(g.stop);
    const stranger = 'lp_client=someone-else';
    assert.equal((await g.view(stranger)).playAs, null);
    assert.equal((await g.post('move', { uci: 'e2e4', ply: 0 }, stranger)).status, 403);
    assert.equal((await g.post('action', { action: 'resign' }, stranger)).status, 403);
    assert.equal(g.fake.moveCalls.length + g.fake.actionCalls.length, 0);
  });

  test('explains why Lichess refused a move', async () => {
    const g = await liveGame();
    after(g.stop);
    g.fake.failMoves = [400];
    const { status, json } = await g.post('move', { uci: 'e2e5', ply: 0 });
    assert.equal(status, 400);
    assert.match(json.error, /Lichess refused: fake 400/);
  });

  test('rejects malformed moves and unknown actions', async () => {
    const g = await liveGame();
    after(g.stop);
    assert.equal((await g.post('move', { uci: '../resign', ply: 0 })).status, 400);
    assert.equal((await g.post('move', { uci: 'e2e4' })).status, 400);
    assert.equal((await g.post('action', { action: 'toString' })).status, 400);
    assert.equal(g.fake.moveCalls.length, 0);
  });

  test('resigning ends the game and swaps in the official move list', async () => {
    const g = await liveGame();
    after(g.stop);
    g.fake.officialMoves = 'e4';
    await g.post('move', { uci: 'e2e4', ply: 0 });
    assert.equal((await g.post('action', { action: 'resign' })).status, 200);
    await waitFor(async () => (await g.view()).match.official, { label: 'official record' });
    const { match } = await g.view();
    assert.equal(match.status, 'finished');
    assert.equal(match.winner, 'black');
    assert.equal(match.official.moves, 'e4');
    assert.equal((await g.post('move', { uci: 'd2d4', ply: 1 })).status, 409);
  });
});
