// Centralized input: keyboard state, pointer-lock mouse deltas, firing buttons.
const keys = new Set();
let locked = false;
let dx = 0, dy = 0;
let dom = null;

export const input = {
  get keys() { return keys; },
  get locked() { return locked; },
  get dx() { return dx; },
  get dy() { return dy; },

  // Returns accumulated mouse delta and resets it.
  consume() {
    const v = [dx, dy];
    dx = 0; dy = 0;
    return v;
  },

  init(element) {
    dom = element;

    document.addEventListener('keydown', (e) => {
      if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Tab'].includes(e.code)) {
        e.preventDefault();
      }
      keys.add(e.code);
    });
    document.addEventListener('keyup', (e) => keys.delete(e.code));

    document.addEventListener('mousemove', (e) => {
      if (!locked) return;
      dx += e.movementX;
      dy += e.movementY;
    });

    document.addEventListener('pointerlockchange', () => {
      locked = document.pointerLockElement === dom;
    });

    document.addEventListener('mousedown', (e) => {
      if (!locked) return;
      keys.add(e.button === 0 ? 'Mouse0' : e.button === 2 ? 'Mouse2' : 'Mouse1');
    });
    document.addEventListener('mouseup', () => {
      keys.delete('Mouse0');
      keys.delete('Mouse1');
      keys.delete('Mouse2');
    });
    document.addEventListener('contextmenu', (e) => e.preventDefault());

    dom.addEventListener('mousedown', (e) => {
      if (!locked) { dom.requestPointerLock(); }
    });
  },

  requestLock() { if (dom) dom.requestPointerLock(); },
  unlock() { if (document.pointerLockElement) document.exitPointerLock(); },
};
