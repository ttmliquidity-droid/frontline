import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';

// ---------------------------------------------------------------------------
// ENGINE — renderer, scene, camera, and the full cinematic post chain.
// Order (AAA convention): HDR scene → bloom → color grade (saturation, LUT-ish
// lift, vignette, chromatic aberration, film grain, damage tint) → OutputPass
// (ACES tone mapping + sRGB conversion) — OutputPass is always LAST.
// ---------------------------------------------------------------------------

const QUALITY_PRESETS = {
  Ultra:  { label: 'Ultra',  pixelRatio: Math.min(window.devicePixelRatio || 1, 2), shadow: 4096, bloom: 1.0, aa: true },
  High:   { label: 'High',   pixelRatio: 1.75, shadow: 2048, bloom: 0.85, aa: true },
  Medium: { label: 'Medium', pixelRatio: 1.25, shadow: 1024, bloom: 0.7, aa: true },
  Low:    { label: 'Low',    pixelRatio: 1.0, shadow: 512, bloom: 0.0, aa: false },
};

export const engine = {
  renderer: null,
  scene: null,
  camera: null,
  composer: null,
  clock: new THREE.Clock(),
  bloomPass: null,
  gradePass: null,
  qualityName: 'Ultra',

  init() {
    const canvas = document.getElementById('game');

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: 'high-performance',
      stencil: false,
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x0b0e13);

    this.camera = new THREE.PerspectiveCamera(75, window.innerWidth / window.innerHeight, 0.08, 1600);
    this.camera.rotation.order = 'YXZ';

    // Soft shadow mapping.
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    // Image-based lighting built from a synthetic outdoor sky that matches the
    // scene's sun — so metals read as battlefield materials, not studio props.
    this._buildSkyEnvironment();

    // ---- Post-processing chain (AAA order) ----
    // HDR scene → bloom → ACES tone map + sRGB (OutputPass) → final grade
    // (saturation, vignette, chromatic aberration, film grain, damage tint) so
    // the filmic layer is applied in display space, where it belongs.
    this.composer = new EffectComposer(this.renderer);
    this.composer.addPass(new RenderPass(this.scene, this.camera));

    this.bloomPass = new UnrealBloomPass(
      new THREE.Vector2(window.innerWidth / 4, window.innerHeight / 4),
      0.7, 0.6, 0.82
    );
    this.composer.addPass(this.bloomPass);

    this.composer.addPass(new OutputPass());

    this.gradePass = new ShaderPass(this.gradeShader());
    this.composer.addPass(this.gradePass);

    // MSAA on the composer's intermediate targets (WebGL2) — otherwise the
    // EffectComposer path silently disables anti-aliasing entirely.
    this.composer.renderTarget1.samples = 4;
    this.composer.renderTarget2.samples = 4;

    window.addEventListener('resize', () => this.setSize());
    this.setQuality('Ultra');
  },

  gradeShader() {
    return {
      uniforms: {
        tDiffuse: { value: null },
        uTime: { value: 0 },
        uVignette: { value: 1.0 },
        uGrain: { value: 0.055 },
        uChroma: { value: 0.0018 },
        uHealth: { value: 0.0 },
      },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform sampler2D tDiffuse;
        uniform float uTime, uVignette, uGrain, uChroma, uHealth;
        varying vec2 vUv;

        float hash(vec2 p) {
          return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
        }

        void main() {
          vec2 dir = vUv - 0.5;
          vec2 off = dir * uChroma;

          // Lens chromatic aberration (radial split of R/B channels).
          float r = texture2D(tDiffuse, vUv + off).r;
          float g = texture2D(tDiffuse, vUv).g;
          float b = texture2D(tDiffuse, vUv - off).b;
          vec3 col = vec3(r, g, b);

          // Saturation lift — CoD-style punchy midtones.
          float l = dot(col, vec3(0.299, 0.587, 0.114));
          col = mix(vec3(l), col, 1.08);

          // Vignette — keeps the eye on the crosshair.
          float d = length(dir * vec2(1.0, 1.4));
          col *= 1.0 - smoothstep(0.5, 1.0, d) * (0.42 + 0.48 * uVignette);

          // Damage tint — pulsing red edges when low health.
          float pulse = 0.6 + 0.4 * sin(uTime * 7.0);
          col = mix(col, vec3(0.85, 0.04, 0.02), uHealth * pulse * (0.45 + 0.55 * d));

          // Cinematic film grain.
          col += (hash(vUv * vec2(1920.0, 1080.0) + fract(uTime) * 917.0) - 0.5) * uGrain * (0.35 + 0.65 * d);

          // Shadow lift — avoid crushed blacks.
          col = col * 0.985 + 0.012;
          gl_FragColor = vec4(max(col, 0.0), 1.0);
        }
      `,
    };
  },

  _buildSkyEnvironment() {
    // Render a small procedural sky (gradient + sun) into a PMREM cubemap.
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    const envScene = new THREE.Scene();
    const sunDir = new THREE.Vector3(130, 190, 70).normalize();
    const dome = new THREE.Mesh(
      new THREE.SphereGeometry(40, 24, 16),
      new THREE.ShaderMaterial({
        side: THREE.BackSide,
        uniforms: {
          uSunDir: { value: sunDir },
          uTop: { value: new THREE.Color(0x1a3f6b) },
          uMid: { value: new THREE.Color(0x8fa4b4) },
          uHor: { value: new THREE.Color(0xd8c8a4) },
          uGround: { value: new THREE.Color(0x4a4234) },
        },
        vertexShader: /* glsl */ `
          varying vec3 vD;
          void main() { vD = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
        `,
        fragmentShader: /* glsl */ `
          uniform vec3 uSunDir, uTop, uMid, uHor, uGround;
          varying vec3 vD;
          void main() {
            float h = vD.y;
            vec3 col = mix(uHor, uMid, smoothstep(-0.05, 0.3, h));
            col = mix(col, uTop, smoothstep(0.3, 0.75, h));
            col = mix(col, uGround, smoothstep(-0.2, -0.05, -h));
            float s = max(dot(vD, uSunDir), 0.0);
            col += vec3(1.0, 0.86, 0.62) * pow(s, 90.0) * 1.9;
            col += vec3(1.0, 0.8, 0.55) * pow(s, 5.0) * 0.28;
            gl_FragColor = vec4(col, 1.0);
          }
        `,
      })
    );
    envScene.add(dome);
    const rt = pmrem.fromScene(envScene, 0.08);
    this.scene.environment = rt.texture;
    pmrem.dispose();
    dome.geometry.dispose();
    dome.material.dispose();
  },

  setSize() {
    const w = window.innerWidth, h = window.innerHeight;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
    this.composer.setSize(w, h);
  },

  setQuality(name) {
    if (!QUALITY_PRESETS[name]) return;
    this.qualityName = name;
    const q = QUALITY_PRESETS[name];
    this.renderer.setPixelRatio(q.pixelRatio);
    this.bloomPass.enabled = q.bloom > 0;
    if (this.bloomPass.enabled) this.bloomPass.strength = q.bloom;
    // Shadow resolution is tuned by world.js via this hook.
    this.shadowSize = q.shadow;
    this.setSize();
  },

  // Per-frame uniform updates (damage tint decays to zero).
  update(dt) {
    if (!this.gradePass) return;
    this.gradePass.uniforms.uTime.value += dt;
    const h = this.gradePass.uniforms.uHealth.value;
    this.gradePass.uniforms.uHealth.value = h > 0 ? Math.max(0, h - dt * 0.9) : 0;
  },

  flashHealth(amount) {
    this.gradePass.uniforms.uHealth.value = Math.min(1, this.gradePass.uniforms.uHealth.value + amount);
  },
};
