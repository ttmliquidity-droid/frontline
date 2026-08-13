import * as THREE from 'three';
import { engine } from './engine.js';
import { input } from './input.js';
import { world } from './world.js';
import { audio } from './audio.js';

// ---------------------------------------------------------------------------
// PLAYER — classic CoD-style FPS controller: sprint, crouch, jump, head-bob,
// footstep cadence, landing impact, regenerating health, recoil kickback and
// trauma shake. Collision is circle-vs-AABB (horizontal) + swept (vertical).
// ---------------------------------------------------------------------------

const damp = (c, t, l, dt) => c + (t - c) * (1 - Math.exp(-l * dt));

export const player = {
  pos: new THREE.Vector3(),
  vel: new THREE.Vector3(),
  yaw: 0, pitch: 0,
  eyeH: 1.68, eyeHStand: 1.68, eyeHCrouch: 1.05,
  radius: 0.45,
  onGround: true, wasOnGround: true,
  crouching: false, sprinting: false,
  movementMult: 1,   // ADS slowdown, set by weapons each frame
  speed: 0,
  hp: 100, maxHp: 100,
  lastDamaged: -99,
  sens: 1.4,
  bobPhase: 0, bobX: 0, bobY: 0,
  stepDist: 0, stepAlt: false,
  recoilPitch: 0, recoilYaw: 0,
  shakeAmp: 0,
  alive: true,
  onDeath: null,

  init() {
    this.pos.copy(world.startPos);
    this.vel.set(0, 0, 0);
    this.yaw = 0;               // face the compound (-z)
    this.pitch = 0;
    this.eyeH = this.eyeHStand;
    this.hp = this.maxHp;
    this.alive = true;
    this.lastDamaged = -99;
    this.crouching = false;
    this.movementMult = 1;
    this.recoilPitch = 0; this.recoilYaw = 0;
    this.shakeAmp = 0;
    this._crouchPrev = false;
  },

  reset() { this.init(); },

  damage(n, fromPos) {
    if (!this.alive || this.hp <= 0) return;
    this.hp = Math.max(0, this.hp - n);
    this.lastDamaged = engine.clock.elapsedTime;
    engine.flashHealth(0.35 + n / 60);
    if (fromPos) {
      // Camera-relative damage azimuth: 0 = ahead, + = right (for the HUD arrows).
      const ddx = fromPos.x - this.pos.x, ddz = fromPos.z - this.pos.z;
      const c = Math.cos(this.yaw), s = Math.sin(this.yaw);
      const rel = Math.atan2(ddx * c - ddz * s, -ddx * s - ddz * c);
      import('./hud.js').then((m) => m.hud.damageFlash(rel, Math.min(1, n / 20)));
    }
    this.shakeAmp = Math.min(1.2, this.shakeAmp + n * 0.008);
    if (this.hp <= 0 && this.alive) {
      this.alive = false;
      if (this.onDeath) this.onDeath();
    }
  },

  addRecoil(p, y) { this.recoilPitch += p; this.recoilYaw += y; },
  addShake(a) { this.shakeAmp = Math.min(1.4, this.shakeAmp + a); },

  update(dt) {
    const k = input.keys;
    const t = engine.clock.elapsedTime;

    // ---- crouch toggle ----
    if (k.has('KeyC') && !this._crouchPrev) this.crouching = !this.crouching;
    this._crouchPrev = k.has('KeyC');
    this.eyeH = damp(this.eyeH, this.crouching ? this.eyeHCrouch : this.eyeHStand, 12, dt);

    // ---- movement intent ----
    const fwd = (k.has('KeyW') ? 1 : 0) - (k.has('KeyS') ? 1 : 0);
    const strafe = (k.has('KeyD') ? 1 : 0) - (k.has('KeyA') ? 1 : 0);
    this.sprinting = k.has('ShiftLeft') && fwd > 0 && !this.crouching && input.locked;
    const maxSpeed = (this.crouching ? 2.6 : this.sprinting ? 8.4 : 5.6) * this.movementMult;

    const sin = Math.sin(this.yaw), cos = Math.cos(this.yaw);
    // Camera-relative basis: forward = (-sin, -cos), right = (cos, -sin)
    let ix = (-sin) * fwd + (cos) * strafe;
    let iz = (-cos) * fwd + (-sin) * strafe;
    const il = Math.hypot(ix, iz) || 1;
    ix /= il; iz /= il;

    const accel = this.onGround ? 13 : 3.2;
    this.vel.x = damp(this.vel.x, ix * maxSpeed, accel, dt);
    this.vel.z = damp(this.vel.z, iz * maxSpeed, accel, dt);

    // ---- jump ----
    if (k.has('Space') && this.onGround && !this.crouching) {
      this.vel.y = 7.6;
      this.onGround = false;
    }

    // ---- gravity + vertical integration ----
    this.vel.y -= 26 * dt;
    if (this.vel.y < -42) this.vel.y = -42;
    const fallSpeed = this.vel.y;
    const prevY = this.pos.y;
    this.wasOnGround = this.onGround;
    this.pos.y += this.vel.y * dt;

    // vertical collision
    let landed = false;
    this.onGround = false;
    for (const b of world.colliders) {
      if (this._overlapXZ(b, 0.02)) {
        const top = this.pos.y + this.eyeH;
        if (this.vel.y <= 0 && prevY + this.eyeH >= b.max.y - 0.001 && top <= b.max.y + 0.5) {
          this.pos.y = b.max.y;
          this.vel.y = 0;
          this.onGround = true;
          landed = true;
        } else if (this.vel.y > 0 && top >= b.min.y && prevY + this.eyeH <= b.min.y + 0.001) {
          this.pos.y = b.min.y - this.eyeH;
          this.vel.y = 0;
        }
      }
    }
    if (landed && !this.wasOnGround) {
      audio.play('land', { gain: Math.min(0.6, 0.1 + Math.max(0, -fallSpeed) * 0.05) });
    }

    // ---- horizontal integration + pushout ----
    this.pos.x += this.vel.x * dt;
    this.pos.z += this.vel.z * dt;
    world.resolve(this.pos, this.radius);

    this.speed = Math.hypot(this.vel.x, this.vel.z);

    // ---- head bob ----
    if (this.onGround && this.speed > 0.6) {
      const freq = 3.4 + this.speed * 1.15;
      this.bobPhase += dt * freq;
      const amp = this.crouching ? 0.02 : this.sprinting ? 0.055 : 0.032;
      this.bobX = Math.cos(this.bobPhase * 0.5) * amp;
      this.bobY = Math.sin(this.bobPhase) * amp;
    } else {
      this.bobX = damp(this.bobX, 0, 8, dt);
      this.bobY = damp(this.bobY, 0, 8, dt);
    }

    // ---- footsteps ----
    if (this.onGround && this.speed > 1.5) {
      this.stepDist += this.speed * dt;
      if (this.stepDist > 2.3) {
        this.stepDist = 0;
        this.stepAlt = !this.stepAlt;
        audio.play('step', { gain: this.sprinting ? 0.5 : 0.3, alt: this.stepAlt });
      }
    }

    // ---- recoil / shake decay ----
    this.recoilPitch *= Math.exp(-9 * dt);
    this.recoilYaw *= Math.exp(-9 * dt);
    this.shakeAmp *= Math.exp(-5.5 * dt);

    // ---- health regen (CoD style: delay, then steady) ----
    if (this.alive && t - this.lastDamaged > 4 && this.hp < this.maxHp) {
      this.hp = Math.min(this.maxHp, this.hp + 17 * dt);
    }

    // ---- camera ----
    const cam = engine.camera;
    const breath = 0.0025 * Math.sin(t * 1.7) * (this.sprinting ? 0 : 1);
    const rightX = Math.cos(this.yaw), rightZ = -Math.sin(this.yaw);
    cam.position.set(
      this.pos.x + rightX * this.bobX,
      this.pos.y + this.eyeH + this.bobY + breath,
      this.pos.z + rightZ * this.bobX
    );
    cam.rotation.set(
      this.pitch + this.recoilPitch,
      this.yaw + this.recoilYaw,
      (Math.random() - 0.5) * this.shakeAmp * 0.05
    );
  },

  _overlapXZ(b, pad = 0) {
    const r = this.radius + pad;
    return this.pos.x + r > b.min.x && this.pos.x - r < b.max.x &&
           this.pos.z + r > b.min.z && this.pos.z - r < b.max.z;
  },
};
