import * as THREE from 'three';
import { engine } from './engine.js';

// ---------------------------------------------------------------------------
// EFFECTS — pooled, zero-allocation-at-runtime particle systems.
// Two particle pools (additive: sparks/fire/blood; normal: smoke/debris) use a
// tiny custom point shader for per-particle size + alpha. Plus: muzzle-flash
// sprites, bullet tracers, decals, ejected shell casings, explosion
// shockwaves, and a shared muzzle point-light.
// ---------------------------------------------------------------------------

const MAX_ADD = 1100;
const MAX_SMOKE = 800;

function makePool(scene, max, blending, fadeTo, grow = false) {
  const geo = new THREE.BufferGeometry();
  const pos = new Float32Array(max * 3);
  const col = new Float32Array(max * 3);
  const size = new Float32Array(max);
  const alpha = new Float32Array(max);
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('aColor', new THREE.BufferAttribute(col, 3));
  geo.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
  geo.setAttribute('aAlpha', new THREE.BufferAttribute(alpha, 1));

  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending,
    vertexShader: /* glsl */ `
      attribute float aSize; attribute float aAlpha; attribute vec3 aColor;
      varying float vAlpha; varying vec3 vColor;
      void main() {
        vAlpha = aAlpha; vColor = aColor;
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        gl_PointSize = aSize * (260.0 / max(0.1, -mv.z));
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: /* glsl */ `
      varying float vAlpha; varying vec3 vColor;
      void main() {
        vec2 c = gl_PointCoord - 0.5;
        float d = length(c);
        float a = smoothstep(0.5, 0.08, d);
        gl_FragColor = vec4(vColor, a * vAlpha);
      }
    `,
  });

  const life = new Float32Array(max);
  const grav = new Float32Array(max);
  const drag = new Float32Array(max);
  const fade = new THREE.Color();
  fade.set(fadeTo);

  const pool = {
    geo, mat, pos, col, size, alpha, life, grav, drag, max, cursor: 0, grow,
    spawn(o) {
      let i = this.cursor;
      for (let n = 0; n < this.max; n++) {
        i = (i + 1) % this.max;
        if (this.life[i] <= 0) break;
      }
      this.life[i] = o.life || 0.5;
      this.pos[i * 3] = o.pos.x; this.pos[i * 3 + 1] = o.pos.y; this.pos[i * 3 + 2] = o.pos.z;
      this.col[i * 3] = o.color.r; this.col[i * 3 + 1] = o.color.g; this.col[i * 3 + 2] = o.color.b;
      this.size[i] = o.size || 0.3;
      this.alpha[i] = 1;
      this.grav[i] = o.gravity || 0;
      this.drag[i] = o.drag || 0;
      // stash velocity in life? No — use a parallel velocity array.
      this.vel[i * 3] = o.vel.x; this.vel[i * 3 + 1] = o.vel.y; this.vel[i * 3 + 2] = o.vel.z;
      this.maxLife[i] = o.life || 0.5;
      this.baseSize[i] = o.size || 0.3;
      this.baseCol[i * 3] = o.color.r;
      this.baseCol[i * 3 + 1] = o.color.g;
      this.baseCol[i * 3 + 2] = o.color.b;
    },
    update(dt) {
      let dirty = false;
      for (let i = 0; i < this.max; i++) {
        if (this.life[i] <= 0) continue;
        dirty = true;
        this.life[i] -= dt;
        if (this.life[i] <= 0) { this.alpha[i] = 0; continue; }
        this.vel[i * 3 + 1] -= this.grav[i] * dt;
        const d = Math.exp(-this.drag[i] * dt);
        this.vel[i * 3] *= d; this.vel[i * 3 + 1] *= d; this.vel[i * 3 + 2] *= d;
        this.pos[i * 3] += this.vel[i * 3] * dt;
        this.pos[i * 3 + 1] += this.vel[i * 3 + 1] * dt;
        this.pos[i * 3 + 2] += this.vel[i * 3 + 2] * dt;
        const t = this.life[i] / this.maxLife[i];
        this.alpha[i] = t * t;
        // Smoke expands as it ages; sparks/dust contract.
        this.size[i] = this.baseSize[i] * (this.grow ? (0.5 + 1.7 * (1 - t)) : (0.5 + t));
        this.col[i * 3] = fade.r + (this.baseCol[i * 3] - fade.r) * t;
        this.col[i * 3 + 1] = fade.g + (this.baseCol[i * 3 + 1] - fade.g) * t;
        this.col[i * 3 + 2] = fade.b + (this.baseCol[i * 3 + 2] - fade.b) * t;
      }
      if (dirty) {
        this.geo.attributes.position.needsUpdate = true;
        this.geo.attributes.aColor.needsUpdate = true;
        this.geo.attributes.aSize.needsUpdate = true;
        this.geo.attributes.aAlpha.needsUpdate = true;
      }
    },
    killAll() { this.life.fill(0); },
  };
  // extra arrays
  pool.vel = new Float32Array(max * 3);
  pool.maxLife = new Float32Array(max);
  pool.baseSize = new Float32Array(max);
  pool.baseCol = new Float32Array(max * 3);

  const points = new THREE.Points(geo, mat);
  points.frustumCulled = false;
  scene.add(points);
  return pool;
}

export const effects = {
  add: null, smoke: null,
  sprites: [], tracerPool: [], decalPool: [], casingPool: [],
  muzzleLight: null,
  _flashTex: null,
  _ringGeo: null,

  init() {
    const scene = engine.scene;
    this.add = makePool(scene, MAX_ADD, THREE.AdditiveBlending, 0x000000, false);
    this.smoke = makePool(scene, MAX_SMOKE, THREE.NormalBlending, 0x8a7d66, true);

    // Muzzle flash sprites.
    this._flashTex = this._makeFlashTex();
    this.sprites = [];
    for (let i = 0; i < 10; i++) {
      const s = new THREE.Sprite(new THREE.SpriteMaterial({
        map: this._flashTex, blending: THREE.AdditiveBlending,
        depthWrite: false, transparent: true, opacity: 0,
      }));
      s.visible = false;
      scene.add(s);
      this.sprites.push({ mesh: s, life: 0, life0: 0.05 });
    }
    this.muzzleLight = new THREE.PointLight(0xffb066, 0, 16, 1.8);
    scene.add(this.muzzleLight);

    // Tracers.
    const tGeo = new THREE.CylinderGeometry(0.007, 0.007, 1, 5, 1);
    tGeo.translate(0, 0.5, 0);
    for (let i = 0; i < 26; i++) {
      const m = new THREE.Mesh(tGeo, new THREE.MeshBasicMaterial({
        color: 0xffc07a, blending: THREE.AdditiveBlending,
        transparent: true, opacity: 0, depthWrite: false,
      }));
      m.visible = false;
      scene.add(m);
      this.tracerPool.push({ mesh: m, life: 0, life0: 0 });
    }

    // Decals (bullet holes / scorch).
    const dGeo = new THREE.PlaneGeometry(0.85, 0.85);
    this._holeTex = this._makeHoleTex();
    for (let i = 0; i < 80; i++) {
      const m = new THREE.Mesh(dGeo, new THREE.MeshBasicMaterial({
        map: this._holeTex, transparent: true, opacity: 0.9, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1,
      }));
      m.visible = false;
      scene.add(m);
      this.decalPool.push({ mesh: m, life: 0 });
    }

    // Shell casings.
    const cGeo = new THREE.BoxGeometry(0.014, 0.026, 0.014);
    for (let i = 0; i < 34; i++) {
      const m = new THREE.Mesh(cGeo, new THREE.MeshStandardMaterial({ color: 0xc9a24a, metalness: 0.9, roughness: 0.35 }));
      m.visible = false;
      scene.add(m);
      this.casingPool.push({ mesh: m, vel: new THREE.Vector3(), life: 0, spin: 0, bounced: false });
    }

    // Explosion shockwave ring geometry.
    this._ringGeo = new THREE.RingGeometry(0.55, 1, 40);
    this._ringGeo.rotateX(-Math.PI / 2);
  },

  _makeFlashTex() {
    const c = document.createElement('canvas'); c.width = c.height = 128;
    const g = c.getContext('2d');
    const grad = g.createRadialGradient(64, 64, 2, 64, 64, 62);
    grad.addColorStop(0, 'rgba(255,255,240,1)');
    grad.addColorStop(0.25, 'rgba(255,220,120,0.95)');
    grad.addColorStop(0.6, 'rgba(255,150,40,0.35)');
    grad.addColorStop(1, 'rgba(255,120,20,0)');
    g.fillStyle = grad; g.beginPath(); g.arc(64, 64, 62, 0, Math.PI * 2); g.fill();
    g.fillStyle = 'rgba(255,255,255,0.85)';
    for (let i = 0; i < 6; i++) {
      g.save(); g.translate(64, 64); g.rotate((i / 6) * Math.PI * 2);
      g.fillRect(58, -1.5, 9, 3); g.restore();
    }
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  },

  _makeHoleTex() {
    const c = document.createElement('canvas'); c.width = c.height = 128;
    const g = c.getContext('2d');
    const grad = g.createRadialGradient(64, 64, 2, 64, 64, 60);
    grad.addColorStop(0, 'rgba(0,0,0,0.92)');
    grad.addColorStop(0.3, 'rgba(15,14,12,0.8)');
    grad.addColorStop(0.6, 'rgba(40,38,34,0.4)');
    grad.addColorStop(1, 'rgba(60,58,52,0)');
    g.fillStyle = grad; g.beginPath(); g.arc(64, 64, 60, 0, Math.PI * 2); g.fill();
    for (let i = 0; i < 7; i++) {
      const a = Math.random() * Math.PI * 2, r = 10 + Math.random() * 40;
      g.strokeStyle = `rgba(0,0,0,${0.3 + Math.random() * 0.3})`; g.lineWidth = 1.5;
      g.beginPath(); g.moveTo(64, 64); g.lineTo(64 + Math.cos(a) * r, 64 + Math.sin(a) * r); g.stroke();
    }
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  },

  muzzleFlash(pos, scale = 1) {
    const pick = () => {
      let s = this.sprites.find((s) => s.life <= 0);
      if (!s) s = this.sprites[0];
      return s;
    };
    // Hot core.
    const core = pick();
    core.mesh.visible = true;
    core.mesh.position.copy(pos);
    core.mesh.material.opacity = 1;
    core.mesh.scale.set((0.5 + Math.random() * 0.4) * scale, (0.5 + Math.random() * 0.4) * scale, 1);
    core.mesh.material.rotation = Math.random() * Math.PI;
    core.life = core.life0 = 0.05;
    // Wide halo.
    const halo = pick();
    halo.mesh.visible = true;
    halo.mesh.position.copy(pos);
    halo.mesh.material.opacity = 0.55;
    halo.mesh.scale.set((1.0 + Math.random() * 0.6) * scale, (1.0 + Math.random() * 0.6) * scale, 1);
    halo.mesh.material.rotation = Math.random() * Math.PI;
    halo.life = halo.life0 = 0.07;
    this.muzzleLight.position.copy(pos);
    this.muzzleLight.intensity = 32;
    // Tiny smoke puff from the muzzle.
    this.smoke.spawn({
      pos: pos.clone(),
      vel: new THREE.Vector3((Math.random() - 0.5) * 0.6, 0.8 + Math.random() * 0.7, (Math.random() - 0.5) * 0.6),
      life: 0.28 + Math.random() * 0.22, size: 0.13,
      color: new THREE.Color(0.5, 0.46, 0.4), gravity: -0.5, drag: 2,
    });
  },

  tracer(from, to, thin = false) {
    let t = this.tracerPool.find((t) => t.life <= 0);
    if (!t) t = this.tracerPool[0];
    const dir = new THREE.Vector3().subVectors(to, from);
    const dist = dir.length();
    if (dist < 0.5) return;
    t.mesh.visible = true;
    t.mesh.position.copy(from).addScaledVector(dir, 0.5);
    t.mesh.scale.set(thin ? 0.6 : 1, dist, thin ? 0.6 : 1);
    t.mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.clone().normalize());
    t.mesh.material.opacity = thin ? 0.5 : 0.95;
    t.mesh.material.color.set(thin ? 0xff8a5a : 0xffc07a);
    t.life = t.life0 = 0.085;
    // Bright impact head on the round.
    this.add.spawn({
      pos: to.clone(), vel: new THREE.Vector3(0, 0, 0), life: 0.07,
      size: thin ? 0.05 : 0.09, color: new THREE.Color(1, 0.74, 0.42), gravity: 0, drag: 0,
    });
  },

  impact(point, normal, kind = 'concrete') {
    // Decal.
    let d = this.decalPool.find((d) => d.life <= 0);
    if (!d) d = this.decalPool[0];
    d.mesh.visible = true;
    d.mesh.position.copy(point).addScaledVector(normal, 0.025);
    d.mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), normal);
    d.mesh.rotateZ(Math.random() * Math.PI);
    d.mesh.scale.set(1, 1, 1);
    d.mesh.material.opacity = 0.85;
    d.life = 14 + Math.random() * 8;

    // Sparks or dust depending on surface.
    const up = new THREE.Vector3(0, 1, 0);
    if (kind === 'metal') {
      const n = 10;
      for (let i = 0; i < n; i++) {
        const dir = new THREE.Vector3().copy(normal)
          .add(new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).multiplyScalar(1.4)).normalize();
        this.add.spawn({
          pos: point, vel: dir.multiplyScalar(3 + Math.random() * 5),
          life: 0.18 + Math.random() * 0.2, size: 0.05 + Math.random() * 0.05,
          color: new THREE.Color(1, 0.85, 0.5), gravity: 14, drag: 1.5,
        });
      }
    } else {
      const n = 6;
      for (let i = 0; i < n; i++) {
        const dir = new THREE.Vector3().copy(normal)
          .add(new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).multiplyScalar(0.9)).normalize();
        this.smoke.spawn({
          pos: point, vel: dir.multiplyScalar(1 + Math.random() * 2).addScaledVector(up, 1),
          life: 0.4 + Math.random() * 0.4, size: 0.18 + Math.random() * 0.2,
          color: new THREE.Color(0.55, 0.5, 0.42), gravity: -1.5, drag: 2,
        });
      }
    }
  },

  blood(point, normal) {
    for (let i = 0; i < 9; i++) {
      const dir = new THREE.Vector3().copy(normal)
        .add(new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.3, Math.random() - 0.5).multiplyScalar(1.6)).normalize();
      this.add.spawn({
        pos: point, vel: dir.multiplyScalar(1.5 + Math.random() * 3),
        life: 0.25 + Math.random() * 0.3, size: 0.07 + Math.random() * 0.08,
        color: new THREE.Color(0.5, 0.02, 0.02), gravity: 12, drag: 1.5,
      });
    }
  },

  ejectCasing(pos, vel) {
    let c = this.casingPool.find((c) => c.life <= 0);
    if (!c) c = this.casingPool[0];
    c.mesh.visible = true;
    c.mesh.position.copy(pos);
    c.mesh.quaternion.set(Math.random(), Math.random(), Math.random(), 1).normalize();
    c.vel.copy(vel);
    c.life = 2.2;
    c.bounced = false;
    c.spin = (Math.random() - 0.5) * 14;
  },

  explosion(pos, radius = 8) {
    const up = new THREE.Vector3(0, 1, 0);
    // Fireball.
    for (let i = 0; i < 42; i++) {
      const dir = new THREE.Vector3(Math.random() - 0.5, Math.random() * 0.8, Math.random() - 0.5).normalize();
      this.add.spawn({
        pos: pos.clone().add(new THREE.Vector3((Math.random() - 0.5), 0.4, (Math.random() - 0.5))),
        vel: dir.multiplyScalar(6 + Math.random() * 9), life: 0.35 + Math.random() * 0.45,
        size: 0.6 + Math.random() * 0.9, color: new THREE.Color(1, 0.62 + Math.random() * 0.3, 0.22), gravity: -4, drag: 2,
      });
    }
    // Smoke column — lingers and expands (CoD-style burning wreckage).
    for (let i = 0; i < 26; i++) {
      this.smoke.spawn({
        pos: pos.clone().add(new THREE.Vector3((Math.random() - 0.5) * 1.5, 0.3, (Math.random() - 0.5) * 1.5)),
        vel: new THREE.Vector3((Math.random() - 0.5) * 2, 4 + Math.random() * 6, (Math.random() - 0.5) * 2),
        life: 1.8 + Math.random() * 1.6, size: 1.1 + Math.random() * 1.3,
        color: new THREE.Color(0.24, 0.21, 0.18), gravity: -2.5, drag: 1.1,
      });
    }
    // Ground scorch decal.
    const sc = this.decalPool.find((d) => d.life <= 0);
    if (sc) {
      sc.mesh.visible = true;
      sc.mesh.position.set(pos.x, pos.y + 0.04, pos.z);
      sc.mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, 1, 0));
      sc.mesh.rotateZ(Math.random() * Math.PI);
      sc.mesh.scale.setScalar(3.4);
      sc.mesh.material.opacity = 0.85;
      sc.life = 30;
    }
    // Debris.
    for (let i = 0; i < 20; i++) {
      this.smoke.spawn({
        pos: pos.clone().add(new THREE.Vector3((Math.random() - 0.5), 0.5, (Math.random() - 0.5))),
        vel: new THREE.Vector3((Math.random() - 0.5) * 12, 5 + Math.random() * 9, (Math.random() - 0.5) * 12),
        life: 0.8 + Math.random() * 0.8, size: 0.12 + Math.random() * 0.2,
        color: new THREE.Color(0.35, 0.32, 0.28), gravity: 16, drag: 0.8,
      });
    }
    // Shockwave ring.
    const ring = new THREE.Mesh(this._ringGeo, new THREE.MeshBasicMaterial({
      color: 0xffca7a, blending: THREE.AdditiveBlending, transparent: true, opacity: 0.9, depthWrite: false,
    }));
    ring.position.copy(pos).addScaledVector(up, 0.1);
    engine.scene.add(ring);
    ring.userData.explosionRing = { life: 0.5, life0: 0.5, radius };
    this._rings = this._rings || [];
    this._rings.push(ring);
    // Light flash.
    const light = new THREE.PointLight(0xffa040, 90, radius * 4, 1.8);
    light.position.copy(pos);
    engine.scene.add(light);
    light.userData.explosionLight = { life: 0.32 };
    this._flashLights = this._flashLights || [];
    this._flashLights.push(light);
  },

  update(dt) {
    this.add.update(dt);
    this.smoke.update(dt);

    // Sprites.
    for (const s of this.sprites) {
      if (s.life > 0) {
        s.life -= dt;
        s.mesh.material.opacity = Math.max(0, s.life / (s.life0 || 0.05));
        if (s.life <= 0) s.mesh.visible = false;
      }
    }
    // Muzzle light decay.
    if (this.muzzleLight.intensity > 0) {
      this.muzzleLight.intensity = Math.max(0, this.muzzleLight.intensity - dt * 420);
    }
    // Tracers.
    for (const t of this.tracerPool) {
      if (t.life > 0) {
        t.life -= dt;
        t.mesh.material.opacity = (t.life / t.life0) * 0.95;
        if (t.life <= 0) t.mesh.visible = false;
      }
    }
    // Decals.
    for (const d of this.decalPool) {
      if (d.life > 0) {
        d.life -= dt;
        d.mesh.material.opacity = Math.min(0.85, d.life / 4);
        if (d.life <= 0) d.mesh.visible = false;
      }
    }
    // Casings (mini physics).
    for (const c of this.casingPool) {
      if (c.life <= 0) continue;
      c.life -= dt;
      c.vel.y -= 17 * dt;
      c.mesh.position.addScaledVector(c.vel, dt);
      c.mesh.rotateX(c.spin * dt);
      c.mesh.rotateZ(c.spin * 0.7 * dt);
      if (c.mesh.position.y < 0.015 && c.vel.y < 0) {
        c.mesh.position.y = 0.015;
        c.vel.y *= -0.32; c.vel.x *= 0.6; c.vel.z *= 0.6;
        if (!c.bounced) { c.bounced = true; import('./audio.js').then((m) => m.audio.play('shell')); }
      }
      if (c.life <= 0) c.mesh.visible = false;
    }
    // Explosion rings & lights.
    if (this._rings) {
      for (let i = this._rings.length - 1; i >= 0; i--) {
        const r = this._rings[i];
        const s = r.userData.explosionRing;
        s.life -= dt;
        const t = 1 - s.life / s.life0;
        r.scale.setScalar(0.3 + t * s.radius * 1.6);
        r.material.opacity = 0.9 * (1 - t);
        if (s.life <= 0) { engine.scene.remove(r); r.material.dispose(); this._rings.splice(i, 1); }
      }
    }
    if (this._flashLights) {
      for (let i = this._flashLights.length - 1; i >= 0; i--) {
        const l = this._flashLights[i];
        l.userData.explosionLight.life -= dt;
        if (l.userData.explosionLight.life <= 0) { engine.scene.remove(l); this._flashLights.splice(i, 1); }
      }
    }
  },
};
