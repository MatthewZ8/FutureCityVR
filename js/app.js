/*
 * app.js
 *
 * The FutureCity experience:
 *   map (hub) -> location in today's city -> "See 2040" -> hotspots with facts
 *
 * Everything about the places lives in data/locations.json; this file only
 * contains behaviour. Attach with <a-scene futurecity="config: data/locations.json">.
 *
 * Controls
 *   Quest:   point + trigger = select, A/X = toggle 2040, B/Y = back to map,
 *            thumbstick left/right = previous/next place, grip = show/hide menu
 *   Desktop: drag to look, click, Space = toggle, M = map, arrows = prev/next,
 *            G = show/hide menu, 1-9 = open a place from the map
 *   Add ?debug to the URL and click the panorama to read yaw/pitch for hotspots.
 */
(function (global) {
  'use strict';

  const FC = (global.FutureCity = global.FutureCity || {});
  const UI = FC.UI;

  const HOTSPOT_DISTANCE = 6;   // metres from the viewer
  const FADE_MS = 1400;         // now <-> 2040 cross-fade
  const ERAS = ['now', 'future'];

  const CATEGORIES = {
    issue:     { color: '#ff6b5c', label: 'Today' },
    transport: { color: '#3fa7ff', label: 'Transport' },
    energy:    { color: '#ffc83d', label: 'Clean energy' },
    nature:    { color: '#4cd47a', label: 'Nature' },
    water:     { color: '#38d5d0', label: 'Water' },
    housing:   { color: '#ff9a5c', label: 'Housing' },
    people:    { color: '#c792ff', label: 'Public space' },
    info:      { color: '#ffffff', label: 'Info' }
  };
  FC.CATEGORIES = CATEGORIES;

  const ERA_STYLE = {
    now:    { color: '#ffb27a', button: '#2a7d4f' },
    future: { color: '#5cf0a0', button: '#4a5560' }
  };

  // ---------------------------------------------------------------------------
  // Config
  // ---------------------------------------------------------------------------

  async function loadConfig(url) {
    if (location.protocol === 'file:') {
      throw new Error('Open this page through a web server, not as a file. See README.md (run serve.ps1).');
    }
    const res = await fetch(url, { cache: 'no-cache' });
    if (!res.ok) throw new Error('Could not load ' + url + ' (' + res.status + ')');
    let cfg;
    try {
      cfg = await res.json();
    } catch (e) {
      throw new Error(url + ' is not valid JSON: ' + e.message);
    }
    return validateConfig(cfg);
  }

  function validateConfig(cfg) {
    if (!Array.isArray(cfg.locations) || cfg.locations.length === 0) {
      throw new Error('locations.json needs a non-empty "locations" list.');
    }
    const ids = new Set();
    cfg.locations.forEach((loc, i) => {
      const where = 'locations[' + i + ']';
      if (!loc.id || !/^[a-z0-9-]+$/.test(loc.id)) throw new Error(where + ' needs an "id" made of lowercase letters, digits and dashes.');
      if (ids.has(loc.id)) throw new Error('Duplicate location id "' + loc.id + '".');
      ids.add(loc.id);
      if (!loc.name) throw new Error(where + ' needs a "name".');
      loc.now = loc.now || {};
      loc.future = loc.future || {};
      loc.startYaw = Number(loc.startYaw) || 0;
      // Degrees from straight down to cover with a disc (hides a tripod or camera mount).
      loc.nadirPatch = Math.min(80, Math.max(0, Number(loc.nadirPatch) || 0));
      loc.credit = loc.credit || {};
      loc.hotspots = (loc.hotspots || []).map((h, k) => {
        if (!['now', 'future', 'both'].includes(h.era || 'both')) {
          console.warn('[FutureCity] ' + loc.id + ' hotspot ' + k + ': era should be now, future or both.');
        }
        if (h.category && !CATEGORIES[h.category]) {
          console.warn('[FutureCity] ' + loc.id + ' hotspot ' + k + ': unknown category "' + h.category + '".');
        }
        return Object.assign({ era: 'both', category: 'info', yaw: 0, pitch: 0, text: '', stat: '' }, h);
      });
    });
    cfg.years = { now: cfg.nowYear || 2026, future: cfg.futureYear || 2040 };
    return cfg;
  }

  // ---------------------------------------------------------------------------
  // Geometry helpers
  // ---------------------------------------------------------------------------

  const DEG = Math.PI / 180;

  // yaw: degrees, + = right; pitch: degrees, + = up. Viewer looks down -z.
  function directionFromYawPitch(yaw, pitch, distance) {
    const cp = Math.cos(pitch * DEG);
    return new THREE.Vector3(
      distance * cp * Math.sin(yaw * DEG),
      distance * Math.sin(pitch * DEG),
      -distance * cp * Math.cos(yaw * DEG)
    );
  }

  // Attribution line for the photo on screen (CC licences require it).
  function creditLine(loc, era) {
    const photo = loc.credit.photo;
    if (!photo) return '';
    return era === 'future'
      ? 'AI concept based on a photo by ' + photo + ' - not an official rendering'
      : 'Photo: ' + photo;
  }

  // Give the page a moment to repaint the loading text between heavy steps.
  function nextFrame() {
    return new Promise((resolve) => setTimeout(resolve, 16));
  }

  // ---------------------------------------------------------------------------
  // The app component
  // ---------------------------------------------------------------------------

  AFRAME.registerComponent('futurecity', {
    schema: { config: { default: 'data/locations.json' } },

    init() {
      const params = new URLSearchParams(location.search);
      this.debug = params.has('debug');
      this.textureWidth = params.get('quality') === 'low' ? 2048 : 4096;
      this.state = { mode: 'loading', index: -1, era: 'now', rotation: 0 };

      this.els = {
        camera: document.getElementById('camera'),
        skyNow: document.getElementById('sky-now'),
        skyFuture: document.getElementById('sky-future'),
        hub: document.getElementById('hub'),
        hotspots: document.getElementById('hotspots'),
        menuAnchor: document.getElementById('menu-anchor'),
        info: document.getElementById('info-card'),
        loading: document.getElementById('loading'),
        loadingText: document.getElementById('loading-text'),
        hud: document.getElementById('hud'),
        hudStatus: document.getElementById('hud-status'),
        debug: document.getElementById('debug-readout')
      };

      const start = () => this.start().catch((err) => this.fail(err));
      if (this.el.hasLoaded) start();
      else this.el.addEventListener('loaded', start);
    },

    async start() {
      this.config = await loadConfig(this.data.config);
      this.locations = this.config.locations;
      document.title = this.config.title || document.title;

      this.setLoading('Loading fonts...');
      await FC.fontsReady();

      this.setLoading('Preparing the map...');
      this.hubSky = await FC.Panoramas.prepareHub();

      const total = this.locations.length * ERAS.length;
      let done = 0;
      for (const loc of this.locations) {
        loc._pano = {};
        for (const era of ERAS) {
          this.setLoading('Preparing ' + loc.name + ' (' + this.config.years[era] + ')  ' + (done + 1) + '/' + total);
          await nextFrame();
          loc._pano[era] = await FC.Panoramas.prepare(loc, era, { width: this.textureWidth });
          done++;
        }
      }

      this.buildHub();
      this.buildMenu();
      this.buildInfoCard();
      if (FC.Planner) {
        // The planner is optional: if it can't start, the tour still works.
        try {
          this.planner = await FC.Planner.create(this, 'data/planner.json');
        } catch (err) {
          console.warn('[FutureCity] Urban planner disabled:', err);
        }
      }
      this.bindInput();
      if (this.debug) this.enableDebug();

      this.els.loading.classList.add('hidden');
      this.showHub();
    },

    fail(err) {
      console.error(err);
      this.els.loading.classList.remove('hidden');
      this.els.loading.classList.add('error');
      this.els.loadingText.textContent = err.message || String(err);
    },

    setLoading(message) {
      this.els.loadingText.textContent = message;
    },

    // --- where the viewer is looking --------------------------------------------

    headPose() {
      const cam = this.els.camera.object3D;
      const pos = new THREE.Vector3();
      const quat = new THREE.Quaternion();
      cam.getWorldPosition(pos);
      cam.getWorldQuaternion(quat);
      const dir = new THREE.Vector3(0, 0, -1).applyQuaternion(quat);
      // Rotation about y (radians) that turns -z towards where the viewer faces.
      const rotY = Math.atan2(-dir.x, -dir.z);
      if (pos.y < 0.5) pos.y = 1.6; // not tracked yet
      return { pos, rotY };
    },

    // Put a group in front of the viewer, at a height relative to their eyes.
    placeInFront(el, heightOffset) {
      const head = this.headPose();
      el.object3D.position.set(head.pos.x, head.pos.y + heightOffset, head.pos.z);
      el.object3D.rotation.set(0, head.rotY, 0);
    },

    // --- hub / map ----------------------------------------------------------------

    buildHub() {
      const hub = this.els.hub;
      const cfg = this.config;
      const n = this.locations.length;
      const radius = 2.6;
      const step = n > 1 ? Math.min(38, 130 / (n - 1)) : 0;

      UI.text(hub, cfg.title || 'FutureCity', { position: '0 0.95 -2.9', width: 4, charSize: 0.16, color: '#e8fff4', weight: '700' });
      UI.text(hub, cfg.subtitle || '', { position: '0 0.68 -2.9', width: 3.6, charSize: 0.055, color: '#9fd8c4' });
      UI.text(hub, 'Point at a place and pull the trigger', { position: '0 -0.78 -2.4', width: 3, charSize: 0.04, color: '#b8c7cf' });

      this.locations.forEach((loc, i) => {
        const angle = (i - (n - 1) / 2) * step;
        const pos = directionFromYawPitch(angle, 0, radius);
        const card = UI.entity(hub, {
          position: pos.x + ' -0.15 ' + pos.z,
          rotation: '0 ' + (-angle) + ' 0'
        });
        const bg = UI.panel(card, { width: 1.26, height: 1.02, color: '#0f2430', opacity: 0.92 });
        const thumb = UI.entity(card, {
          position: '0 0 0.005',
          geometry: { primitive: 'plane', width: 1.2, height: 0.6 },
          material: { src: loc._pano.now.thumb, shader: 'flat' }
        });
        const top = { baseline: 'top' };
        const name = UI.text(card, (i + 1) + '. ' + loc.name, Object.assign({ position: '0 0 0.01', width: 1.2, charSize: 0.045, weight: '700' }, top));
        const summary = UI.text(card, loc.summary || '', Object.assign({ position: '0 0 0.01', width: 1.15, charSize: 0.03, color: '#b8c7cf' }, top));
        const credit = UI.text(card, loc.credit.photo ? 'Photo: ' + loc.credit.photo : '',
          Object.assign({ position: '0 0 0.01', width: 1.15, charSize: 0.02, color: '#7f97a3' }, top));
        if (loc._pano.now.placeholder || loc._pano.future.placeholder) {
          UI.text(thumb, 'placeholder images', { position: '0.36 0.26 0.01', width: 0.5, charSize: 0.022, color: '#ffd166' });
        }
        const hit = UI.hitArea(card, {
          width: 1.26,
          height: 1.02,
          // Hovering previews the 2040 version on the card.
          onEnter: () => thumb.setAttribute('material', 'src', loc._pano.future.thumb),
          onLeave: () => thumb.setAttribute('material', 'src', loc._pano.now.thumb),
          onClick: () => this.enterLocation(i)
        });
        // Stack thumbnail, name, summary and credit; keep the top edge where it was.
        const layout = () => {
          const h = UI.column([
            { el: thumb, height: 0.6 },
            { el: name, gap: 0.02 },
            { el: summary, gap: 0 },
            { el: credit, gap: 0.01 }
          ], { padTop: 0.03, padBottom: 0.03, panels: [bg], hit: hit });
          card.object3D.position.y = -0.15 + (0.51 - h / 2);
        };
        layout();
        setTimeout(layout, 0); // again once every text has measured itself
      });
    },

    showHub() {
      this.state.mode = 'hub';
      this.state.index = -1;
      this.hideInfo();
      UI.setGroupActive(this.els.hotspots, false);
      UI.setGroupActive(this.els.menuAnchor, false);
      this.els.skyNow.setAttribute('material', 'src', this.hubSky);
      this.els.skyNow.object3D.rotation.y = -Math.PI / 2;
      this.setSkyFuture(0, false);
      this.placeInFront(this.els.hub, 0);
      UI.setGroupActive(this.els.hub, true);
      if (this.planner) this.planner.onHub();
      this.updateHud();
    },

    // --- locations ----------------------------------------------------------------

    enterLocation(index) {
      const n = this.locations.length;
      index = ((index % n) + n) % n;
      const loc = this.locations[index];
      const head = this.headPose();
      this.state.mode = 'location';
      this.state.index = index;
      this.state.era = 'now';
      // Turn the place so its "front" (startYaw) is where the viewer is looking.
      this.state.rotation = head.rotY + loc.startYaw * DEG;

      UI.setGroupActive(this.els.hub, false);
      this.hideInfo();

      for (const sky of [this.els.skyNow, this.els.skyFuture]) {
        sky.object3D.rotation.y = this.state.rotation - Math.PI / 2;
      }
      this.els.skyNow.setAttribute('material', 'src', loc._pano.now.src);
      this.els.skyFuture.setAttribute('material', 'src', loc._pano.future.src);
      this.setSkyFuture(0, false);

      this.buildHotspots(loc, head);
      this.updateHotspots(0);
      if (this.planner) this.planner.onEnterLocation(loc, head);
      this.updateMenu();
      this.showMenu();
      this.updateHud();
    },

    setEra(era) {
      if (this.state.mode !== 'location' || era === this.state.era) return;
      this.state.era = era;
      this.hideInfo();
      this.setSkyFuture(era === 'future' ? 1 : 0, true);
      // Let the cross-fade get going before the new era's hotspots pop in.
      this.updateHotspots(FADE_MS * 0.6);
      this.updateMenu();
      this.updateHud();
      this.el.emit('era-changed', { era, location: this.locations[this.state.index].id });
    },

    toggleEra() {
      this.setEra(this.state.era === 'now' ? 'future' : 'now');
    },

    setSkyFuture(opacity, animate) {
      const sky = this.els.skyFuture;
      sky.removeAttribute('animation__fade');
      if (!animate) {
        sky.setAttribute('material', 'opacity', opacity);
        return;
      }
      sky.setAttribute('animation__fade', {
        property: 'material.opacity',
        to: opacity,
        dur: FADE_MS,
        easing: 'easeInOutQuad'
      });
    },

    // --- hotspots -----------------------------------------------------------------

    buildHotspots(loc, head) {
      const root = this.els.hotspots;
      while (root.firstChild) root.removeChild(root.firstChild);
      root.object3D.position.set(head.pos.x, head.pos.y, head.pos.z);
      root.object3D.rotation.set(0, this.state.rotation, 0);

      if (loc.nadirPatch) {
        // A disc on the "floor" below the viewer covering the camera mount.
        const floor = Math.max(1, head.pos.y);
        const radius = floor * Math.tan(loc.nadirPatch * DEG);
        const patch = UI.entity(root, { position: '0 ' + (-floor) + ' 0', rotation: '-90 0 0' });
        UI.entity(patch, {
          geometry: { primitive: 'circle', radius: radius, segments: 64 },
          material: { color: '#0b1820', shader: 'flat' }
        });
        UI.entity(patch, {
          geometry: { primitive: 'ring', radiusInner: radius * 0.97, radiusOuter: radius, segments: 64 },
          material: { color: '#5cf0a0', shader: 'flat' },
          position: '0 0 0.002'
        });
        UI.text(patch, 'FutureCity Toronto 2040', { position: '0 0 0.004', width: radius * 1.6, charSize: radius * 0.06, color: '#9fd8c4' });
      }

      this.hotspotEls = loc.hotspots.map((h) => {
        const cat = CATEGORIES[h.category] || CATEGORIES.info;
        const p = directionFromYawPitch(h.yaw, h.pitch, HOTSPOT_DISTANCE);
        const el = UI.entity(root, { position: p.x + ' ' + p.y + ' ' + p.z, 'face-camera': '' });
        UI.entity(el, {
          geometry: { primitive: 'ring', radiusInner: 0.22, radiusOuter: 0.28 },
          material: { color: cat.color, shader: 'flat', transparent: true, opacity: 0.95 },
          animation__pulse: { property: 'scale', from: '1 1 1', to: '1.25 1.25 1', dir: 'alternate', loop: true, dur: 900, easing: 'easeInOutSine' }
        });
        UI.entity(el, {
          geometry: { primitive: 'circle', radius: 0.18 },
          material: { color: cat.color, shader: 'flat', transparent: true, opacity: 0.85 }
        });
        UI.text(el, 'i', { position: '0 0 0.01', width: 0.4, charSize: 0.2, color: '#0b1820' });
        // ~1 degree tall letters at 6 m: readable in the headset.
        const labelWidth = Math.min(3.6, 0.2 + h.title.length * 0.1);
        UI.panel(el, { position: '0 -0.5 0', width: labelWidth, height: 0.24, color: '#000000', opacity: 0.6 });
        UI.text(el, h.title, { position: '0 -0.5 0.01', width: labelWidth, charSize: 0.1 });
        UI.hitArea(el, {
          position: '0 -0.12 0.03',
          width: Math.max(0.7, labelWidth),
          height: 1.0,
          hoverScale: 1.15,
          onClick: () => this.showInfo(h, el)
        });
        el.hotspot = h;
        return el;
      });
      UI.setGroupActive(root, true);
    },

    updateHotspots(delay) {
      const era = this.state.era;
      clearTimeout(this.hotspotTimer);
      this.hotspotEls.forEach((el) => UI.setGroupActive(el, false));
      this.hotspotTimer = setTimeout(() => {
        this.hotspotEls.forEach((el) => {
          const e = el.hotspot.era;
          UI.setGroupActive(el, e === 'both' || e === era);
        });
      }, delay || 0);
    },

    // --- info card ----------------------------------------------------------------

    buildInfoCard() {
      const card = this.els.info;
      card.setAttribute('face-camera', '');
      // Sized to its text each time it opens (layoutInfo), so nothing overlaps.
      const W = 1.6;
      const left = { align: 'left', anchor: 'left', baseline: 'top' };
      this.infoBg = UI.panel(card, { width: W, height: 1, color: '#0b1820', opacity: 0.94 });
      this.infoBar = UI.panel(card, { position: '0 0 0.002', width: W, height: 0.06, color: '#ffffff', opacity: 1 });
      this.infoCategory = UI.text(card, '', Object.assign({ position: '-0.72 0 0.01', width: 1.44, charSize: 0.032 }, left));
      this.infoTitle = UI.text(card, '', Object.assign({ position: '-0.72 0 0.01', width: 1.44, charSize: 0.06, weight: '700' }, left));
      this.infoBody = UI.text(card, '', Object.assign({ position: '-0.72 0 0.01', width: 1.44, charSize: 0.042, color: '#d7e3ea' }, left));
      this.infoStat = UI.text(card, '', Object.assign({ position: '-0.72 0 0.01', width: 1.44, charSize: 0.05, weight: '700' }, left));
      this.infoClose = UI.text(card, 'click to close', { position: '0.72 0 0.01', width: 0.4, charSize: 0.022, align: 'right', anchor: 'right', baseline: 'top', color: '#7f97a3' });
      this.infoHit = UI.hitArea(card, { width: W, height: 1, hoverScale: 1, onClick: () => this.hideInfo() });
      UI.setGroupActive(card, false);
    },

    layoutInfo() {
      return UI.column([
        { el: this.infoBar, height: 0.06 },
        { el: this.infoCategory, gap: 0.04 },
        { el: this.infoTitle, gap: 0 },
        { el: this.infoBody, gap: 0.03 },
        { el: this.infoStat, gap: 0.04 },
        { el: this.infoClose, gap: 0.02 }
      ], { padBottom: 0.04, panels: [this.infoBg], hit: this.infoHit });
    },

    showInfo(h, hotspotEl) {
      const cat = CATEGORIES[h.category] || CATEGORIES.info;
      this.infoBar.setAttribute('material', 'color', cat.color);
      this.infoCategory.setAttribute('mono-text', { value: cat.label.toUpperCase(), color: cat.color });
      this.infoTitle.setAttribute('mono-text', 'value', h.title);
      this.infoBody.setAttribute('mono-text', 'value', h.text || '');
      this.infoStat.setAttribute('mono-text', { value: h.stat || '', color: cat.color });
      this.layoutInfo();

      // Bring the card along the line to the hotspot, closer to the viewer.
      const head = this.headPose();
      const target = new THREE.Vector3();
      hotspotEl.object3D.getWorldPosition(target);
      const dir = target.sub(head.pos).normalize();
      const pos = head.pos.clone().add(dir.multiplyScalar(2.2));
      // Keep it near eye level, above the menu.
      pos.y = Math.max(head.pos.y - 0.15, Math.min(head.pos.y + 0.4, pos.y));
      this.els.info.object3D.position.copy(pos);
      UI.setGroupActive(this.els.info, true);
    },

    hideInfo() {
      if (this.els.info.object3D) UI.setGroupActive(this.els.info, false);
    },

    // --- menu panel ---------------------------------------------------------------

    buildMenu() {
      const menu = UI.entity(this.els.menuAnchor, { position: '0 0 -1.0', rotation: '-35 0 0' });
      this.menuBg = UI.panel(menu, { width: 1.32, height: 0.64, opacity: 0.88 });
      const top = { baseline: 'top' };
      this.menuName = UI.text(menu, '', Object.assign({ position: '0 0 0.01', width: 1.25, charSize: 0.045, weight: '700' }, top));
      this.menuEra = UI.text(menu, '', Object.assign({ position: '0 0 0.01', width: 1.25, charSize: 0.035 }, top));
      this.menuCaption = UI.text(menu, '', Object.assign({ position: '0 0 0.01', width: 1.2, charSize: 0.026, color: '#d7e3ea' }, top));
      this.menuButtons = UI.entity(menu, { position: '0 0 0' });
      const row = this.menuButtons;
      this.btnPrev = UI.button(row, { label: '< Prev', position: '-0.49 0 0.01', width: 0.24, onClick: () => this.enterLocation(this.state.index - 1) });
      this.btnMap = UI.button(row, { label: 'Map', position: '-0.22 0 0.01', width: 0.24, onClick: () => this.showHub() });
      this.btnToggle = UI.button(row, { label: '', position: '0.13 0 0.01', width: 0.4, charSize: 0.032, onClick: () => this.toggleEra() });
      this.btnNext = UI.button(row, { label: 'Next >', position: '0.49 0 0.01', width: 0.24, onClick: () => this.enterLocation(this.state.index + 1) });
      this.menuCredit = UI.text(menu, '', Object.assign({ position: '0 0 0.01', width: 1.25, charSize: 0.016, color: '#8fa9b5' }, top));
      this.menuHint = UI.text(menu, 'A/X: 2040   B/Y: map   stick: prev/next   stick click: talk   grip: menu',
        Object.assign({ position: '0 0 0.01', width: 1.25, charSize: 0.018, color: '#7f97a3' }, top));
    },

    layoutMenu() {
      UI.column([
        { el: this.menuName },
        { el: this.menuEra, gap: 0 },
        { el: this.menuCaption, gap: 0.02 },
        { el: this.menuButtons, height: 0.12, gap: 0.03 },
        { el: this.menuCredit, gap: 0.025 },
        { el: this.menuHint, gap: 0 }
      ], { padTop: 0.03, padBottom: 0.03, panels: [this.menuBg] });
    },

    updateMenu() {
      const loc = this.locations[this.state.index];
      const era = this.state.era;
      const years = this.config.years;
      this.menuName.setAttribute('mono-text', 'value', loc.name);
      this.menuEra.setAttribute('mono-text', {
        value: era === 'now' ? years.now + ' - today' : years.future + ' - the plan',
        color: ERA_STYLE[era].color
      });
      this.menuCaption.setAttribute('mono-text', 'value', loc[era].caption || '');
      this.menuCredit.setAttribute('mono-text', 'value', creditLine(loc, era));
      this.btnToggle.setLabel(era === 'now' ? 'See ' + years.future : 'Back to ' + years.now);
      this.btnToggle.setColor(ERA_STYLE[era].button);
      this.layoutMenu();
    },

    // The 3D menu is for the headset; on a desktop the HTML bar does its job.
    showMenu() {
      const inVR = this.el.is('vr-mode');
      if (inVR) this.placeInFront(this.els.menuAnchor, -0.62);
      UI.setGroupActive(this.els.menuAnchor, inVR);
      this.menuVisible = inVR;
    },

    toggleMenu() {
      if (this.state.mode !== 'location') return;
      if (this.menuVisible) {
        UI.setGroupActive(this.els.menuAnchor, false);
        this.menuVisible = false;
      } else {
        this.showMenu();
      }
    },

    // --- input --------------------------------------------------------------------

    bindInput() {
      const onController = (name, fn) => {
        ['left-hand', 'right-hand'].forEach((id) => document.getElementById(id).addEventListener(name, fn));
      };
      onController('abuttondown', () => this.toggleEra());
      onController('xbuttondown', () => this.toggleEra());
      onController('bbuttondown', () => this.showHub());
      onController('ybuttondown', () => this.showHub());
      onController('gripdown', () => (this.state.mode === 'location' ? this.toggleMenu() : this.showHub()));
      // Click a thumbstick to talk to the urban planner.
      onController('thumbstickdown', () => this.planner && this.planner.toggleListening());

      let stickReady = true;
      onController('thumbstickmoved', (evt) => {
        const x = evt.detail.x;
        if (Math.abs(x) < 0.3) stickReady = true;
        if (!stickReady || Math.abs(x) < 0.8 || this.state.mode !== 'location') return;
        stickReady = false;
        this.enterLocation(this.state.index + (x > 0 ? 1 : -1));
      });

      window.addEventListener('keydown', (evt) => {
        if (evt.target && /input|textarea/i.test(evt.target.tagName)) return;
        const key = evt.key.toLowerCase();
        if (key === ' ' || key === 'enter') { evt.preventDefault(); this.toggleEra(); }
        else if (key === 'm' || key === 'escape') this.showHub();
        else if (key === 'g') this.toggleMenu();
        else if (key === 'v' && this.planner) this.planner.toggleListening();
        else if (key === 'arrowright' && this.state.mode === 'location') this.enterLocation(this.state.index + 1);
        else if (key === 'arrowleft' && this.state.mode === 'location') this.enterLocation(this.state.index - 1);
        else if (/^[1-9]$/.test(key) && Number(key) <= this.locations.length) this.enterLocation(Number(key) - 1);
      });

      // Desktop helper bar (hidden inside the headset).
      document.getElementById('hud-toggle').addEventListener('click', () => this.toggleEra());
      document.getElementById('hud-map').addEventListener('click', () => this.showHub());
      document.getElementById('hud-prev').addEventListener('click', () => this.state.mode === 'location' && this.enterLocation(this.state.index - 1));
      document.getElementById('hud-next').addEventListener('click', () => this.state.mode === 'location' && this.enterLocation(this.state.index + 1));
      const onModeChange = (inVR) => {
        this.els.hud.classList.toggle('hidden', inVR);
        if (this.planner) this.planner.onModeChange(inVR);
        if (this.state.mode === 'location') this.showMenu();
        else if (this.state.mode === 'hub') this.placeInFront(this.els.hub, 0);
      };
      // Wait a moment so the headset pose is known before placing things.
      this.el.addEventListener('enter-vr', () => setTimeout(() => onModeChange(true), 300));
      this.el.addEventListener('exit-vr', () => setTimeout(() => onModeChange(false), 50));
      this.els.hud.classList.remove('hidden');
    },

    updateHud() {
      const years = this.config.years;
      const credit = document.getElementById('hud-credit');
      if (this.state.mode === 'hub') {
        this.els.hudStatus.textContent = 'Map - choose a place (1-' + this.locations.length + ')';
        credit.textContent = '';
      } else {
        const loc = this.locations[this.state.index];
        this.els.hudStatus.textContent = loc.name + ' - ' + (this.state.era === 'now' ? years.now : years.future);
        credit.textContent = creditLine(loc, this.state.era);
        if (loc.credit.source) {
          credit.appendChild(document.createTextNode(' - '));
          const a = document.createElement('a');
          a.href = loc.credit.source;
          a.target = '_blank';
          a.rel = 'noopener';
          a.textContent = 'source';
          credit.appendChild(a);
        }
      }
      document.getElementById('hud-toggle').textContent =
        this.state.era === 'now' ? 'See ' + years.future + ' (Space)' : 'Back to ' + years.now + ' (Space)';
    },

    // --- debug: find yaw/pitch for new hotspots -----------------------------------

    enableDebug() {
      this.els.debug.classList.remove('hidden');
      this.els.debug.textContent = 'Debug: Shift+click the panorama to read yaw/pitch for a hotspot.';
      const ray = new THREE.Raycaster();
      const ndc = new THREE.Vector2();
      this.el.canvas.addEventListener('click', (evt) => {
        if (!evt.shiftKey || this.state.mode !== 'location') return;
        const rect = this.el.canvas.getBoundingClientRect();
        ndc.set(((evt.clientX - rect.left) / rect.width) * 2 - 1, -((evt.clientY - rect.top) / rect.height) * 2 + 1);
        ray.setFromCamera(ndc, this.el.camera);
        const d = ray.ray.direction.clone();
        // Undo the rotation applied when the place was opened.
        d.applyAxisAngle(new THREE.Vector3(0, 1, 0), -this.state.rotation);
        const yaw = Math.atan2(d.x, -d.z) / DEG;
        const pitch = Math.atan2(d.y, Math.hypot(d.x, d.z)) / DEG;
        const snippet = '"yaw": ' + yaw.toFixed(1) + ', "pitch": ' + pitch.toFixed(1);
        this.els.debug.textContent = snippet + '   (copied)';
        console.log('[FutureCity] ' + this.locations[this.state.index].id + ' ' + this.state.era + ': ' + snippet);
        if (navigator.clipboard) navigator.clipboard.writeText(snippet).catch(() => {});
      });
    }
  });
})(window);
