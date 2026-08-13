import * as THREE from 'three';
import { engine } from './engine.js';
import { input } from './input.js';
import { player } from './player.js';
import { world } from './world.js';
import { effects } from './effects.js';
import { audio } from './audio.js';
import { hud } from './hud.js';
import { enemies } from './enemies.js';

// ---------------------------------------------------------------------------
// WEAPONS — a procedurally modeled MK-17 rifle. Gun feel is the priority:
// two-layer recoil (camera kick + independent viewmodel kick), spring-damped
// mouse sway, sprint bob, ADS interpolation with FOV zoom and iron-sight
// alignment, spread that grows with movement and sustained fire, tracer +
// muzzle flash + ejected casings per shot, and staged reload.
// ---------------------------------------------------------------------------

const damp = (c, t, l, dt) => c + (t - c) * (1 - Math.exp(-l * dt));
const lerp = THREE.MathUtils.lerp;

const HIP_POS = new THREE.Vector3(0.30, -0.26, -0.55);
const ADS_POS = new THREE.Vector3(0, -0.166, -0.33);

export const weapons = {
  view: null, gun: null, muzzle: null,
  ads: 0, adsTarget: 0,
  fov: 75, fovBase: 75, fovAim: 52,
  spread: 0.0045,
  swayX: 0, swayY: 0, swayTX: 0, swayTY: 0,
  kick: 0, kickH: 0,
  fireCd: 0, burstShots: 0,
  mag: 30, magSize: 30, reserve: 120,
  reloading: false, reloadT: 0, reloadDur: 2.05,
  shots: 0, hits: 0,
  raycaster: new THREE.Raycaster(),
  _muzzlePos: new THREE.Vector3(),
  _reloadStage: 0,

  init() {
    this.build();
    this.reset();
  },

  reset() {
    this.mag = 30; this.reserve = 120;
    this.reloading = false; this.reloadT = 0;
    this.ads = 0; this.adsTarget = 0;
    this.fov = this.fovBase;
    this.kick = 0; this.kickH = 0;
    this.shots = 0; this.hits = 0;
    this.fireCd = 0;
    this.spread = 0.0045;
    this._lowAmmo = false;
  },

  refillAmmo() { this.reserve = 180; },

  build() {
    const view = new THREE.Group();
    view.rotation.order = 'YXZ';
    engine.camera.add(view);
    engine.scene.add(engine.camera);

    const polymer = new THREE.MeshStandardMaterial({ color: 0x23262a, roughness: 0.42, metalness: 0.25 });
    const polymerDark = new THREE.MeshStandardMaterial({ color: 0x17191c, roughness: 0.5, metalness: 0.2 });
    const steel = new THREE.MeshStandardMaterial({ color: 0x4a4e52, roughness: 0.32, metalness: 0.92 });
    const steelDark = new THREE.MeshStandardMaterial({ color: 0x33363a, roughness: 0.38, metalness: 0.85 });

    const add = (geo, mat, x, y, z, rx = 0, ry = 0, rz = 0) => {
      const m = new THREE.Mesh(geo, mat);
      m.position.set(x, y, z);
      m.rotation.set(rx, ry, rz);
      m.castShadow = true;
      view.add(m);
      return m;
    };
    const box = (w, h, d) => new THREE.BoxGeometry(w, h, d);
    const cyl = (r, h, s = 16) => new THREE.CylinderGeometry(r, r, h, s);

    // Receiver.
    add(box(0.075, 0.10, 0.46), polymer, 0, 0, 0);
    // Barrel + muzzle + gas block + front sight.
    add(cyl(0.0135, 0.42, 14), steel, 0, 0.013, -0.42);
    add(cyl(0.021, 0.06, 14), steelDark, 0, 0.013, -0.64);
    add(box(0.028, 0.05, 0.07), steelDark, 0, 0.022, -0.40);
    // Front sight tower (riser + post). Post tip at local y≈0.172 so the sight
    // line lands dead-center at ADS (view y = ADS_POS.y + tip ≈ 0).
    add(box(0.034, 0.06, 0.10), steelDark, 0, 0.09, -0.52);
    add(box(0.012, 0.085, 0.03), steelDark, 0, 0.125, -0.52);  // tip ≈ 0.1675 → dead-center at ADS
    add(box(0.03, 0.02, 0.09), steelDark, 0, 0.028, -0.52);
    // Handguard + top rail.
    add(box(0.062, 0.075, 0.24), polymerDark, 0, 0.012, -0.24);
    add(box(0.034, 0.014, 0.30), steelDark, 0, 0.058, -0.26);
    add(box(0.034, 0.014, 0.14), steelDark, 0, 0.058, 0.12);
    // Rear sight tower (riser + aperture). Aperture center at local y≈0.166
    // keeps the sight line horizontal through the camera origin at ADS.
    add(box(0.034, 0.09, 0.08), steelDark, 0, 0.09, 0.14);
    add(box(0.02, 0.05, 0.012), steelDark, 0, 0.16, 0.15);
    // Magazine.
    const mag = add(box(0.052, 0.19, 0.075), polymerDark, 0, -0.13, 0.05);
    mag.rotation.x = 0.16;
    // Stock.
    add(box(0.058, 0.11, 0.26), polymer, 0, -0.005, 0.30);
    add(box(0.05, 0.035, 0.12), polymerDark, 0, 0.055, 0.34);
    // Grip.
    const grip = add(box(0.05, 0.11, 0.055), polymerDark, 0, -0.115, 0.14);
    grip.rotation.x = 0.22;
    // Trigger guard + trigger.
    add(box(0.03, 0.03, 0.05), steelDark, 0, -0.055, 0.09);
    add(box(0.008, 0.035, 0.014), steelDark, 0, -0.055, 0.11);
    // Small emissive dot on the rear sight for a red-dot accent.
    const dot = add(new THREE.CircleGeometry(0.007, 10), new THREE.MeshBasicMaterial({ color: 0xff5533 }), 0, 0.165, 0.165);
    dot.rotation.x = -Math.PI / 2;

    this.gun = view;
    this.view = view;
    // Muzzle anchor (empty Object3D at barrel tip).
    this.muzzle = new THREE.Object3D();
    this.muzzle.position.set(0, 0.013, -0.67);
    view.add(this.muzzle);
  },

  update(dt) {
    if (!input.locked) {
      // Menu/pause: let the gun rest.
      this.ads = damp(this.ads, 0, 8, dt);
      this._apply(dt);
      return;
    }

    // ---- look ----
    const [dx, dy] = input.consume();
    const sens = 0.0022 * player.sens;
    player.yaw -= dx * sens;
    player.pitch -= dy * sens;
    if (player.pitch > 1.45) player.pitch = 1.45;
    if (player.pitch < -1.45) player.pitch = -1.45;

    // ---- ADS ----
    const aim = input.keys.has('Mouse2');
    this.adsTarget = aim ? 1 : 0;
    this.ads = damp(this.ads, this.adsTarget, aim ? 8 : 10, dt);
    // CoD slows you down while aiming down sights.
    player.movementMult = lerp(1, 0.55, this.ads);

    // ---- firing ----
    this.fireCd -= dt;
    // Sustained-fire bloom decays when the trigger isn't held.
    this.burstShots = Math.max(0, this.burstShots - dt * 6);
    if (input.keys.has('Mouse0') && this.fireCd <= 0) {
      if (this.reloading) {
        // do nothing
      } else if (this.mag > 0) {
        this.fire();
      } else {
        audio.play('empty');
        this.fireCd = 0.25;
        this.startReload();
      }
    }
    if (input.keys.has('KeyR') && !this.reloading && this.mag < this.magSize && this.reserve > 0) {
      this.startReload();
    }

    // ---- reload progression ----
    if (this.reloading) {
      this.reloadT += dt;
      const stages = [0, 1.12, 1.72];
      const sounds = ['reloadOut', 'reloadIn', 'reloadBolt'];
      while (this._reloadStage < 3 && this.reloadT >= stages[this._reloadStage]) {
        audio.play(sounds[this._reloadStage]);
        this._reloadStage++;
      }
      if (this.reloadT >= this.reloadDur) {
        this.reloading = false;
        const take = Math.min(this.magSize - this.mag, this.reserve);
        this.mag += take;
        this.reserve -= take;
        hud.setReload(false);
      }
    }

    // ---- sway (spring-damped mouse lag) ----
    this.swayTX += dx * 0.00016;
    this.swayTY += dy * 0.00016;
    this.swayTX = damp(this.swayTX, 0, 4.5, dt);
    this.swayTY = damp(this.swayTY, 0, 4.5, dt);
    this.swayX = damp(this.swayX, this.swayTX, 8, dt);
    this.swayY = damp(this.swayY, this.swayTY, 8, dt);

    // ---- recoil decay ----
    this.kick *= Math.exp(-8.5 * dt);
    this.kickH *= Math.exp(-8.5 * dt);

    this._apply(dt);

    // Muzzle world position (for tracers next frame).
    this.muzzle.getWorldPosition(this._muzzlePos);

    // ---- HUD sync ----
    hud.setAmmo(this.mag, this.reserve);
    this.spread = this._computeSpread();
    hud.setSpread(this.spread * 2600);
  },

  _apply(dt) {
    const t = this.ads;
    // Position: hip → ADS, plus recoil kick-back and sprint bob.
    const pos = new THREE.Vector3(
      lerp(HIP_POS.x, ADS_POS.x, t),
      lerp(HIP_POS.y, ADS_POS.y, t),
      lerp(HIP_POS.z, ADS_POS.z, t)
    );
    pos.z += this.kick * 0.06;
    pos.y -= this.kick * 0.008;
    pos.x += player.bobX * 0.35;
    pos.y += player.bobY * 0.5 * (1 - t);
    this.view.position.copy(pos);

    // Rotation: base cant + sway + recoil pitch + roll.
    this.view.rotation.set(
      lerp(0.02, 0, t) + this.kick * 0.85 + this.swayY,
      lerp(-0.05, 0, t) + this.swayX + this.kickH,
      this.swayX * 0.6 + this.kick * 0.12
    );

    // ADS FOV zoom (+ sprint FOV kick).
    const fovTarget = this.fovBase + (player.sprinting && t < 0.5 ? 3 : 0) - (this.fovBase - this.fovAim) * t;
    this.fov = damp(this.fov, fovTarget, 12, dt);
    if (Math.abs(engine.camera.fov - this.fov) > 0.01) {
      engine.camera.fov = this.fov;
      engine.camera.updateProjectionMatrix();
    }
  },

  startReload() {
    if (this.reloading || this.reserve <= 0) return;
    this.reloading = true;
    this.reloadT = 0;
    this._reloadStage = 0;
    hud.setReload(true);
    hud.setAmmo(this.mag, this.reserve);
  },

  fire() {
    this.fireCd = 60 / 720;
    this.burstShots = Math.min(6, this.burstShots + 1);
    this.mag--;
    this.shots++;
    audio.play('shot');
    // One-shot low-ammo warning click (CoD behavior).
    if (this.mag === 7 && !this._lowAmmo) { audio.play('empty'); this._lowAmmo = true; }
    if (this.mag > 7) this._lowAmmo = false;

    // Muzzle flash + light + casing.
    effects.muzzleFlash(this._muzzlePos, 1);
    const camRight = new THREE.Vector3(1, 0, 0).applyQuaternion(engine.camera.quaternion);
    const camFwd = new THREE.Vector3(0, 0, -1).applyQuaternion(engine.camera.quaternion);
    const camUp = new THREE.Vector3(0, 1, 0).applyQuaternion(engine.camera.quaternion);
    const ejectPos = new THREE.Vector3().copy(engine.camera.position)
      .addScaledVector(camRight, 0.34).addScaledVector(camFwd, -0.15).addScaledVector(camUp, -0.1);
    const ejectVel = new THREE.Vector3().copy(camRight).multiplyScalar(1.6)
      .addScaledVector(camUp, 2.7).addScaledVector(camFwd, -0.5);
    effects.ejectCasing(ejectPos, ejectVel);

    // Recoil: camera kick + viewmodel kick (with a rightward pattern drift).
    const kickP = this.ads > 0.5 ? 0.022 : 0.045;
    player.addRecoil(kickP + Math.random() * 0.008, -0.004 + (Math.random() - 0.5) * 0.01);
    this.kick += this.ads > 0.5 ? 0.03 : 0.055;
    this.kickH += -0.0035 + (Math.random() - 0.5) * 0.012;

    // ---- hitscan ----
    const spread = this.spread;

    const dir = new THREE.Vector3(0, 0, -1).applyQuaternion(engine.camera.quaternion);
    dir.addScaledVector(camRight, (Math.random() - 0.5) * 2 * spread);
    dir.addScaledVector(camUp, (Math.random() - 0.5) * 2 * spread);
    dir.normalize();

    this.raycaster.set(engine.camera.position, dir, 0.05, 600);
    const targets = enemies.hitMeshes.concat(world.raycastMeshes);
    const hits = this.raycaster.intersectObjects(targets, false);
    const end = new THREE.Vector3().copy(engine.camera.position).addScaledVector(dir, 300);

    if (hits.length > 0) {
      const hit = hits[0];
      end.copy(hit.point);
      effects.tracer(this._muzzlePos, hit.point);
      const norm = hit.face ? hit.face.normal : new THREE.Vector3(0, 1, 0);
      const obj = hit.object;

      const hitEnemy = enemies.partOf(obj);
      if (hitEnemy) {
        const head = hitEnemy.part === 'head';
        const dmg = head ? 140 : 34;
        const st = hitEnemy.enemy.state;
        const killed = enemies.damage(hitEnemy.enemy, dmg, head ? 'head' : 'body');
        effects.blood(hit.point, norm);
        if (killed) {
          audio.play('killmarker');
          hud.hitmarker(true);
          this.hits++;
          player.addShake(0.04);
        } else if (st !== 'dying' && st !== 'dead') {
          audio.play('hitmarker');
          hud.hitmarker(false);
          this.hits++;
          player.addShake(0.04);
        }
      } else {
        const metal = obj.material && obj.material.metalness > 0.5;
        effects.impact(hit.point, norm, metal ? 'metal' : 'dust');
        audio.play(metal ? 'metal' : 'impact');
        if (obj.userData.explosive) this.explode(obj);
      }
    } else {
      effects.tracer(this._muzzlePos, end);
    }
  },

  _computeSpread() {
    let s = this.ads > 0.5 ? 0.0009 : (0.0045 + player.speed * 0.0011 + this.burstShots * 0.0006);
    if (player.crouching) s *= 0.65;
    if (player.sprinting) s = 0.018;
    if (this.ads > 0.5 && player.speed > 0.5) s = 0.0018;
    return s;
  },

  explode(barrel) {
    if (barrel.userData.dead) return;
    barrel.userData.dead = true;
    barrel.visible = false;
    world.removeCollider(barrel);
    const idx = world.raycastMeshes.indexOf(barrel);
    if (idx >= 0) world.raycastMeshes.splice(idx, 1);

    const pos = new THREE.Vector3();
    barrel.getWorldPosition(pos);
    effects.explosion(pos, 9);
    enemies.damageRadius(pos, 11, 120);

    const d = player.pos.distanceTo(pos);
    const rel = Math.atan2((pos.x - player.pos.x) * Math.cos(player.yaw) - (pos.z - player.pos.z) * Math.sin(player.yaw),
      -(pos.x - player.pos.x) * Math.sin(player.yaw) - (pos.z - player.pos.z) * Math.cos(player.yaw));
    audio.play('explosion', { dist: Math.max(0.2, 1 - d / 70), pan: Math.max(-1, Math.min(1, Math.sin(rel) * 1.25)) });
    player.addShake(Math.min(1, 30 / Math.max(5, d)));
    if (d < 11) player.damage(Math.round(90 * (1 - d / 11)), pos);
  },
};
