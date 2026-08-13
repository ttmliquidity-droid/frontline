import * as THREE from 'three';
import { engine } from './engine.js';
import { player } from './player.js';
import { world } from './world.js';
import { effects } from './effects.js';
import { audio } from './audio.js';
import { hud } from './hud.js';

// ---------------------------------------------------------------------------
// ENEMIES — hostile infantry. Procedurally built soldiers with a lightweight
// state machine: PATROL → ENGAGE (with strafing + burst fire), ALERT (search
// last known position), DEAD (fall + dissolve). Vision is distance + FOV +
// line-of-sight raycast. They miss more when you move fast, and they fire
// tracers that visibly strike geometry.
// ---------------------------------------------------------------------------

const damp = (c, t, l, dt) => c + (t - c) * (1 - Math.exp(-l * dt));

// Shared materials.
const matCamo = new THREE.MeshStandardMaterial({ map: null, color: 0x5a6136, roughness: 0.9, metalness: 0.02 });
const matDark = new THREE.MeshStandardMaterial({ color: 0x2b2d28, roughness: 0.7, metalness: 0.2 });
const matSkin = new THREE.MeshStandardMaterial({ color: 0x9a7a5a, roughness: 0.85, metalness: 0 });
const matHelmet = new THREE.MeshStandardMaterial({ color: 0x3d4234, roughness: 0.6, metalness: 0.35 });
const matGun = new THREE.MeshStandardMaterial({ color: 0x2c2f33, roughness: 0.5, metalness: 0.7 });

let uid = 0;

function makeSoldier(enemy) {
  const g = new THREE.Group();
  const part = (mesh, name) => { mesh.userData.enemy = enemy; mesh.userData.part = name; g.add(mesh); return mesh; };

  // Legs (pivot at hip).
  const legL = part(new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.72, 0.2), matCamo), 'body');
  legL.position.set(-0.14, 0.36, 0);
  legL.geometry.translate(0, -0.36, 0);
  const legR = part(new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.72, 0.2), matCamo), 'body');
  legR.position.set(0.14, 0.36, 0);
  legR.geometry.translate(0, -0.36, 0);

  // Torso + vest.
  part(new THREE.Mesh(new THREE.BoxGeometry(0.54, 0.6, 0.3), matCamo), 'body').position.set(0, 1.12, 0);
  part(new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.42, 0.34), matDark), 'body').position.set(0, 1.2, -0.01);

  // Shoulders + arms holding the rifle forward.
  const armGeo = new THREE.BoxGeometry(0.13, 0.44, 0.13);
  const armL = part(new THREE.Mesh(armGeo, matCamo), 'body');
  armL.position.set(-0.34, 1.28, 0.08);
  armL.rotation.x = -1.15;
  const armR = part(new THREE.Mesh(armGeo, matCamo), 'body');
  armR.position.set(0.34, 1.28, 0.08);
  armR.rotation.x = -1.15;

  // Rifle held out front.
  const gun = part(new THREE.Mesh(new THREE.BoxGeometry(0.86, 0.1, 0.12), matGun), 'body');
  gun.position.set(0, 1.24, 0.42);
  part(new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.16, 0.08), matGun), 'body').position.set(0, 1.14, 0.34);

  // Head + helmet.
  part(new THREE.Mesh(new THREE.SphereGeometry(0.13, 12, 10), matSkin), 'head').position.set(0, 1.66, 0);
  const helmet = part(new THREE.Mesh(new THREE.CylinderGeometry(0.145, 0.15, 0.12, 14), matHelmet), 'head');
  helmet.position.set(0, 1.76, 0);

  g.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
  return { g, legL, legR, armL, armR, gun };
}

export const enemies = {
  list: [],
  hitMeshes: [],
  spawnQueue: [],
  spawnT: 0,
  waveAlive: 0,
  raycaster: new THREE.Raycaster(),
  onKill: null,

  init() {
    this.list = [];
    this.hitMeshes = [];
    this.spawnQueue = [];
  },

  reset() {
    for (const e of this.list) engine.scene.remove(e.group);
    this.list = [];
    this.hitMeshes = [];
    this.spawnQueue = [];
    this.waveAlive = 0;
  },

  spawnWave(n) {
    this._wave = n;
    const count = Math.min(6 + (n - 1) * 4, 26);
    const pts = world.spawnPoints.slice();
    for (let i = pts.length - 1; i > 0; i--) {
      const j = (Math.random() * (i + 1)) | 0;
      [pts[i], pts[j]] = [pts[j], pts[i]];
    }
    for (let i = 0; i < count; i++) {
      const p = pts[i % pts.length].clone().add(new THREE.Vector3((Math.random() - 0.5) * 14, 0, (Math.random() - 0.5) * 14));
      this.spawnQueue.push(p);
    }
    this.waveAlive += count;
  },

  spawnAt(pos) {
    const e = {
      id: uid++,
      pos: pos.clone(),
      yaw: Math.atan2(-pos.x, -pos.z),
      hp: 60, maxHp: 60,
      state: 'spawning',
      speed: 3.2 + Math.min(1.1, Math.max(0, (this._wave || 1) - 1) * 0.28),
      accBonus: Math.min(0.16, Math.max(0, (this._wave || 1) - 1) * 0.04),
      waypoint: pos.clone(),
      thinkT: Math.random() * 0.3,
      strafeDir: Math.random() < 0.5 ? 1 : -1,
      strafeT: 1.5 + Math.random() * 2,
      burst: 0, burstCd: 0.6 + Math.random(), shotCd: 0,
      lastSeen: null, lostT: 0,
      deadT: 0, removeT: 0,
      spawnT: 0.4,
      name: 'GRUNT-' + (2 + ((Math.random() * 8) | 0)),
      anim: 0,
    };
    const s = makeSoldier(e);
    e.group = s.g;
    e.legL = s.legL; e.legR = s.legR; e.armL = s.armL; e.armR = s.armR; e.gun = s.gun;
    e.group.position.copy(pos);
    e.group.rotation.y = e.yaw;
    e.group.scale.setScalar(0.01);
    engine.scene.add(e.group);
    e.eye = new THREE.Vector3();
    this.list.push(e);
    this.hitMeshes.push(...collectMeshes(e.group));
    effects.smoke.spawn({
      pos: pos.clone().add(new THREE.Vector3(0, 1, 0)),
      vel: new THREE.Vector3(0, 2, 0), life: 0.6, size: 1.4,
      color: new THREE.Color(0.6, 0.55, 0.45), gravity: -1, drag: 2,
    });
    audio.play('spawn');
    return e;
  },

  partOf(mesh) {
    const enemy = mesh.userData.enemy;
    if (!enemy) return null;
    return { enemy, part: mesh.userData.part || 'body' };
  },

  damage(e, dmg, part) {
    if (!e || e.state === 'dead' || e.state === 'dying') return false;
    e.hp -= dmg;
    e.flinch = 0.12;
    if (e.state !== 'engage') {
      e.state = 'alert';
      e.lastSeen = player.pos.clone();
    }
    if (e.hp <= 0) {
      e.state = 'dying';
      e.deadT = 0;
      this.waveAlive = Math.max(0, this.waveAlive - 1);
      audio.play('enemyDie');
      hud.killfeed('YOU', e.name, part === 'head');
      if (this.onKill) this.onKill(part === 'head');
      return true;
    }
    audio.play('enemyHit');
    return false;
  },

  damageRadius(pos, r, dmg) {
    for (const e of this.list) {
      if (e.state === 'dead' || e.state === 'dying') continue;
      const d = e.pos.distanceTo(pos);
      if (d < r) this.damage(e, Math.round(dmg * (1 - d / r)), 'body');
    }
  },

  update(dt) {
    // Spawn queue.
    if (this.spawnQueue.length > 0) {
      this.spawnT -= dt;
      if (this.spawnT <= 0) {
        this.spawnT = 0.55;
        const p = this.spawnQueue.shift();
        this.spawnAt(p);
      }
    }

    for (let i = this.list.length - 1; i >= 0; i--) {
      const e = this.list[i];
      this.updateEnemy(e, dt);
      if (e.state === 'dying' && e.deadT > 6.2) {
        // Fade out then remove.
        e.group.scale.multiplyScalar(Math.max(0.9, 1 - dt * 2.4));
        if (e.group.scale.x < 0.05) {
          engine.scene.remove(e.group);
          this.list.splice(i, 1);
          this.rebuildHitMeshes();
        }
      }
    }

    // Cheap radial separation so soldiers don't stack inside each other.
    for (let i = 0; i < this.list.length; i++) {
      const a = this.list[i];
      if (a.state === 'dying' || a.state === 'dead') continue;
      for (let j = i + 1; j < this.list.length; j++) {
        const b = this.list[j];
        if (b.state === 'dying' || b.state === 'dead') continue;
        const dx = b.pos.x - a.pos.x, dz = b.pos.z - a.pos.z;
        const d2 = dx * dx + dz * dz;
        if (d2 < 0.81 && d2 > 0.0001) {
          const d = Math.sqrt(d2);
          const push = (0.9 - d) / 2;
          const nx = dx / d, nz = dz / d;
          a.pos.x -= nx * push; a.pos.z -= nz * push;
          b.pos.x += nx * push; b.pos.z += nz * push;
          a.group.position.x = a.pos.x; a.group.position.z = a.pos.z;
          b.group.position.x = b.pos.x; b.group.position.z = b.pos.z;
        }
      }
    }
  },

  rebuildHitMeshes() {
    this.hitMeshes.length = 0;
    for (const e of this.list) this.hitMeshes.push(...collectMeshes(e.group));
  },

  _vision(e, dt) {
    const eye = this._eye(e);
    const toP = new THREE.Vector3().subVectors(player.pos, eye);
    const dist = toP.length();
    if (dist > 80) return false;
    const fwd = new THREE.Vector3(-Math.sin(e.yaw), 0, -Math.cos(e.yaw));
    toP.y = 0; toP.normalize();
    if (fwd.angleTo(toP) > 0.95) return false;
    this.raycaster.set(eye, new THREE.Vector3().subVectors(player.pos, eye).normalize(), 0, dist);
    const hits = this.raycaster.intersectObjects(world.raycastMeshes, false);
    return hits.length === 0 || hits[0].distance > dist - 0.5;
  },

  _eye(e) {
    e.eye.set(e.group.position.x, e.group.position.y + 1.66, e.group.position.z);
    return e.eye;
  },

  _moveToward(e, target, speed, dt) {
    const dx = target.x - e.pos.x, dz = target.z - e.pos.z;
    const d = Math.hypot(dx, dz);
    if (d < 0.3) return true;
    e.pos.x += (dx / d) * speed * dt;
    e.pos.z += (dz / d) * speed * dt;
    world.resolve(e.pos, 0.4);
    e.group.position.x = e.pos.x;
    e.group.position.z = e.pos.z;
    return false;
  },

  _fire(e, dt) {
    e.shotCd -= dt;
    if (e.burst > 0) {
      if (e.shotCd <= 0) {
        e.shotCd = 0.095;
        e.burst--;
        this._shoot(e);
      }
    } else {
      e.burstCd -= dt;
      if (e.burstCd <= 0) {
        e.burst = 3 + ((Math.random() * 4) | 0);
        e.burstCd = 0.9 + Math.random() * 1.4;
      }
    }
  },

  _shoot(e) {
    // Muzzle position.
    const muzzle = new THREE.Vector3(0, 1.26, 0.8).applyAxisAngle(new THREE.Vector3(0, 1, 0), e.yaw).add(e.pos);
    const toP = new THREE.Vector3().subVectors(new THREE.Vector3(player.pos.x, player.pos.y + 1.5, player.pos.z), muzzle);
    const dist = toP.length();
    effects.muzzleFlash(muzzle, 0.5);
    // Positional audio for enemy fire.
    const rel = Math.atan2((muzzle.x - player.pos.x) * Math.cos(player.yaw) - (muzzle.z - player.pos.z) * Math.sin(player.yaw),
      -(muzzle.x - player.pos.x) * Math.sin(player.yaw) - (muzzle.z - player.pos.z) * Math.cos(player.yaw));
    const pan = Math.max(-1, Math.min(1, Math.sin(rel) * 1.25));
    audio.play('shot', { gain: 0.13, pan });

    // LOS per-shot.
    this.raycaster.set(muzzle, toP.clone().normalize(), 0, dist);
    const block = this.raycaster.intersectObjects(world.raycastMeshes, false);
    if (block.length > 0 && block[0].distance < dist - 0.5) {
      effects.tracer(muzzle, block[0].point, true);
      effects.impact(block[0].point, block[0].face ? block[0].face.normal : new THREE.Vector3(0, 1, 0), 'dust');
      return;
    }

    // Accuracy model.
    let acc = 0.52 - dist * 0.007 - player.speed * 0.02 + (e.accBonus || 0);
    if (dist < 14) acc += 0.18;
    if (player.crouching) acc += 0.08;
    acc = Math.min(0.88, Math.max(0.12, acc));

    const hit = Math.random() < acc;
    if (hit) {
      const dmg = 8 + Math.random() * 6;
      const target = new THREE.Vector3(player.pos.x, player.pos.y + 1.2 + Math.random() * 0.8, player.pos.z);
      effects.tracer(muzzle, target, true);
      audio.play('playerHit', { pan });
      player.damage(dmg, muzzle);
    } else {
      const miss = new THREE.Vector3(
        player.pos.x + (Math.random() - 0.5) * (2 + dist * 0.05),
        player.pos.y + (Math.random() - 0.5) * 2.2,
        player.pos.z + (Math.random() - 0.5) * (2 + dist * 0.05)
      );
      effects.tracer(muzzle, miss, true);
      effects.impact(miss, new THREE.Vector3(0, 1, 0), 'dust');
    }
  },

  updateEnemy(e, dt) {
    // Spawn-in scale.
    if (e.state === 'spawning') {
      e.spawnT -= dt;
      const s = Math.min(1, 1 - e.spawnT / 0.4);
      e.group.scale.setScalar(Math.max(0.01, s));
      if (e.spawnT <= 0) { e.state = 'patrol'; e.waypoint = this._randWaypoint(e); }
      return;
    }
    if (e.state === 'dead' || e.state === 'dying') {
      e.deadT += dt;
      if (e.state === 'dying' && e.deadT < 0.5) {
        const f = e.deadT / 0.5;
        e.group.rotation.x = -1.55 * f;
        e.group.position.y = Math.sin(f * Math.PI) * 0.3;
        e.group.position.z += 0;
      } else if (e.state === 'dying') {
        e.group.rotation.x = -1.55;
      }
      e.anim += dt;
      return;
    }

    // Perception tick.
    e.thinkT -= dt;
    if (e.thinkT <= 0) {
      e.thinkT = 0.22;
      const sees = this._vision(e, dt);
      if (sees) {
        if (e.state !== 'engage') audio.play('spawn'); // alert grunt (cheap reuse)
        e.state = 'engage';
        e.lastSeen = player.pos.clone();
        e.lostT = 0;
      } else if (e.state === 'engage') {
        e.lostT += 0.22;
        if (e.lostT > 3.5) { e.state = 'alert'; }
      }
    }

    const toP = new THREE.Vector3(player.pos.x - e.pos.x, 0, player.pos.z - e.pos.z);
    const dist = toP.length();

    switch (e.state) {
      case 'patrol': {
        if (this._moveToward(e, e.waypoint, 2.1, dt)) {
          e.waypoint = this._randWaypoint(e);
        }
        e.yaw = damp(e.yaw, Math.atan2(e.waypoint.x - e.pos.x, e.waypoint.z - e.pos.z), 5, dt);
        break;
      }
      case 'alert': {
        if (e.lastSeen) {
          const arrived = this._moveToward(e, e.lastSeen, 3.4, dt);
          e.yaw = damp(e.yaw, Math.atan2(e.lastSeen.x - e.pos.x, e.lastSeen.z - e.pos.z), 6, dt);
          if (arrived) { e.state = 'patrol'; e.waypoint = this._randWaypoint(e); }
        } else {
          e.state = 'patrol';
        }
        break;
      }
      case 'engage': {
        // Face the player.
        e.yaw = damp(e.yaw, Math.atan2(player.pos.x - e.pos.x, player.pos.z - e.pos.z), 7, dt);

        // Movement: keep a preferred engagement band, strafe.
        e.strafeT -= dt;
        if (e.strafeT <= 0) { e.strafeT = 1.2 + Math.random() * 2; e.strafeDir *= -1; }
        const band = 16;
        let mvx = 0, mvz = 0;
        if (dist > band + 6) { mvx = toP.x / dist; mvz = toP.z / dist; }
        else if (dist < band - 5) { mvx = -toP.x / dist; mvz = -toP.z / dist; }
        const sx = -Math.sin(e.yaw + Math.PI / 2), sz = -Math.cos(e.yaw + Math.PI / 2);
        mvx += sx * e.strafeDir * 0.7;
        mvz += sz * e.strafeDir * 0.7;
        const ml = Math.hypot(mvx, mvz) || 1;
        e.pos.x += (mvx / ml) * 2.6 * dt;
        e.pos.z += (mvz / ml) * 2.6 * dt;
        world.resolve(e.pos, 0.4);
        e.group.position.x = e.pos.x;
        e.group.position.z = e.pos.z;
        e.group.position.y = 0;

        this._fire(e, dt);
        break;
      }
      default: break;
    }

    // Leg swing while moving.
    const moving = Math.hypot(e.group.position.x - e._px || 0, e.group.position.z - e._pz || 0) / Math.max(dt, 0.001);
    e._px = e.group.position.x; e._pz = e.group.position.z;
    e.anim += dt * (3 + moving * 1.2);
    const swing = Math.sin(e.anim) * 0.5 * Math.min(1, moving / 2);
    e.legL.rotation.x = swing;
    e.legR.rotation.x = -swing;

    // Aim arms/rifle at player when engaging.
    const aimT = e.state === 'engage' ? 1 : 0.15;
    const armLift = damp(e.armL.rotation.x, -1.15 - aimT * 0.35, 6, dt);
    e.armL.rotation.x = armLift;
    e.armR.rotation.x = armLift;

    // Flinch.
    if (e.flinch > 0) {
      e.flinch -= dt;
      e.group.rotation.z = Math.sin(e.flinch * 40) * 0.06;
    } else {
      e.group.rotation.z = damp(e.group.rotation.z, 0, 8, dt);
    }

    e.group.rotation.y = e.yaw;
  },

  _randWaypoint(e) {
    const a = Math.random() * Math.PI * 2;
    const r = 14 + Math.random() * 18;
    return new THREE.Vector3(
      Math.max(-330, Math.min(330, e.pos.x + Math.cos(a) * r)),
      0,
      Math.max(-330, Math.min(330, e.pos.z + Math.sin(a) * r))
    );
  },
};

function collectMeshes(group) {
  const arr = [];
  group.traverse((o) => { if (o.isMesh) arr.push(o); });
  return arr;
}
