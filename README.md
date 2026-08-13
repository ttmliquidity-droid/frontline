<div align="center">

# 🎯 FRONTLINE OPS — Tactical FPS

[![Three.js](https://img.shields.io/badge/Three.js-000000?style=for-the-badge&logo=threedotjs&logoColor=white)](https://threejs.org)
[![WebGL2](https://img.shields.io/badge/WebGL2-990000?style=for-the-badge&logo=webgl&logoColor=white)](https://get.webgl.org/webgl2/)
[![WebAudio](https://img.shields.io/badge/WebAudio-FF6B6B?style=for-the-badge&logo=webcomponentsdotorg&logoColor=white)](https://developer.mozilla.org/en-US/docs/Web/API/Web_Audio_API)
[![Zero Assets](https://img.shields.io/badge/Assets-Zero-00c6ff?style=for-the-badge)]()
[![No Dependencies](https://img.shields.io/badge/dependencies-zero-8a2be2?style=for-the-badge)]()

</div>

A browser-based first-person shooter built to showcase the AAA *technique stack*
inside Three.js: PBR materials with image-based lighting, soft shadow mapping,
HDR bloom + cinematic color grading (vignette, chromatic aberration, film
grain, damage tint), a procedural atmospheric sky, fog, procedurally generated
weapons with full gun-feel (sway, two-layer recoil, ADS zoom, shell casings,
tracers, muzzle flash), synthesized audio (zero asset files), enemy AI with
patrol/engage/alert behavior, explosive barrels, and a complete CoD-style HUD
(crosshair spread, hitmarkers, damage indicators, compass, kill feed, waves).

## Run it

```bash
node serve.js
# → http://localhost:8000
```

No dependencies, no build step. Requires a recent browser (WebGL2).
The Three.js library is loaded from a CDN via import map.

> ES modules need a real HTTP server — opening `index.html` via `file://` will
> be blocked by CORS.

## Controls

| Action        | Key      |
|---------------|----------|
| Move          | W A S D  |
| Sprint        | SHIFT    |
| Crouch        | C        |
| Jump          | SPACE    |
| Fire          | LMB      |
| Aim Down Sights | RMB    |
| Reload        | R        |
| Pause         | ESC      |
| Mute          | M        |

## Structure

```
frontline/
  index.html     — shell, HUD DOM, CSS, import map
  serve.js       — dependency-free static server
  src/
    main.js      — game director: states, waves, scoring, loop
    engine.js    — renderer, PBR env, shadows, post-processing chain
    world.js     — procedural terrain/sky/compound, textures, colliders
    player.js    — FPS controller, collision, health, shake
    weapons.js   — procedural rifle, gun feel, hitscan combat
    enemies.js   — AI soldiers, LOS, bursts, damage
    effects.js   — particles, tracers, decals, casings, explosions
    audio.js     — 100% synthesized WebAudio sound
    hud.js       — CoD-style interface
    input.js     — pointer lock + input state
```

## Quality

Ultra / High / Medium / Low presets are available from the pause menu and
main menu (resolution scale, shadow resolution, bloom).
