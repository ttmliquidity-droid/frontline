import { engine } from './engine.js';
import { input } from './input.js';
import { world } from './world.js';
import { player } from './player.js';
import { weapons } from './weapons.js';
import { enemies } from './enemies.js';
import { effects } from './effects.js';
import { audio } from './audio.js';
import { hud } from './hud.js';

// ---------------------------------------------------------------------------
// MAIN — game director: states (menu → playing → paused → gameover), the
// wave director, scoring, and the fixed-clamp render loop.
// ---------------------------------------------------------------------------

const game = {
  state: 'menu',
  score: 0, kills: 0, wave: 0,
  waveActive: false, interT: 6,
  _fps: 0, _fpsT: 0, _frames: 0,
  _mutePrev: false,
};

function resetMatch() {
  player.reset();
  weapons.reset();
  enemies.reset();
  game.score = 0; game.kills = 0; game.wave = 0;
  game.waveActive = false; game.interT = 6;
  hud.resetHUD();
  hud.setScore(0);
  engine.gradePass.uniforms.uHealth.value = 0;
}

function startMatch() {
  audio.resume();
  game.state = 'playing';
  hud.hideMenu();
  hud.hideGameOver();
  hud.showHUD();
  hud.setScore(game.score);
}

function pauseGame() { game.state = 'paused'; hud.showPause(); }
function resumeMatch() { audio.resume(); game.state = 'playing'; hud.hidePause(); }
function deploy() {
  audio.init(); audio.resume(); audio.play('uiClick');
  input.requestLock();
  // pointerlockchange will call startMatch.
}
function restart() {
  audio.init(); audio.resume(); audio.play('uiClick');
  resetMatch();
  input.requestLock();
}
function toMenu() {
  input.unlock();
  resetMatch();
  game.state = 'menu';
  hud.showMenu();
}

function onPlayerDeath() {
  if (game.state !== 'playing') return;
  game.state = 'gameover';
  input.unlock();
  audio.play('enemyDie');
  hud.hideHUD();
  hud.showGameOver({
    score: game.score,
    kills: game.kills,
    wave: game.wave,
    acc: weapons.shots > 0 ? weapons.hits / weapons.shots : 0,
  });
}

// ---- boot ----
engine.init();
world.build();
effects.init();
player.init();
weapons.init();
enemies.init();
hud.init();

player.onDeath = onPlayerDeath;
enemies.onKill = (head) => {
  const pts = head ? 150 : 100;
  game.score += pts;
  game.kills++;
  hud.setScore(game.score);
  hud.popup('+' + pts);
};

hud.onDeploy = deploy;
hud.onResume = () => { audio.play('uiClick'); input.requestLock(); };
hud.onRestart = restart;
hud.onRedeploy = restart;
hud.onMenu = toMenu;
hud.onQuality = (q) => engine.setQuality(q);
hud.onSens = (v) => { player.sens = v; };
hud.onMute = () => {
  audio.init();
  audio.setMuted(!audio.muted);
  hud.setMuteLabel(audio.muted);
};

const canvas = document.getElementById('game');
input.init(canvas);

document.addEventListener('pointerlockchange', () => {
  if (input.locked) {
    if (game.state === 'menu') startMatch();
    else if (game.state === 'paused') resumeMatch();
  } else {
    if (game.state === 'playing') pauseGame();
  }
});

// Menu camera: overlook the compound.
engine.camera.position.copy(world.startPos);
engine.camera.lookAt(0, 2, -6);

// ---- main loop ----
function loop() {
  requestAnimationFrame(loop);
  const dt = Math.min(engine.clock.getDelta(), 0.05);
  const t = engine.clock.elapsedTime;

  audio.update(dt);
  world.update(dt, t);
  effects.update(dt);

  if (game.state === 'playing') {
    // Shadow frustum follows the player (light direction preserved).
    world.sun.position.set(player.pos.x + 130, player.pos.y + 190, player.pos.z + 70);
    world.sun.target.position.copy(player.pos);
    world.sun.target.updateMatrixWorld();
    player.update(dt);
    weapons.update(dt);
    enemies.update(dt);
    hud.update(dt, player.yaw);
    hud.setHealth(player.hp);

    // ---- wave director ----
    if (!game.waveActive) {
      game.interT -= dt;
      if (game.interT <= 0) {
        game.wave++;
        game.waveActive = true;
        enemies.spawnWave(game.wave);
        hud.showWave(game.wave);
        audio.play('waveHorn');
        weapons.refillAmmo();
        hud.setWaveInfo(game.wave);
      }
    } else if (enemies.spawnQueue.length === 0 && enemies.waveAlive === 0) {
      game.waveActive = false;
      game.interT = 8;
      const bonus = game.wave * 250;
      game.score += bonus;
      hud.setScore(game.score);
      hud.popup('WAVE CLEAR  +' + bonus);
    }
  } else if (game.state === 'paused') {
    weapons.update(dt);
  } else {
    weapons.update(dt);
  }

  // Mute toggle (M).
  const m = input.keys.has('KeyM');
  if (m && !game._mutePrev) {
    audio.init();
    audio.setMuted(!audio.muted);
    hud.setMuteLabel(audio.muted);
  }
  game._mutePrev = m;

  // FPS counter.
  game._frames++;
  if (t - game._fpsT >= 1) {
    hud.setFps(game._frames);
    game._fps = game._frames;
    game._frames = 0;
    game._fpsT = t;
  }

  engine.update(dt);
  engine.composer.render();
}

hud.hideLoading();
loop();
