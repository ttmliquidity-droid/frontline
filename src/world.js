import * as THREE from 'three';
import { engine } from './engine.js';

// ---------------------------------------------------------------------------
// WORLD — procedural theater of operations. Everything is generated at
// runtime: displaced terrain with vertex-color material blending, a shader
// sky with sun disc + drifting clouds, a fortified compound (bunker, sandbags,
// containers, watchtower, wrecked vehicle, barriers, crates, barrels), canvas-
// generated textures, and a Box3 collider set for player/AI physics.
// ---------------------------------------------------------------------------

// ---- value noise (JS side, for terrain) ----
function hash2(x, y) {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123;
  return s - Math.floor(s);
}
function vnoise(x, y) {
  const xi = Math.floor(x), yi = Math.floor(y);
  const xf = x - xi, yf = y - yi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
  const a = hash2(xi, yi), b = hash2(xi + 1, yi), c = hash2(xi, yi + 1), d = hash2(xi + 1, yi + 1);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
function fbm(x, y, oct) {
  let v = 0, amp = 0.5, f = 1;
  for (let i = 0; i < oct; i++) { v += amp * vnoise(x * f, y * f); f *= 2.02; amp *= 0.5; }
  return v;
}
const smoothstep = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

// ---- canvas texture factory ----
function canvasTex(size, draw, repeat = [1, 1]) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  draw(c.getContext('2d'), size);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(repeat[0], repeat[1]);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

// Concrete with speckle + cracks.
const concreteTex = canvasTex(256, (g, s) => {
  g.fillStyle = '#8b8f88'; g.fillRect(0, 0, s, s);
  for (let i = 0; i < 2600; i++) {
    g.fillStyle = `rgba(${Math.random() * 40 | 0},${Math.random() * 40 | 0},${Math.random() * 40 | 0},${0.05 + Math.random() * 0.1})`;
    g.fillRect(Math.random() * s, Math.random() * s, 2, 2);
  }
  for (let i = 0; i < 5; i++) {
    g.strokeStyle = `rgba(40,42,40,${0.25 + Math.random() * 0.3})`;
    g.lineWidth = 1;
    g.beginPath();
    let x = Math.random() * s, y = Math.random() * s;
    g.moveTo(x, y);
    for (let j = 0; j < 6; j++) { x += (Math.random() - 0.5) * 60; y += (Math.random() - 0.5) * 60; g.lineTo(x, y); }
    g.stroke();
  }
});

// One sandbag per tile (repeat across faces).
const sandbagTex = canvasTex(128, (g) => {
  g.fillStyle = '#7a7055'; g.fillRect(0, 0, 128, 128);
  g.fillStyle = '#6a614a'; g.beginPath(); g.roundRect(4, 4, 120, 120, 12); g.fill();
  g.fillStyle = 'rgba(255,255,255,0.06)'; g.beginPath(); g.roundRect(6, 6, 116, 116, 10); g.fill();
  g.fillStyle = '#58503c';
  for (let i = 0; i < 4; i++) {
    g.beginPath();
    g.arc(24 + i * 26, 14, 2, 0, Math.PI * 2); g.fill();
  }
  g.strokeStyle = 'rgba(40,36,26,0.5)'; g.lineWidth = 2;
  g.beginPath(); g.moveTo(10, 64); g.lineTo(118, 64); g.stroke();
  g.strokeStyle = 'rgba(255,255,255,0.07)';
  g.beginPath(); g.moveTo(10, 70); g.lineTo(118, 70); g.stroke();
});

// Wood crate with planks + stencil.
function crateTex(label) {
  return canvasTex(256, (g, s) => {
    g.fillStyle = '#6d5636'; g.fillRect(0, 0, s, s);
    for (let i = 0; i < 5; i++) {
      const y = i * 52;
      g.fillStyle = `hsl(${28 + Math.random() * 10},${40 + Math.random() * 15}%,${30 + Math.random() * 12}%)`;
      g.fillRect(0, y, s, 52);
      g.strokeStyle = 'rgba(20,12,4,0.55)'; g.lineWidth = 2; g.strokeRect(0, y, s, 52);
      for (let j = 0; j < 14; j++) {
        g.strokeStyle = 'rgba(0,0,0,0.18)'; g.beginPath();
        g.moveTo(Math.random() * s, y + 4); g.lineTo(Math.random() * s, y + 46); g.stroke();
      }
    }
    g.strokeStyle = '#4a3a22'; g.lineWidth = 10; g.strokeRect(8, 8, s - 16, s - 16);
    g.fillStyle = 'rgba(30,24,12,0.85)';
    g.font = 'bold 44px monospace'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(label, s / 2, s / 2 + 2);
    g.fillStyle = 'rgba(255,255,255,0.14)';
    g.fillText(label, s / 2, s / 2);
  });
}

// Corrugated container with door lines + wear.
function containerTex(base, label) {
  return canvasTex(256, (g, s) => {
    g.fillStyle = base; g.fillRect(0, 0, s, s);
    for (let i = 0; i < 24; i++) {
      const shade = (i % 2 === 0) ? 0 : -14;
      g.fillStyle = `hsl(0,0%,${50 + shade + Math.random() * 6}%)`;
      g.fillRect(i * (s / 24), 0, s / 24 + 1, s);
    }
    for (let i = 0; i < 240; i++) {
      g.fillStyle = `rgba(0,0,0,${Math.random() * 0.28})`;
      g.fillRect(Math.random() * s, Math.random() * s, 3, 2);
    }
    g.fillStyle = 'rgba(120,60,30,0.25)';
    for (let i = 0; i < 6; i++) {
      g.beginPath(); g.arc(Math.random() * s, Math.random() * s, 6 + Math.random() * 14, 0, Math.PI * 2); g.fill();
    }
    g.strokeStyle = 'rgba(0,0,0,0.5)'; g.lineWidth = 4; g.strokeRect(14, 14, s - 28, s - 28);
    g.fillStyle = 'rgba(0,0,0,0.6)';
    g.font = 'bold 64px monospace'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(label, s / 2, s / 2 + 2);
  });
}

// Camouflage fabric (enemy uniforms).
const camoTex = canvasTex(256, (g, s) => {
  g.fillStyle = '#4a5232'; g.fillRect(0, 0, s, s);
  const blobs = ['#5c6b38', '#3a3f26', '#6a5a33', '#4a5232'];
  for (let i = 0; i < 90; i++) {
    g.fillStyle = blobs[(Math.random() * blobs.length) | 0];
    g.beginPath(); g.ellipse(Math.random() * s, Math.random() * s, 8 + Math.random() * 22, 6 + Math.random() * 16, Math.random() * 3, 0, Math.PI * 2); g.fill();
  }
  for (let i = 0; i < 500; i++) {
    g.fillStyle = `rgba(0,0,0,${Math.random() * 0.12})`;
    g.fillRect(Math.random() * s, Math.random() * s, 1.5, 1.5);
  }
});

// Radial muzzle-flash star (additive sprite).
const flashTex = (() => {
  const c = document.createElement('canvas'); c.width = c.height = 128;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(64, 64, 2, 64, 64, 62);
  grad.addColorStop(0, 'rgba(255,255,240,1)');
  grad.addColorStop(0.25, 'rgba(255,220,120,0.95)');
  grad.addColorStop(0.6, 'rgba(255,150,40,0.35)');
  grad.addColorStop(1, 'rgba(255,120,20,0)');
  g.fillStyle = grad; g.beginPath(); g.arc(64, 64, 62, 0, Math.PI * 2); g.fill();
  g.fillStyle = 'rgba(255,255,255,0.9)';
  for (let i = 0; i < 6; i++) {
    g.save(); g.translate(64, 64); g.rotate((i / 6) * Math.PI * 2);
    g.fillRect(58, -2, 8, 4); g.restore();
  }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
})();

// Bullet hole decal.
const holeTex = canvasTex(128, (g, s) => {
  g.clearRect(0, 0, s, s);
  const grad = g.createRadialGradient(s / 2, s / 2, 2, s / 2, s / 2, s / 2 - 4);
  grad.addColorStop(0, 'rgba(0,0,0,0.92)');
  grad.addColorStop(0.3, 'rgba(15,14,12,0.8)');
  grad.addColorStop(0.6, 'rgba(40,38,34,0.4)');
  grad.addColorStop(1, 'rgba(60,58,52,0)');
  g.fillStyle = grad; g.beginPath(); g.arc(s / 2, s / 2, s / 2 - 2, 0, Math.PI * 2); g.fill();
  for (let i = 0; i < 7; i++) {
    const a = Math.random() * Math.PI * 2, r = 10 + Math.random() * 40;
    g.strokeStyle = `rgba(0,0,0,${0.3 + Math.random() * 0.3})`; g.lineWidth = 1.5;
    g.beginPath(); g.moveTo(s / 2, s / 2);
    g.lineTo(s / 2 + Math.cos(a) * r, s / 2 + Math.sin(a) * r); g.stroke();
  }
});

export const world = {
  colliders: [],       // THREE.Box3[] for player/AI collision
  raycastMeshes: [],   // static meshes the bullet/LOS raycaster tests
  spawnPoints: [],
  startPos: new THREE.Vector3(0, 1.7, 30),
  groundLevel: 0,
  sun: null,
  flag: null,
  _skyMat: null,

  build() {
    const scene = engine.scene;
    this.colliders.length = 0;
    this.raycastMeshes.length = 0;

    // ---------- lighting ----------
    this.sun = new THREE.DirectionalLight(0xffd9a6, 3.2);
    this.sun.position.set(130, 190, 70);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    const sc = this.sun.shadow.camera;
    sc.left = -95; sc.right = 95; sc.top = 95; sc.bottom = -95;
    sc.near = 20; sc.far = 480;
    this.sun.shadow.bias = -0.0003;
    this.sun.shadow.normalBias = 0.02;
    scene.add(this.sun, this.sun.target);

    const hemi = new THREE.HemisphereLight(0xbdd2ff, 0x42382a, 0.75);
    scene.add(hemi);

    // Mood lights around the compound.
    const lamp1 = new THREE.PointLight(0xffb36b, 26, 34, 1.9); lamp1.position.set(-10, 4.2, 16); scene.add(lamp1);
    const lamp2 = new THREE.PointLight(0xffb36b, 26, 34, 1.9); lamp2.position.set(12, 4.2, 14); scene.add(lamp2);

    scene.fog = new THREE.FogExp2(0xd6c6a4, 0.0021);

    // ---------- sky dome ----------
    this._skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide, depthWrite: false, fog: false,
      uniforms: {
        uSunDir: { value: new THREE.Vector3(0.55, 0.62, 0.3).normalize() },
        uTime: { value: 0 },
      },
      vertexShader: /* glsl */ `
        varying vec3 vDir;
        void main() {
          vDir = normalize(position);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uSunDir; uniform float uTime;
        varying vec3 vDir;
        float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1,311.7)))*43758.5453123); }
        float noise(vec2 p){
          vec2 i=floor(p), f=fract(p);
          vec2 u=f*f*(3.0-2.0*f);
          return mix(mix(hash(i), hash(i+vec2(1.0,0.0)), u.x),
                     mix(hash(i+vec2(0.0,1.0)), hash(i+vec2(1.0,1.0)), u.x), u.y);
        }
        float fbm(vec2 p){ float v=0.0, a=0.5; for(int i=0;i<4;i++){ v+=a*noise(p); p*=2.03; a*=0.5; } return v; }
        void main(){
          vec3 d = normalize(vDir);
          float h = d.y;
          vec3 top = vec3(0.10, 0.24, 0.42);
          vec3 mid = vec3(0.55, 0.66, 0.72);
          vec3 bot = vec3(0.86, 0.76, 0.60);
          vec3 col = mix(bot, mid, smoothstep(-0.06, 0.22, h));
          col = mix(col, top, smoothstep(0.22, 0.62, h));
          float sun = max(dot(d, uSunDir), 0.0);
          col += vec3(1.0, 0.85, 0.62) * pow(sun, 700.0) * 2.2;
          col += vec3(1.0, 0.72, 0.45) * pow(sun, 9.0) * 0.32;
          col += vec3(1.0, 0.78, 0.55) * pow(sun, 2.6) * 0.16; // wide sun halo
          // Horizon-safe clouds: frequency collapses to haze near the vanishing point.
          float horizFade = min(abs(h) * 6.0, 1.0);
          vec2 cp = d.xz * 1.7 * horizFade;
          float cld = fbm(cp + vec2(uTime * 0.006, uTime * 0.003));
          float clouds = smoothstep(0.52, 0.85, cld) * smoothstep(-0.05, 0.35, h) * 0.85;
          col = mix(col, vec3(0.96, 0.95, 0.9), clouds * 0.6);
          col = mix(col, bot, smoothstep(0.0, 0.1, -h) * 0.8);
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    const sky = new THREE.Mesh(new THREE.SphereGeometry(900, 40, 26), this._skyMat);
    sky.frustumCulled = false;
    scene.add(sky);
    // Keep the sky sun disc exactly on the shadow-casting light (AFTER the
    // material exists — ordering matters).
    this._skyMat.uniforms.uSunDir.value.copy(this.sun.position).normalize();

    // ---------- terrain ----------
    const groundBump = canvasTex(128, (g, s) => {
      for (let i = 0; i < 2600; i++) {
        const v = 80 + Math.random() * 175;
        g.fillStyle = `rgb(${v | 0},${v | 0},${v | 0})`;
        g.fillRect(Math.random() * s, Math.random() * s, 2, 2);
      }
    });
    groundBump.repeat.set(240, 240);
    const tGeo = new THREE.PlaneGeometry(760, 760, 192, 192);
    tGeo.rotateX(-Math.PI / 2);
    const pos = tGeo.attributes.position;
    const colors = new Float32Array(pos.count * 3);
    const cSand = new THREE.Color(0x9a8a5f), cGrass = new THREE.Color(0x56643a), cDirt = new THREE.Color(0x6a5638), cRock = new THREE.Color(0x5a5146);
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), z = pos.getZ(i);
      const d = Math.hypot(x, z);
      const flat = smoothstep(150, 55, d);          // flatten play area
      const n = (fbm(x * 0.016 + 3.1, z * 0.016 + 8.7, 4) - 0.5) * 4 * (1 - flat);
      const berm = smoothstep(240, 330, d) * 26;    // perimeter berms
      pos.setY(i, n + berm);
      const detail = fbm(x * 0.05 + 1.7, z * 0.05 + 4.2, 3);
      const col = new THREE.Color().copy(cDirt);
      col.lerp(cSand, smoothstep(0.35, 0.65, detail) * (1 - flat * 0.6));
      col.lerp(cGrass, smoothstep(0.55, 0.8, detail) * flat * 0.5);
      col.lerp(cRock, smoothstep(0.62, 0.9, n * 0.5 + 0.5) * 0.55);
      const shade = 0.85 + fbm(x * 0.1 + 9.2, z * 0.1 + 2.4, 2) * 0.3;
      col.multiplyScalar(shade);
      colors[i * 3] = col.r; colors[i * 3 + 1] = col.g; colors[i * 3 + 2] = col.b;
    }
    tGeo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    tGeo.computeVertexNormals();
    const ground = new THREE.Mesh(tGeo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.96, metalness: 0, bumpMap: groundBump, bumpScale: 0.55 }));
    ground.receiveShadow = true;
    scene.add(ground);
    this.raycastMeshes.push(ground);

    // ---------- material + mesh helpers ----------
    const mat = (o) => new THREE.MeshStandardMaterial(o);
    const std = { roughness: 0.9, metalness: 0.05 };
    const addBox = (w, h, d, x, y, z, m, opts = {}) => {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m);
      mesh.position.set(x, y, z);
      if (opts.rotY) mesh.rotation.y = opts.rotY;
      mesh.castShadow = opts.cast !== false;
      mesh.receiveShadow = opts.receive !== false;
      if (opts.userData) Object.assign(mesh.userData, opts.userData);
      scene.add(mesh);
      if (opts.collide !== false) this.colliders.push(new THREE.Box3().setFromObject(mesh));
      if (opts.ray !== false) this.raycastMeshes.push(mesh);
      return mesh;
    };
    const addCyl = (rTop, rBot, h, x, y, z, m, opts = {}) => {
      const mesh = new THREE.Mesh(new THREE.CylinderGeometry(rTop, rBot, h, 16), m);
      mesh.position.set(x, y, z);
      mesh.castShadow = opts.cast !== false;
      mesh.receiveShadow = opts.receive !== false;
      if (opts.userData) Object.assign(mesh.userData, opts.userData);
      scene.add(mesh);
      if (opts.collide !== false) this.colliders.push(new THREE.Box3().setFromObject(mesh));
      if (opts.ray !== false) this.raycastMeshes.push(mesh);
      return mesh;
    };

    const concrete = mat({ map: concreteTex, roughness: 0.92, metalness: 0.04 });
    const concreteDark = mat({ map: concreteTex, roughness: 0.9, metalness: 0.05, color: 0x6e726b });
    const sandbag = mat({ map: sandbagTex, roughness: 1, metalness: 0 });
    const crateA = mat({ map: crateTex('AMMO'), roughness: 0.85, metalness: 0.02 });
    const crateB = mat({ map: crateTex('SUPPLY'), roughness: 0.85, metalness: 0.02, color: 0xbfae8e });
    const metalOlive = mat({ color: 0x4c5142, roughness: 0.55, metalness: 0.65 });
    const metalDark = mat({ color: 0x3a3d3a, roughness: 0.4, metalness: 0.8 });
    const rust = mat({ color: 0x8a5a34, roughness: 0.6, metalness: 0.5 });

    // ---------- compound ----------
    // Main bunker.
    addBox(13, 3.8, 9, -16, 1.9, -12, concrete, { receive: false });
    addBox(13.4, 0.4, 9.4, -16, 3.95, -12, concreteDark, { collide: false, ray: false });
    addBox(4.4, 1.1, 0.5, -16, 1.5, -7.45, concreteDark, { collide: false });   // firing slit
    addBox(13, 0.6, 9, -16, 3.4, -12, concreteDark, { collide: false });          // roof block

    // Sandbag walls south of bunker.
    for (let i = 0; i < 6; i++) {
      addBox(1.15, 0.55, 0.6, -22 + i * 1.35, 0.27, -6, sandbag);
      addBox(1.15, 0.55, 0.6, -22 + i * 1.35, 0.82, -6, sandbag);
    }
    for (let i = 0; i < 4; i++) {
      addBox(1.15, 0.55, 0.6, -8.6 + i * 1.35, 0.27, -19.4, sandbag);
      addBox(1.15, 0.55, 0.6, -8.6 + i * 1.35, 0.82, -19.4, sandbag);
    }

    // Shipping containers.
    const contA = mat({ map: containerTex('#6d6f55', 'FO'), roughness: 0.5, metalness: 0.6 });
    const contB = mat({ map: containerTex('#7a6a4e', 'NX'), roughness: 0.5, metalness: 0.6 });
    const contC = mat({ map: containerTex('#6e6e6e', '44'), roughness: 0.55, metalness: 0.6 });
    const container = (m, x, y, z, rotY = 0) => addBox(12, 3, 2.5, x, y + 1.5, z, m, { rotY });
    container(contA, 17, 0, -10);
    container(contB, 30, 0, -12, 0.12);
    container(contC, 17, 3.3, -10);                 // stacked
    addBox(12, 0.12, 2.5, 17, 3.05, -10, metalDark, { collide: false });

    // Watchtower NW.
    const leg = mat({ color: 0x5a5348, roughness: 0.7, metalness: 0.3 });
    const wood = mat({ color: 0x6b5438, roughness: 0.9, metalness: 0.02 });
    for (let i = 0; i < 4; i++) {
      const lx = i < 2 ? -32.4 : -27.6, lz = i % 2 === 0 ? 13.6 : 18.4;
      addBox(0.22, 7.6, 0.22, lx, 3.8, lz, metalOlive);
    }
    addBox(5, 0.18, 5, -30, 7.5, 16, wood, { collide: false });
    addBox(5.4, 0.14, 5.4, -30, 9.2, 16, wood, { collide: false, ray: false });
    addBox(0.8, 2.2, 0.8, -32.4, 0, 13.6, metalDark, { collide: false });

    // Jersey barriers along the road.
    const jersey = mat({ map: concreteTex, color: 0x7c8080, roughness: 0.9, metalness: 0.03 });
    for (let i = 0; i < 4; i++) {
      const b = addBox(2.2, 0.85, 0.75, -14 + i * 7.5, 0.42, 10, jersey);
      b.rotation.z = 0.14;
    }

    // Crates near spawn.
    addBox(1.3, 1.3, 1.3, 3.2, 0.65, 18, crateA, { rotY: 0.4 });
    addBox(1.3, 1.3, 1.3, -4.2, 0.65, 16.5, crateB, { rotY: -0.3 });
    addBox(1.3, 1.3, 1.3, -4.2, 2.05, 16.5, crateB, { collide: false });
    addBox(1.3, 1.3, 1.3, -0.5, 0.65, 13.4, crateA, { rotY: 0.9 });
    addBox(1.3, 1.3, 1.3, 6.4, 0.65, 9.6, crateA, { rotY: -0.7 });

    // Oil barrels (some explosive).
    const barrel = (x, z, explosive) => addCyl(0.42, 0.42, 1.1, x, 0.55, z,
      mat({ color: explosive ? 0x8a3a24 : 0x5c6b3a, roughness: 0.45, metalness: 0.7, map: undefined }), { userData: { explosive: !!explosive } });
    barrel(-12.4, -14.6, true);
    barrel(-11.2, -13.2, false);
    barrel(3.8, -8.4, true);
    barrel(5.0, -9.6, false);
    barrel(-26.4, -2.4, true);
    barrel(-27.6, -1.0, false);

    // Wrecked humvee.
    const humMat = mat({ color: 0x4d5142, roughness: 0.6, metalness: 0.45 });
    const humDark = mat({ color: 0x2c2e28, roughness: 0.7, metalness: 0.3 });
    const hum = new THREE.Group();
    const humBody = new THREE.Mesh(new THREE.BoxGeometry(4.4, 1.5, 2.1), humMat);
    humBody.position.y = 1.1; humBody.castShadow = true; humBody.receiveShadow = true;
    hum.add(humBody);
    const humHood = new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.5, 2.1), humMat);
    humHood.position.set(1.6, 1.9, 0); humHood.castShadow = true;
    hum.add(humHood);
    const humCabin = new THREE.Mesh(new THREE.BoxGeometry(2.0, 1.0, 1.9), humDark);
    humCabin.position.set(-0.4, 2.3, 0); humCabin.castShadow = true;
    hum.add(humCabin);
    for (let i = 0; i < 4; i++) {
      const w = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.42, 0.4, 14), humDark);
      w.rotation.x = Math.PI / 2;
      w.position.set(i < 2 ? -1.4 : 1.6, 0.42, i % 2 === 0 ? -1.0 : 1.0);
      hum.add(w);
    }
    hum.position.set(9.5, 0, -2);
    hum.rotation.y = -0.4;
    hum.rotation.z = 0.06;
    scene.add(hum);
    hum.traverse((o) => { if (o.isMesh) { this.raycastMeshes.push(o); } });
    this.colliders.push(new THREE.Box3().setFromObject(humBody).expandByVector(new THREE.Vector3(0.4, 0.4, 0.4)));

    // Lamp posts.
    const lampHead = mat({ color: 0x2c2f33, roughness: 0.5, metalness: 0.7 });
    for (const [lx, lz] of [[-10, 16], [12, 14]]) {
      addCyl(0.07, 0.07, 4.4, lx, 2.2, lz, metalDark);
      addBox(0.5, 0.12, 0.9, lx, 4.55, lz, lampHead, { ray: false });
      const bulb = new THREE.Mesh(new THREE.PlaneGeometry(0.42, 0.18),
        new THREE.MeshBasicMaterial({ color: 0xffd9a0, transparent: true, opacity: 0.9, side: THREE.DoubleSide }));
      bulb.position.set(lx, 4.52, lz);
      scene.add(bulb);
      this.raycastMeshes.push(bulb);
    }

    // Rocks around perimeter.
    const rockMat = mat({ color: 0x636057, roughness: 1, metalness: 0 });
    const rockPos = [[-60, -40], [-70, 30], [65, -55], [80, 20], [-35, 80], [40, 85]];
    for (const [rx, rz] of rockPos) {
      const r = new THREE.Mesh(new THREE.DodecahedronGeometry(1.6 + Math.random() * 2.2, 0), rockMat);
      r.position.set(rx, 0.4, rz);
      r.rotation.set(Math.random() * 3, Math.random() * 3, Math.random() * 3);
      r.scale.y = 0.7 + Math.random() * 0.5;
      r.castShadow = true; r.receiveShadow = true;
      scene.add(r);
      this.raycastMeshes.push(r);
      this.colliders.push(new THREE.Box3().setFromObject(r));
    }

    // Flag pole + waving flag.
    addCyl(0.05, 0.05, 7, 0, 3.5, -4, metalDark, { collide: false });
    const flagGeo = new THREE.PlaneGeometry(2.4, 1.2, 12, 6);
    const flagMat = new THREE.MeshStandardMaterial({ color: 0x2c4a7a, roughness: 0.8, metalness: 0.05, side: THREE.DoubleSide });
    this.flag = new THREE.Mesh(flagGeo, flagMat);
    this.flag.position.set(0.1, 7.2, -4);
    scene.add(this.flag);
    this.flag.userData.basePos = this.flag.position.clone();

    // ---------- spawn points (around the perimeter) ----------
    this.spawnPoints.length = 0;
    const angles = [0.25, 0.85, 1.45, 2.0, 2.6, 3.25, 3.9, 4.6, 5.3, 5.9];
    for (const a of angles) {
      this.spawnPoints.push(new THREE.Vector3(Math.cos(a) * (75 + Math.random() * 20), 0, Math.sin(a) * (75 + Math.random() * 20)));
    }
  },

  // Cheap circle-vs-Box3 horizontal pushout (shared by player & AI).
  resolve(pos, radius) {
    for (const b of this.colliders) {
      if (pos.y + 0.25 < b.min.y || pos.y + 1.9 < b.min.y || pos.y + 1.9 > b.max.y) {
        if (pos.y + 0.25 > b.max.y) continue;
        if (pos.y + 1.9 < b.min.y) continue;
      }
      const cx = Math.max(b.min.x, Math.min(pos.x, b.max.x));
      const cz = Math.max(b.min.z, Math.min(pos.z, b.max.z));
      const dx = pos.x - cx, dz = pos.z - cz;
      const d2 = dx * dx + dz * dz;
      if (d2 < radius * radius) {
        const d = Math.sqrt(d2) || 0.0001;
        pos.x += (dx / d) * (radius - d);
        pos.z += (dz / d) * (radius - d);
      }
    }
  },

  removeCollider(mesh) {
    const idx = this.colliders.findIndex((b) => {
      const c = new THREE.Box3().setFromObject(mesh);
      return b.min.distanceToSquared(c.min) < 0.01 && b.max.distanceToSquared(c.max) < 0.01;
    });
    if (idx >= 0) this.colliders.splice(idx, 1);
  },

  update(dt, t) {
    if (this._skyMat) this._skyMat.uniforms.uTime.value = t;
    // Flag wave.
    if (this.flag) {
      const p = this.flag.geometry.attributes.position;
      for (let i = 0; i < p.count; i++) {
        const x = p.getX(i), z = p.getZ(i);
        const y = Math.sin(x * 5.5 + t * 3.2) * 0.05 * (1 - (x + 1.2) / 2.4) + Math.sin(z * 4 + t * 4.5) * 0.025;
        p.setY(i, y);
      }
      p.needsUpdate = true;
      this.flag.geometry.computeVertexNormals();
    }
    // Keep shadow quality in sync with the quality preset.
    if (this.sun && this.sun.shadow.mapSize.x !== engine.shadowSize) {
      this.sun.shadow.mapSize.set(engine.shadowSize, engine.shadowSize);
      this.sun.shadow.map?.dispose();
      this.sun.shadow.map = null;
    }
  },
};
