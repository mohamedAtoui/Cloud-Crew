// Lobby: pick a crewmate, read the mission, check the ship is actually alive, launch.

import { get, post, ApiError } from '../api.js';
import * as fb from '../fb.js';
import { esc } from '../hood.js';
import { MISSIONS } from '../missions.js';
import { CREW, currentMission, isMissionUnlocked, missionComplete, randomName, state } from '../state.js';

export default class LobbyScene extends Phaser.Scene {
  constructor() {
    super('Lobby');
  }

  create() {
    const { width, height } = this.scale;
    this.add.image(width / 2, height / 2, 'emblem').setDisplaySize(190, 190).setAlpha(0.14);
    this.mountDom();
  }

  mountDom() {
    const mission = currentMission();
    const root = document.getElementById('panel-root');
    root.hidden = false;
    root.innerHTML = `
      <div class="panel lobby">
        <header>
          <h2>CLOUD CREW</h2>
          <span class="service">${state.config?.demo ? 'simulated walkthrough · no cloud calls' : 'the ship is a real GCP project'}</span>
        </header>
        <div class="body">
          <p class="blurb">${state.config?.demo ? 'This walkthrough uses local fixtures. No cloud operation occurs.' : 'Every job here is a real Google Cloud operation.'} <b>Tab</b> shows you the call.</p>

          <div class="lobby-cols">
            <section>
              <h4 class="sec">crew</h4>
              <div class="crew-pick" id="lb-crew">
                ${CREW.map((c) => `
                  <button class="crew ${c.id === state.crew ? 'on' : ''}" data-crew="${c.id}"
                          title="${esc(c.label)}">
                    <img src="/assets/${c.id}.png" alt="${esc(c.label)}">
                  </button>`).join('')}
              </div>
              <div class="name-row">
                <input id="lb-name" maxlength="40" value="${esc(state.player)}">
                <button id="lb-roll" title="new name">&#127922;</button>
              </div>

              <h4 class="sec">systems</h4>
              <ul class="systems-list" id="lb-systems"><li>probing&hellip;</li></ul>

              <h4 class="sec">leaderboard</h4>
              <ul class="board" id="lb-board"><li>&hellip;</li></ul>
            </section>

            <section>
              <div class="mission">
                <div class="mission-head">
                  <span class="num">${mission.number}</span>
                  <div>
                    <h3>${esc(mission.name)}</h3>
                    <p>${esc(mission.tagline)} &nbsp;<span class="diff">${'\u25b2'.repeat(mission.difficulty)}</span></p>
                  </div>
                </div>
                <ol class="objectives">
                  ${mission.objectives.map((o) => `<li>${esc(o.goal)}${
                    o.concept ? `<em class="concept">${esc(o.concept)}</em>` : ''}</li>`).join('')}
                </ol>
              </div>
              <ul class="mission-list">
                ${MISSIONS.map((m, i) => {
                  const st = missionComplete(m) ? 'done' : m.id === mission.id ? 'active'
                    : isMissionUnlocked(i) ? 'open' : 'locked';
                  const mark = { done: '\u2713', active: '\u25b6', open: '\u00b7', locked: '\u2014' }[st];
                  return `<li class="${st}"><span class="mk">${mark}</span>
                    <b>${m.number}</b> ${esc(m.name)}
                    <span class="diff">${'\u25b2'.repeat(m.difficulty)}</span></li>`;
                }).join('')}
              </ul>
            </section>
          </div>

          <p class="launch">
            <button class="primary big" id="lb-start">launch</button>
            <span class="hint">WASD to walk &middot; Tab for detail</span>
          </p>
          <div id="lb-out"></div>
        </div>
      </div>`;

    const nameInput = root.querySelector('#lb-name');
    root.querySelector('#lb-roll').addEventListener('click', () => {
      nameInput.value = randomName();
    });

    root.querySelector('#lb-crew').addEventListener('click', (e) => {
      const btn = e.target.closest('.crew');
      if (!btn) return;
      state.crew = btn.dataset.crew;
      root.querySelectorAll('.crew').forEach((b) => b.classList.toggle('on', b === btn));
    });

    this.probeSystems(root.querySelector('#lb-systems'));
    this.watchBoard(root.querySelector('#lb-board'));

    const start = root.querySelector('#lb-start');
    start.addEventListener('click', async () => {
      start.disabled = true;
      start.textContent = 'boarding…';
      state.player = nameInput.value.trim() || randomName();
      try {
        const data = await post('/api/session/start', { player: state.player });
        state.sessionId = data.session_id;
      } catch (err) {
        // A missing session must not strand the player in the lobby: the ship still
        // opens, and each deck reports its own failure honestly when you try it.
        root.querySelector('#lb-out').innerHTML = `
          <div class="result error">
            <h4>could not open a session</h4>
            <pre class="verbatim">${esc(err instanceof ApiError ? err.verbatim : err.message)}</pre>
            ${err.setupStep ? `<p class="why">Fix: ${esc(err.setupStep)}</p>` : ''}
            <p class="why">Launching anyway &mdash; scores will not be saved.</p>
          </div>`;
      }
      this.board();
    });

    this.domRoot = root;
  }

  board() {
    this.unsubBoard?.();
    this.domRoot.hidden = true;
    this.domRoot.innerHTML = '';
    this.scene.start('Ship');
  }

  async probeSystems(list) {
    let services;
    try {
      services = (await get('/api/health/deps', { room: 'lobby' })).services;
    } catch {
      list.innerHTML = '<li><span class="dot bad"></span>backend unreachable</li>';
      return;
    }
    list.innerHTML = services.map((s) => `
      <li>
        <span class="dot ${s.ok ? 'ok' : 'bad'}"></span>
        <span>${esc(s.name)}</span>
        <span class="ms">${s.ok ? `${s.latency_ms} ms` : 'offline'}</span>
      </li>
      ${!s.ok && s.hint ? `<li class="hint indent">${esc(s.hint)}</li>` : ''}
    `).join('');
  }

  watchBoard(list) {
    const collection = state.config?.collections?.leaderboard || 'leaderboard';
    if (!fb.ready()) {
      list.innerHTML = '<li>web SDK not configured &mdash; leaderboard offline</li>';
      return;
    }
    this.unsubBoard = fb.listen(collection, { orderField: 'score', max: 6 }, (docs) => {
      list.innerHTML = docs.length
        ? docs.map((d, i) => `
            <li><span>${i + 1}.</span><span>${esc(d.player || 'unknown')}</span>
            <span class="score">${esc(d.score ?? 0)}</span></li>`).join('')
        : '<li>no crew has finished a run yet</li>';
    });
  }
}
