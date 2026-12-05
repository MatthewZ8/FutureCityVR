/*
 * components.js
 *
 * Small reusable A-Frame components and UI builders. Nothing here knows about
 * locations or eras; app.js wires it all together.
 */
(function (global) {
  'use strict';

  const FC = (global.FutureCity = global.FutureCity || {});

  // Turn an entity to face the viewer (stays upright by default).
  AFRAME.registerComponent('face-camera', {
    schema: { upright: { default: true } },
    init() {
      this.target = new THREE.Vector3();
      this.self = new THREE.Vector3();
    },
    tick() {
      const cam = this.el.sceneEl.camera;
      if (!cam) return;
      cam.getWorldPosition(this.target);
      this.el.object3D.getWorldPosition(this.self);
      if (this.data.upright) this.target.y = this.self.y;
      this.el.object3D.lookAt(this.target);
    }
  });

  // ---------------------------------------------------------------------------
  // grab-look: desktop / touch looking that feels like Google Street View.
  // You grab the photo: the spot under the cursor stays under the cursor while
  // you drag, and the mouse wheel zooms. Put it on the camera next to
  // look-controls (with that component's own mouse and touch turned off).
  // The headset is unaffected.
  // ---------------------------------------------------------------------------

  const MAX_PITCH = 85 * Math.PI / 180;

  AFRAME.registerComponent('grab-look', {
    schema: {
      minFov: { default: 30 },
      maxFov: { default: 90 }
    },

    init() {
      this.drag = null;
      this.onDown = this.onDown.bind(this);
      this.onMove = this.onMove.bind(this);
      this.onUp = this.onUp.bind(this);
      this.onWheel = this.onWheel.bind(this);
      const scene = this.el.sceneEl;
      const attach = () => {
        const c = (this.canvas = scene.canvas);
        c.style.cursor = 'grab';
        c.style.touchAction = 'none';
        c.addEventListener('pointerdown', this.onDown);
        c.addEventListener('wheel', this.onWheel, { passive: false });
        window.addEventListener('pointermove', this.onMove);
        window.addEventListener('pointerup', this.onUp);
        window.addEventListener('pointercancel', this.onUp);
      };
      if (scene.canvas) attach();
      else scene.addEventListener('render-target-loaded', attach, { once: true });
    },

    remove() {
      if (!this.canvas) return;
      this.canvas.removeEventListener('pointerdown', this.onDown);
      this.canvas.removeEventListener('wheel', this.onWheel);
      window.removeEventListener('pointermove', this.onMove);
      window.removeEventListener('pointerup', this.onUp);
      window.removeEventListener('pointercancel', this.onUp);
    },

    active() {
      return !this.el.sceneEl.is('vr-mode');
    },

    onDown(evt) {
      if (!this.active() || (evt.pointerType === 'mouse' && evt.button !== 0)) return;
      this.drag = { id: evt.pointerId, x: evt.clientX, y: evt.clientY, moved: 0 };
      this.canvas.style.cursor = 'grabbing';
    },

    onMove(evt) {
      const d = this.drag;
      if (!d || evt.pointerId !== d.id) return;
      const dx = evt.clientX - d.x;
      const dy = evt.clientY - d.y;
      d.x = evt.clientX;
      d.y = evt.clientY;
      d.moved += Math.abs(dx) + Math.abs(dy);
      const look = this.el.components['look-controls'];
      const cam = this.el.getObject3D('camera');
      if (!look || !cam) return;
      // Radians per screen pixel at the current zoom, so the photo moves with the cursor.
      const k = (cam.fov * Math.PI / 180) / Math.max(1, this.canvas.clientHeight);
      look.yawObject.rotation.y += dx * k;
      look.pitchObject.rotation.x = Math.max(-MAX_PITCH, Math.min(MAX_PITCH, look.pitchObject.rotation.x + dy * k));
    },

    onUp(evt) {
      const d = this.drag;
      if (!d || evt.pointerId !== d.id) return;
      this.drag = null;
      this.canvas.style.cursor = 'grab';
      // Remember the drag so the click that ends it doesn't open a marker.
      FC.lastDrag = { moved: d.moved, at: performance.now() };
    },

    onWheel(evt) {
      if (!this.active()) return;
      evt.preventDefault();
      const cam = this.el.getObject3D('camera');
      if (!cam) return;
      cam.fov = Math.max(this.data.minFov, Math.min(this.data.maxFov, cam.fov * Math.exp(evt.deltaY * 0.001)));
      cam.updateProjectionMatrix();
    }
  });

  // True right after a drag, so it isn't also treated as a click.
  FC.justDragged = function () {
    const d = FC.lastDrag;
    return !!d && d.moved > 6 && performance.now() - d.at < 400;
  };

  // ---------------------------------------------------------------------------
  // mono-text: text drawn with the Roboto Mono web font onto a canvas texture.
  // Same option names as A-Frame's built-in `text` (value, width, wrapCount,
  // align, anchor, baseline, color) plus `weight`. Any character the browser
  // can draw works, unlike the built-in VR fonts.
  // ---------------------------------------------------------------------------

  const FONT_FAMILY = '"Roboto Mono", ui-monospace, Menlo, Consolas, monospace';
  const MONO_ADVANCE = 0.6; // width of one Roboto Mono character, in em
  const PX_PER_EM = 72;     // texture resolution
  const MAX_CANVAS = 2048;

  // Word-wrap to at most maxChars per line (monospace, so counting is exact).
  function wrapLines(value, maxChars) {
    const lines = [];
    String(value).split('\n').forEach((para) => {
      let line = '';
      para.split(/(\s+)/).forEach((tok) => {
        if (!tok) return;
        if (/^\s+$/.test(tok)) {
          if (line) line += tok;
          return;
        }
        while (tok.length > maxChars) {
          if (line.trim()) lines.push(line.trimEnd());
          line = '';
          lines.push(tok.slice(0, maxChars));
          tok = tok.slice(maxChars);
        }
        if ((line + tok).length > maxChars && line.trim()) {
          lines.push(line.trimEnd());
          line = tok;
        } else {
          line += tok;
        }
      });
      lines.push(line.trimEnd());
    });
    return lines;
  }

  AFRAME.registerComponent('mono-text', {
    schema: {
      value: { type: 'string', default: '' },
      width: { default: 1 },
      wrapCount: { default: 40 },
      align: { default: 'center' },     // left | center | right (inside the block)
      anchor: { default: 'center' },    // left | center | right (block vs. entity position)
      baseline: { default: 'center' },  // top | center | bottom
      color: { type: 'color', default: '#ffffff' },
      weight: { default: '400' },
      lineHeight: { default: 1.3 }
    },

    init() {
      this.canvas = document.createElement('canvas');
      this.geometry = new THREE.PlaneGeometry(1, 1);
      this.material = new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false });
      this.mesh = new THREE.Mesh(this.geometry, this.material);
      // Draw after the (also transparent) panels behind it, so it never ends up underneath.
      this.mesh.renderOrder = 1;
      this.el.setObject3D('mono-text', this.mesh);
    },

    update() {
      this.draw();
    },

    remove() {
      this.el.removeObject3D('mono-text');
      if (this.texture) this.texture.dispose();
      this.material.dispose();
      this.geometry.dispose();
    },

    draw() {
      const d = this.data;
      const value = d.value == null ? '' : String(d.value);
      if (!value.trim()) {
        this.mesh.visible = false;
        this.height = 0;
        return;
      }
      this.mesh.visible = true;

      const wrap = Math.max(1, Math.round(d.wrapCount));
      const lines = wrapLines(value, wrap);
      const em = d.width / wrap / MONO_ADVANCE;                 // metres
      const ppm = Math.min(PX_PER_EM / em, MAX_CANVAS / d.width); // pixels per metre
      const fontPx = em * ppm;
      const lineH = fontPx * d.lineHeight;
      const pad = Math.ceil(fontPx * 0.2);
      const w = Math.max(2, Math.ceil(d.width * ppm));
      const h = Math.max(2, Math.ceil(lines.length * lineH + pad * 2));

      const c = this.canvas;
      c.width = w;  // resizing also clears the canvas
      c.height = h;
      const ctx = c.getContext('2d');
      ctx.font = d.weight + ' ' + fontPx.toFixed(1) + 'px ' + FONT_FAMILY;
      ctx.fillStyle = d.color;
      ctx.textBaseline = 'middle';
      ctx.textAlign = d.align;
      const x = d.align === 'left' ? 0 : d.align === 'right' ? w : w / 2;
      lines.forEach((line, i) => ctx.fillText(line, x, pad + (i + 0.5) * lineH));

      // A canvas that changed size needs a fresh texture.
      if (this.texture) this.texture.dispose();
      this.texture = new THREE.CanvasTexture(c);
      this.texture.colorSpace = THREE.SRGBColorSpace;
      this.texture.anisotropy = 4;
      this.material.map = this.texture;
      this.material.needsUpdate = true;

      const hm = h / ppm;
      this.height = hm; // metres; UI.column uses it to stack blocks
      this.mesh.scale.set(d.width, hm, 1);
      this.mesh.position.set(
        d.anchor === 'left' ? d.width / 2 : d.anchor === 'right' ? -d.width / 2 : 0,
        d.baseline === 'top' ? -hm / 2 : d.baseline === 'bottom' ? hm / 2 : 0,
        0.004
      );
    }
  });

  // Wait (up to a few seconds) for the web font, so text isn't drawn in a fallback.
  FC.fontsReady = function () {
    if (!document.fonts || !document.fonts.load) return Promise.resolve();
    const loads = Promise.all([
      document.fonts.load('400 32px "Roboto Mono"'),
      document.fonts.load('700 32px "Roboto Mono"')
    ]);
    return Promise.race([loads, new Promise((r) => setTimeout(r, 4000))]).catch(() => {});
  };

  // ---------------------------------------------------------------------------
  // UI builders
  // ---------------------------------------------------------------------------

  // Marks an entity as something the lasers / mouse can click. Groups are
  // switched on and off with setGroupActive so hidden things can't be clicked.
  function interactive(el) {
    el.setAttribute('data-interactive', '');
    el.classList.add('clickable');
    return el;
  }

  // An invisible plane that receives pointer events for a whole widget, so
  // the text and shapes inside it don't fight over hover/click.
  //   opts: width, height, position, onClick, onEnter, onLeave, hoverScale
  function hitArea(parent, opts) {
    const el = entity(parent, {
      position: opts.position || '0 0 0.02',
      geometry: { primitive: 'plane', width: opts.width, height: opts.height },
      material: { visible: false }
    });
    interactive(el);
    const target = parent.object3D;
    const base = target.scale.clone();
    const scale = opts.hoverScale === undefined ? 1.08 : opts.hoverScale;
    el.addEventListener('mouseenter', () => {
      target.scale.copy(base).multiplyScalar(scale);
      if (opts.onEnter) opts.onEnter();
    });
    el.addEventListener('mouseleave', () => {
      target.scale.copy(base);
      if (opts.onLeave) opts.onLeave();
    });
    if (opts.onClick) {
      el.addEventListener('click', (evt) => {
        evt.stopPropagation();
        if (FC.justDragged()) return; // that was the end of a look-around drag
        opts.onClick(evt);
      });
    }
    return el;
  }

  function setGroupActive(group, active) {
    group.object3D.visible = active;
    group.querySelectorAll('[data-interactive]').forEach((el) => el.classList.toggle('clickable', active));
    if (group.hasAttribute('data-interactive')) group.classList.toggle('clickable', active);
  }

  function entity(parent, attrs) {
    const el = document.createElement('a-entity');
    Object.keys(attrs || {}).forEach((k) => el.setAttribute(k, attrs[k]));
    if (parent) parent.appendChild(el);
    return el;
  }

  // Text with a fixed character size (metres) so labels look consistent.
  function text(parent, value, opts) {
    opts = opts || {};
    const width = opts.width || 1;
    const charSize = opts.charSize || 0.03;
    return entity(parent, {
      position: opts.position || '0 0 0',
      'mono-text': {
        value: value,
        width: width,
        wrapCount: Math.max(4, Math.round(width / charSize)),
        align: opts.align || 'center',
        anchor: opts.anchor || 'center',
        baseline: opts.baseline || 'center',
        color: opts.color || '#ffffff',
        weight: opts.weight || '400'
      }
    });
  }

  function panel(parent, opts) {
    return entity(parent, {
      position: opts.position || '0 0 0',
      geometry: { primitive: 'plane', width: opts.width, height: opts.height },
      material: { color: opts.color || '#0b1820', shader: 'flat', transparent: true, opacity: opts.opacity === undefined ? 0.9 : opts.opacity }
    });
  }

  function button(parent, opts) {
    const el = panel(parent, { position: opts.position, width: opts.width, height: opts.height || 0.12, color: opts.color || '#1f3a4a', opacity: 0.96 });
    const label = text(el, opts.label, { width: opts.width, charSize: opts.charSize || 0.028, color: opts.textColor || '#ffffff', weight: '700' });
    hitArea(el, { width: opts.width, height: opts.height || 0.12, onClick: opts.onClick });
    el.setLabel = (value) => label.setAttribute('mono-text', 'value', value);
    el.setColor = (color) => el.setAttribute('material', 'color', color);
    return el;
  }

  // Height (metres) a mono-text entity takes up right now; 0 when it is empty.
  function textHeight(el) {
    const c = el.components && el.components['mono-text'];
    if (c) return c.height || 0;
    const v = el.getAttribute('mono-text');
    return v && v.value ? 0.05 : 0; // not initialised yet: rough guess
  }

  // Stacks blocks top to bottom so long text pushes the rest down instead of
  // overlapping it, then sizes the panel (and its hit area) to fit.
  //   blocks: [{ el, gap, height }]. Text needs baseline: 'top' and no height
  //           (it measures itself); give other blocks (button rows, bars) a height
  //           and they are positioned by their centre. Empty text is skipped.
  //   opts:   padTop, padBottom, minHeight, panels: [els resized to fit],
  //           hit: hit-area el. The column is centred on the parent's origin.
  // Returns the total height.
  function column(blocks, opts) {
    opts = opts || {};
    const sizes = blocks.map((b) => (b.height !== undefined ? b.height : textHeight(b.el)));
    let total = (opts.padTop || 0) + (opts.padBottom || 0);
    blocks.forEach((b, i) => { if (sizes[i]) total += sizes[i] + (b.gap || 0); });
    total = Math.max(total, opts.minHeight || 0);

    let y = total / 2 - (opts.padTop || 0);
    blocks.forEach((b, i) => {
      const h = sizes[i];
      if (!h) return;
      y -= b.gap || 0;
      b.el.object3D.position.y = b.height !== undefined ? y - h / 2 : y;
      y -= h;
    });
    (opts.panels || []).forEach((p) => {
      p.setAttribute('geometry', 'height', total);
      p.object3D.position.y = 0;
    });
    if (opts.hit) opts.hit.setAttribute('geometry', 'height', total);
    return total;
  }

  FC.UI = { entity, text, panel, button, hitArea, interactive, setGroupActive, column, textHeight };
})(window);
