// ---------------------------------------------------------------------------
// HUD — the full Call-of-Duty-style interface. Everything is DOM + CSS:
// spread-reactive crosshair, hitmarkers, damage vignette and directional
// damage arrows, a scrolling compass, kill feed, score/ammo/health readouts,
// wave banners, floating score popups, and the menu/pause/game-over screens.
// ---------------------------------------------------------------------------

const damp = (c, t, l, dt) => c + (t - c) * (1 - Math.exp(-l * dt));
const CARDINALS = { 0: 'N', 45: 'NE', 90: 'E', 135: 'SE', 180: 'S', 225: 'SW', 270: 'W', 315: 'NW' };

export const hud = {
  els: {},
  onDeploy: null, onResume: null, onRestart: null, onMenu: null, onRedeploy: null,
  onQuality: null, onSens: null, onMute: null,
  _spread: 0, _spreadTarget: 0, _damageAmt: 0, _lastYaw: 0,
  _dirs: [], _kfTimers: [],

  init() {
    const $ = (id) => document.getElementById(id);
    const els = this.els = {
      hud: $('hud'), cross: $('crosshair'), bars: [$('crosshair').querySelector('.t'), $('crosshair').querySelector('.b'), $('crosshair').querySelector('.l'), $('crosshair').querySelector('.r')],
      hitmarker: $('hitmarker'), damage: $('damage'),
      dirs: [document.querySelector('#dirs .d.n'), document.querySelector('#dirs .d.e'), document.querySelector('#dirs .d.s'), document.querySelector('#dirs .d.w')],
      compass: $('compass'), obj1: $('obj1'), obj2: $('obj2'),
      killfeed: $('killfeed'), score: $('score'), waveinfo: $('waveinfo'),
      healthbar: $('healthbar'), healthfill: $('healthfill'), healthnum: $('healthnum'),
      ammo: $('ammo'), reserve: $('reserve'), reloadhint: $('reloadhint'),
      wb: $('wavebanner'), wb1: $('wb1'), wb2: $('wb2'), popup: $('popup'), fps: $('fps'),
      menu: $('menu'), pause: $('pause'), gameover: $('gameover'), loading: $('loading'),
      goScore: $('goScore'), goKills: $('goKills'), goWave: $('goWave'), goAcc: $('goAcc'),
      muteVal: $('muteVal'),
    };
    for (let i = 0; i < 4; i++) this._dirs.push({ el: els.dirs[i], t: 0 });

    // Build compass ticks: 3 rotations so any yaw has content in the window.
    let html = '';
    for (let k = -64; k < 32; k++) {
      const deg = ((k * 11.25) % 360 + 360) % 360;
      const label = CARDINALS[deg] || '';
      html += `<div class="tick${label ? ' cardinal' : ''}" style="width:40px"><b>${label}</b></div>`;
    }
    els.compass.innerHTML = html;

    // Wire menu controls.
    $('btnDeploy').addEventListener('click', () => { if (this.onDeploy) this.onDeploy(); });
    $('btnResume').addEventListener('click', () => { if (this.onResume) this.onResume(); });
    $('btnRestart').addEventListener('click', () => { if (this.onRestart) this.onRestart(); });
    $('btnQuit').addEventListener('click', () => { if (this.onMenu) this.onMenu(); });
    $('btnMenu2').addEventListener('click', () => { if (this.onMenu) this.onMenu(); });
    $('btnRedeploy').addEventListener('click', () => { if (this.onRedeploy) this.onRedeploy(); });
    for (const segId of ['segQuality', 'segQuality2']) {
      $(segId).querySelectorAll('button').forEach((b) => {
        b.addEventListener('click', () => {
          $(segId).querySelectorAll('button').forEach((x) => x.classList.remove('on'));
          b.classList.add('on');
          if (this.onQuality) this.onQuality(b.dataset.q);
        });
      });
    }
    const syncSens = (v) => { if (this.onSens) this.onSens(parseFloat(v)); };
    $('sens').addEventListener('input', (e) => syncSens(e.target.value));
    $('sens2').addEventListener('input', (e) => syncSens(e.target.value));
    const muteClick = () => { if (this.onMute) this.onMute(); };
    els.muteVal.addEventListener('click', muteClick);

    this.setAmmo(30, 120);
    this.setHealth(100);
  },

  setMuteLabel(m) { this.els.muteVal.textContent = m ? 'OFF' : 'ON'; },

  // ---- gameplay readouts ----
  setAmmo(mag, reserve) {
    this.els.ammo.textContent = mag;
    this.els.ammo.classList.toggle('low', mag <= 7);
    this.els.reserve.textContent = '/ ' + reserve;
  },
  setReload(b) { this.els.reloadhint.classList.toggle('show', b); },
  setSpread(v) { this._spreadTarget = Math.min(90, Math.max(0, v)); },
  setHealth(hp) {
    const pct = Math.max(0, hp);
    this.els.healthfill.style.transform = `scaleX(${pct / 100})`;
    this.els.healthnum.textContent = Math.round(pct);
    this.els.healthbar.classList.toggle('low', hp < 35);
  },
  setScore(s) { this.els.score.textContent = s; },
  setWaveInfo(w) { this.els.waveinfo.textContent = 'WAVE ' + w; this.els.obj2.textContent = 'WAVE ' + w + ' — HOSTILES INBOUND'; },

  hitmarker(kill) {
    const el = this.els.hitmarker;
    el.classList.remove('kill', 'show');
    void el.offsetWidth; // restart animation
    if (kill) el.classList.add('kill');
    el.classList.add('show');
  },

  damageFlash(angle, amt) {
    this._damageAmt = Math.max(this._damageAmt, Math.min(1, amt));
    this._pendingDir = { angle, amt: Math.min(1, amt) };
  },

  killfeed(killer, victim, head) {
    const el = this.els.killfeed;
    const d = document.createElement('div');
    d.className = 'kf';
    d.innerHTML = `<span class="me">${killer}</span>  ✕  <span class="enemy">${victim}</span>${head ? ' <span class="head">HEADSHOT</span>' : ''}`;
    el.prepend(d);
    while (el.children.length > 5) el.removeChild(el.lastChild);
    setTimeout(() => d.remove(), 4000);
  },

  popup(text) {
    const el = this.els.popup;
    el.textContent = text;
    el.classList.remove('show');
    void el.offsetWidth;
    el.classList.add('show');
  },

  showWave(n, sub) {
    this.els.wb1.textContent = 'WAVE ' + n;
    this.els.wb2.textContent = sub || 'HOSTILES INBOUND';
    const el = this.els.wb;
    el.classList.remove('show');
    void el.offsetWidth;
    el.classList.add('show');
    setTimeout(() => el.classList.remove('show'), 3400);
  },

  setFps(f) { this.els.fps.textContent = Math.round(f) + ' FPS'; },

  // ---- screen transitions ----
  showHUD() { this.els.hud.style.display = 'block'; },
  hideHUD() { this.els.hud.style.display = 'none'; },
  showMenu() { this.els.menu.classList.remove('hidden'); this.hideHUD(); },
  hideMenu() { this.els.menu.classList.add('hidden'); },
  showPause() { this.els.pause.classList.remove('hidden'); },
  hidePause() { this.els.pause.classList.add('hidden'); },
  showGameOver(stats) {
    this.els.goScore.textContent = stats.score;
    this.els.goKills.textContent = stats.kills;
    this.els.goWave.textContent = stats.wave;
    this.els.goAcc.textContent = Math.round(stats.acc * 100) + '%';
    this.els.gameover.classList.remove('hidden');
  },
  hideGameOver() { this.els.gameover.classList.add('hidden'); },
  hideLoading() {
    const el = this.els.loading;
    el.style.opacity = '0';
    setTimeout(() => { el.style.display = 'none'; }, 650);
  },
  resetHUD() { this.els.killfeed.innerHTML = ''; this.setHealth(100); this.setScore(0); this.setWaveInfo(1); this.hideGameOver(); this.hidePause(); },

  // ---- per-frame ----
  update(dt, yaw) {
    this._lastYaw = yaw;

    // Crosshair spread.
    this._spread = damp(this._spread, this._spreadTarget, 14, dt);
    const g = this._spread * 0.5;
    const b = this.els.bars;
    b[0].style.top = (-14 - g) + 'px';
    b[1].style.top = (7 + g) + 'px';
    b[2].style.left = (-14 - g) + 'px';
    b[3].style.left = (7 + g) + 'px';

    // Damage vignette decay.
    if (this._damageAmt > 0) {
      this._damageAmt = Math.max(0, this._damageAmt - dt * 0.7);
      this.els.damage.style.opacity = this._damageAmt * 0.75;
    }

    // Directional damage arrows (angle is already camera-relative from player).
    if (this._pendingDir) {
      const rel = this._pendingDir.angle;
      const dx = Math.sin(rel), dy = Math.cos(rel);
      let idx;
      if (Math.abs(dx) > Math.abs(dy)) idx = dx > 0 ? 1 : 3;
      else idx = dy > 0 ? 0 : 2;
      this._dirs[idx].t = Math.max(this._dirs[idx].t, this._pendingDir.amt * 1.4);
      this._pendingDir = null;
    }
    for (let i = 0; i < 4; i++) {
      const d = this._dirs[i];
      if (d.t > 0) {
        d.t -= dt;
        d.el.style.opacity = Math.min(1, d.t / 1.4);
        if (d.t <= 0) d.el.style.opacity = 0;
      }
    }

    // Compass: 96 ticks * 40px, tick 0 (N) at content x = 2560.
    const px = -(yaw / (Math.PI * 2)) * 1280 + 2350;
    this.els.compass.style.transform = `translateX(${px}px)`;
  },
};
