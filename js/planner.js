/*
 * planner.js
 *
 * The voice "urban planner". Say (or type) what you'd change, for example
 * "add trees here", "put in a bike lane", "what about solar?". The planner:
 *
 *   1. turns speech into text (voice.js),
 *   2. matches it to interventions in data/planner.json (keywords, no AI service),
 *   3. switches the place to 2040 and draws the proposal onto the panorama:
 *      hatched zones on a transparent layer, plus numbered pins you can click,
 *   4. explains it on a planner panel with a rough impact read-out.
 *
 * It also understands navigation: "go to Union Station", "show today",
 * "next place", "back to the map", "clear the plan", "help".
 *
 * "here" means where you are looking. Without it, the planner uses the spot
 * set for that place in planner.json ("zones"), or where you are looking.
 */
(function (global) {
  'use strict';

  const FC = (global.FutureCity = global.FutureCity || {});
  const UI = FC.UI;
  const DEG = Math.PI / 180;
  const LAYER_W = 2048;
  const LAYER_H = 1024;
  const MAX_ITEMS = 6;
  const PIN_DISTANCE = 5.4;

  const METRICS = [
    { id: 'emissions', label: 'Emissions', better: -1 },
    { id: 'heat',      label: 'Heat',      better: -1 },
    { id: 'flooding',  label: 'Flooding',  better: -1 },
    { id: 'health',    label: 'Health',    better: 1 },
    { id: 'nature',    label: 'Nature',    better: 1 }
  ];

  const HELP = 'Try: "add trees here", "put in a bike lane", "solar on the roofs", ' +
    '"make this street car-free", "add a rain garden". You can also say "go to Union Station", ' +
    '"show today", "next place" or "clear the plan".';

  // ---------------------------------------------------------------------------
  // Text matching
  // ---------------------------------------------------------------------------

  function normalize(s) {
    return ' ' + String(s).toLowerCase().replace(/['’]/g, '').replace(/[^a-z0-9]+/g, ' ').trim() + ' ';
  }

  // Whole-word phrase match, allowing a plural "s"/"es".
  function mentions(t, phrase) {
    const p = normalize(phrase).trim();
    if (!p) return false;
    return t.includes(' ' + p + ' ') || t.includes(' ' + p + 's ') || t.includes(' ' + p + 'es ');
  }

  function wrapYaw(y) {
    return ((((y + 180) % 360) + 360) % 360) - 180;
  }

  function directionFromYawPitch(yaw, pitch, distance) {
    const cp = Math.cos(pitch * DEG);
    return new THREE.Vector3(
      distance * cp * Math.sin(yaw * DEG),
      distance * Math.sin(pitch * DEG),
      -distance * cp * Math.cos(yaw * DEG)
    );
  }

  // A zone in front of where the viewer is looking, shaped for the kind of change.
  function gazeZone(placement, yaw) {
    switch (placement) {
      case 'roof':   return [[yaw - 22, 16], [yaw + 22, 16], [yaw + 22, 32], [yaw - 22, 32]];
      case 'wall':   return [[yaw - 12, -4], [yaw + 12, -4], [yaw + 12, 26], [yaw - 12, 26]];
      case 'canopy': return [[yaw - 22, -6], [yaw + 22, -6], [yaw + 22, 22], [yaw - 22, 22]];
      default:       return [[yaw - 14, -12], [yaw + 14, -12], [yaw + 22, -34], [yaw - 22, -34]];
    }
  }

  // Continuous yaws (no jump at +-180) so polygons that cross the back draw correctly.
  function unwrapPolygon(poly) {
    const out = [poly[0].slice()];
    for (let i = 1; i < poly.length; i++) {
      let yaw = poly[i][0];
      const prev = out[i - 1][0];
      while (yaw - prev > 180) yaw -= 360;
      while (yaw - prev < -180) yaw += 360;
      out.push([yaw, poly[i][1]]);
    }
    return out;
  }

  function centroid(poly) {
    const p = unwrapPolygon(poly);
    const yaw = p.reduce((s, q) => s + q[0], 0) / p.length;
    const pitch = p.reduce((s, q) => s + q[1], 0) / p.length;
    return { yaw: wrapYaw(yaw), pitch };
  }

  function hexToRgba(hex, alpha) {
    const n = parseInt(hex.replace('#', ''), 16);
    return 'rgba(' + ((n >> 16) & 255) + ',' + ((n >> 8) & 255) + ',' + (n & 255) + ',' + alpha + ')';
  }

  // ---------------------------------------------------------------------------
  // Planner
  // ---------------------------------------------------------------------------

  class Planner {
    static async create(app, url) {
      const res = await fetch(url, { cache: 'no-cache' });
      if (!res.ok) throw new Error('Could not load ' + url + ' (' + res.status + ')');
      const cfg = await res.json();
      if (!Array.isArray(cfg.interventions)) throw new Error(url + ' needs an "interventions" list.');
      return new Planner(app, cfg);
    }

    constructor(app, cfg) {
      this.app = app;
      this.cfg = cfg;
      this.items = [];
      this.counter = 0;
      this.inVR = false;
      this.panelVisible = false;
      this.reply = cfg.greeting || HELP;
      this.heard = '';

      this.dom = {
        box: document.getElementById('planner'),
        status: document.getElementById('planner-status'),
        heard: document.getElementById('planner-heard'),
        reply: document.getElementById('planner-reply'),
        impact: document.getElementById('planner-impact'),
        form: document.getElementById('planner-form'),
        input: document.getElementById('planner-input'),
        mic: document.getElementById('planner-mic')
      };

      this.voice = new FC.Voice({
        onState: () => this.updateStatus(),
        onPartial: (text) => this.showHeard(text + ' ...'),
        onFinal: (text) => this.handle(text),
        onError: (msg) => this.say(msg, { heard: '' }),
        onNotice: (msg) => this.say(msg, { heard: '' })
      });

      this.buildLayer();
      this.buildPins();
      this.buildPanel();
      this.bindDom();
      this.render();
      this.updateStatus();
    }

    // --- the drawing layer over the panorama -----------------------------------

    buildLayer() {
      this.sky = document.getElementById('sky-plan');
      this.canvas = document.createElement('canvas');
      this.canvas.width = LAYER_W;
      this.canvas.height = LAYER_H;
      this.ctx = this.canvas.getContext('2d');
      this.texture = new THREE.CanvasTexture(this.canvas);
      this.texture.colorSpace = THREE.SRGBColorSpace;

      // a-sky is a sphere seen from inside (scale -1 1 1, back side). Keep that
      // geometry and swap in our own material so the layer lines up with the photo.
      const apply = () => {
        const mesh = this.sky.getObject3D('mesh');
        if (!mesh) return false;
        mesh.material = new THREE.MeshBasicMaterial({
          map: this.texture, transparent: true, depthWrite: false, side: THREE.BackSide
        });
        mesh.renderOrder = -1;
        const future = document.getElementById('sky-future').getObject3D('mesh');
        if (future) future.renderOrder = -2;
        return true;
      };
      if (!apply()) this.sky.addEventListener('loaded', apply, { once: true });
      this.patterns = {};
    }

    hatch(color) {
      if (!this.patterns[color]) {
        const c = document.createElement('canvas');
        c.width = c.height = 24;
        const g = c.getContext('2d');
        g.strokeStyle = hexToRgba(color, 0.55);
        g.lineWidth = 3;
        g.beginPath();
        for (let k = -24; k <= 24; k += 12) {
          g.moveTo(k, 24);
          g.lineTo(k + 24, 0);
        }
        g.stroke();
        this.patterns[color] = this.ctx.createPattern(c, 'repeat');
      }
      return this.patterns[color];
    }

    drawLayer() {
      const ctx = this.ctx;
      ctx.clearRect(0, 0, LAYER_W, LAYER_H);
      this.items.forEach((item) => {
        const color = this.colorOf(item.iv);
        item.polygons.forEach((poly) => {
          const pts = unwrapPolygon(poly).map(([yaw, pitch]) => [
            (yaw / 360 + 0.5) * LAYER_W,
            (0.5 - pitch / 180) * LAYER_H
          ]);
          [-LAYER_W, 0, LAYER_W].forEach((offset) => {
            ctx.save();
            ctx.translate(offset, 0);
            ctx.beginPath();
            pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
            ctx.closePath();
            ctx.fillStyle = hexToRgba(color, 0.2);
            ctx.fill();
            ctx.fillStyle = this.hatch(color);
            ctx.fill();
            ctx.shadowColor = color;
            ctx.shadowBlur = 10;
            ctx.setLineDash([16, 8]);
            ctx.lineWidth = 4;
            ctx.strokeStyle = color;
            ctx.stroke();
            ctx.restore();
          });
        });
      });
      this.texture.needsUpdate = true;
    }

    colorOf(iv) {
      const cats = FC.CATEGORIES || {};
      return (cats[iv.category] || cats.info || { color: '#ffffff' }).color;
    }

    // --- numbered pins ------------------------------------------------------------

    buildPins() {
      this.pinRoot = UI.entity(this.app.el, {});
      UI.setGroupActive(this.pinRoot, false);
    }

    drawPins() {
      const root = this.pinRoot;
      while (root.firstChild) root.removeChild(root.firstChild);
      this.items.forEach((item) => {
        const iv = item.iv;
        const color = this.colorOf(iv);
        const c = centroid(item.polygons[0]);
        const p = directionFromYawPitch(c.yaw, c.pitch, PIN_DISTANCE);
        const el = UI.entity(root, { position: p.x + ' ' + p.y + ' ' + p.z, 'face-camera': '' });
        UI.panel(el, { width: 0.4, height: 0.4, color: color, opacity: 0.95 });
        UI.text(el, String(item.n), { position: '0 0 0.01', width: 0.4, charSize: 0.2, color: '#0b1820', weight: '700' });
        const label = 'PLAN ' + item.n + ': ' + iv.title;
        const lw = Math.min(3.6, 0.3 + label.length * 0.085);
        UI.panel(el, { position: '0 -0.4 0', width: lw, height: 0.22, color: '#07141c', opacity: 0.82 });
        UI.text(el, label, { position: '0 -0.4 0.01', width: lw - 0.1, charSize: 0.08, color: color, weight: '700' });
        UI.hitArea(el, {
          position: '0 -0.1 0.03',
          width: Math.max(0.6, lw),
          height: 0.85,
          hoverScale: 1.12,
          onClick: () => this.app.showInfo({
            title: 'Plan ' + item.n + ': ' + iv.title,
            text: iv.reply,
            stat: iv.policy || '',
            category: iv.category
          }, el)
        });
      });
      UI.setGroupActive(root, this.app.state.mode === 'location' && this.items.length > 0);
    }

    // --- VR panel -----------------------------------------------------------------

    buildPanel() {
      const root = (this.panelRoot = UI.entity(this.app.el, {}));
      const p = UI.entity(root, {});
      // Grows with its text (layoutPanel), so long replies never overlap the buttons.
      const left = { align: 'left', anchor: 'left', baseline: 'top' };
      const bg = UI.panel(p, { width: 1.4, height: 1.32, color: '#07141c', opacity: 0.94 });
      const bar = UI.panel(p, { position: '0 0 0.002', width: 1.4, height: 0.04, color: '#5cf0a0', opacity: 1 });
      const head = UI.entity(p, {});
      UI.text(head, 'URBAN PLANNER', { position: '-0.64 0 0.01', width: 0.7, charSize: 0.036, align: 'left', anchor: 'left', color: '#5cf0a0', weight: '700' });
      this.vr = {
        status: UI.text(head, '', { position: '0.64 0 0.01', width: 0.62, charSize: 0.022, align: 'right', anchor: 'right', color: '#8fa9b5' }),
        heard: UI.text(p, '', Object.assign({ position: '-0.64 0 0.01', width: 1.28, charSize: 0.026, color: '#ffd166' }, left)),
        reply: UI.text(p, '', Object.assign({ position: '-0.64 0 0.01', width: 1.28, charSize: 0.03, color: '#e6f4ef' }, left)),
        impact: UI.text(p, '', Object.assign({ position: '-0.64 0 0.01', width: 1.28, charSize: 0.026, color: '#9fd8c4' }, left))
      };
      const row = UI.entity(p, {});
      this.vr.talk = UI.button(row, { label: 'Talk', position: '-0.43 0 0.01', width: 0.42, height: 0.13, color: '#2a7d4f', onClick: () => this.toggleListening() });
      UI.button(row, { label: 'Clear plan', position: '0.04 0 0.01', width: 0.42, height: 0.13, onClick: () => this.handle('clear') });
      UI.button(row, { label: 'Hide', position: '0.46 0 0.01', width: 0.3, height: 0.13, onClick: () => this.hidePanel() });
      this.layoutPanel = () => UI.column([
        { el: bar, height: 0.04 },
        { el: head, height: 0.06, gap: 0.02 },
        { el: this.vr.heard, gap: 0.01 },
        { el: this.vr.reply, gap: 0.03 },
        { el: this.vr.impact, gap: 0.04 },
        { el: row, height: 0.13, gap: 0.05 }
      ], { padBottom: 0.05, minHeight: 0.7, panels: [bg] });
      this.layoutPanel();
      UI.setGroupActive(root, false);
    }

    showPanel() {
      if (!this.inVR) return;
      if (!this.panelVisible) {
        // Up and to the left of the view, so the proposal itself stays visible.
        const head = this.app.headPose();
        const a = head.rotY + 32 * DEG;
        const o = this.panelRoot.object3D;
        o.position.set(head.pos.x - Math.sin(a) * 1.8, head.pos.y + 0.05, head.pos.z - Math.cos(a) * 1.8);
        o.rotation.set(0, a, 0);
      }
      UI.setGroupActive(this.panelRoot, true);
      this.panelVisible = true;
    }

    hidePanel() {
      UI.setGroupActive(this.panelRoot, false);
      this.panelVisible = false;
    }

    // --- desktop box --------------------------------------------------------------

    bindDom() {
      const d = this.dom;
      d.mic.addEventListener('click', () => this.toggleListening());
      d.form.addEventListener('submit', (evt) => {
        evt.preventDefault();
        const text = d.input.value.trim();
        if (!text) return;
        d.input.value = '';
        d.input.blur();
        this.handle(text);
      });
      d.box.classList.remove('hidden');
    }

    // --- state shown on both panels --------------------------------------------

    impactText() {
      if (!this.items.length) return '';
      const rows = METRICS.map((m) => {
        const total = this.items.reduce((s, it) => s + ((it.iv.impact || {})[m.id] || 0), 0);
        const good = total * m.better; // > 0 means an improvement
        const blocks = Math.min(5, Math.abs(total));
        const bar = '■'.repeat(blocks) + '□'.repeat(5 - blocks);
        const arrow = total < 0 ? '▼' : total > 0 ? '▲' : '·';
        const verdict = good > 0 ? 'better' : good < 0 ? 'worse' : '';
        return (m.label + '          ').slice(0, 10) + arrow + ' ' + bar + ' ' + verdict;
      });
      return 'ROUGH IMPACT (concept, not modelled)\n' + rows.join('\n');
    }

    statusText() {
      const v = this.voice;
      const pct = v.modelProgress != null ? ' ' + Math.round(v.modelProgress * 100) + '%' : '';
      switch (v.state) {
        case 'starting': return 'Opening microphone...';
        case 'listening': return 'Listening... speak now';
        case 'transcribing': return v.modelReady ? 'Thinking...' : 'Loading speech model' + pct;
        default:
          if (v.modelProgress != null) return 'Downloading speech model' + pct;
          return this.inVR ? 'Click thumbstick to talk' : 'Press V or Talk';
      }
    }

    updateStatus() {
      const listening = this.voice.state === 'listening';
      const text = this.statusText();
      this.dom.status.textContent = text;
      this.dom.box.classList.toggle('listening', listening);
      this.dom.mic.textContent = listening ? 'Stop' : 'Talk (V)';
      this.vr.status.setAttribute('mono-text', 'value', text);
      this.vr.talk.setLabel(listening ? 'Stop' : 'Talk');
      this.vr.talk.setColor(listening ? '#c0392b' : '#2a7d4f');
    }

    showHeard(text) {
      this.heard = text ? 'YOU: "' + text + '"' : '';
      this.dom.heard.textContent = this.heard;
      this.vr.heard.setAttribute('mono-text', 'value', this.heard);
      this.layoutPanel();
      this.showPanel();
    }

    render() {
      const impact = this.impactText();
      this.dom.heard.textContent = this.heard;
      this.dom.reply.textContent = this.reply;
      this.dom.impact.textContent = impact;
      this.vr.heard.setAttribute('mono-text', 'value', this.heard);
      this.vr.reply.setAttribute('mono-text', 'value', this.reply);
      this.vr.impact.setAttribute('mono-text', 'value', impact);
      this.layoutPanel();
    }

    say(reply, opts) {
      opts = opts || {};
      this.reply = reply;
      if (opts.heard !== undefined) this.heard = opts.heard;
      this.render();
      this.showPanel();
      if (opts.speak !== false) this.speak(reply);
    }

    speak(text) {
      if (this.cfg.speakReplies === false || !global.speechSynthesis || !global.SpeechSynthesisUtterance) return;
      try {
        global.speechSynthesis.cancel();
        const u = new SpeechSynthesisUtterance(text);
        u.lang = 'en-CA';
        u.rate = 1.03;
        global.speechSynthesis.speak(u);
      } catch (e) { /* speaking is a nice-to-have */ }
    }

    // --- input ------------------------------------------------------------------

    toggleListening() {
      if (global.speechSynthesis) global.speechSynthesis.cancel();
      if (this.voice.state === 'idle') this.showHeard('');
      this.voice.toggle();
    }

    // Work out what the person asked for.
    interpret(transcript) {
      const t = normalize(transcript);
      const any = (list) => list.some((p) => mentions(t, p));
      const app = this.app;

      if (any(['help', 'what can you do', 'what can i say', 'how does this work'])) return { kind: 'help' };
      if (any(['clear', 'reset', 'start over', 'undo', 'erase', 'remove everything', 'remove all', 'delete the plan'])) return { kind: 'clear' };

      if (any(['go to', 'take me', 'bring me', 'open', 'visit', 'switch to', 'teleport', 'jump to', 'show me', 'lets go'])) {
        const aliases = this.cfg.aliases || {};
        for (let i = 0; i < app.locations.length; i++) {
          const loc = app.locations[i];
          if ([loc.name].concat(aliases[loc.id] || []).some((n) => mentions(t, n))) return { kind: 'go', index: i };
        }
      }
      if (any(['next place', 'next location', 'next one', 'somewhere else'])) return { kind: 'step', by: 1 };
      if (any(['previous place', 'previous location', 'last place', 'previous one'])) return { kind: 'step', by: -1 };
      if (any(['map', 'main menu', 'all places', 'home screen'])) return { kind: 'map' };

      // Interventions: score by how many words of each keyword matched.
      const found = [];
      this.cfg.interventions.forEach((iv) => {
        const hits = (iv.keywords || []).filter((k) => mentions(t, k)).map((k) => normalize(k).trim());
        if (hits.length) found.push({ iv, hits, score: hits.reduce((s, h) => s + h.split(' ').length, 0) });
      });
      // Drop a match whose words are only part of a longer match ("plants on the roof" is a green roof, not trees).
      const kept = found.filter((f) => !f.hits.every((h) => found.some((o) => o !== f && o.hits.some((oh) => oh !== h && oh.includes(h)))));
      kept.sort((a, b) => b.score - a.score);
      if (kept.length) {
        return {
          kind: 'plan',
          interventions: kept.slice(0, 3).map((k) => k.iv),
          here: any(['here', 'there', 'this spot', 'this area', 'this street', 'where im looking', 'in front of me', 'over there'])
        };
      }

      if (any(['2040', 'future', 'the plan', 'after'])) return { kind: 'era', era: 'future' };
      if (any(['today', 'now', 'present', 'currently', '2026', 'before'])) return { kind: 'era', era: 'now' };
      if (any(['where am i', 'what is this', 'tell me about', 'describe', 'what am i looking at', 'what is here'])) return { kind: 'describe' };
      return { kind: 'unknown' };
    }

    handle(transcript) {
      transcript = String(transcript || '').trim();
      if (!transcript) return;
      const app = this.app;
      const heard = 'YOU: "' + transcript + '"';
      const r = this.interpret(transcript);
      const inPlace = app.state.mode === 'location';
      const loc = inPlace ? app.locations[app.state.index] : null;

      switch (r.kind) {
        case 'help':
          this.say(HELP, { heard });
          break;
        case 'clear':
          this.clearPlan();
          this.say('Plan cleared. What should we try next?', { heard });
          break;
        case 'go': {
          app.enterLocation(r.index);
          const target = app.locations[r.index];
          this.say('This is ' + target.name + '. ' + (target.summary ? target.summary + '. ' : '') + 'What would you change here?', { heard });
          break;
        }
        case 'step':
          app.enterLocation(inPlace ? app.state.index + r.by : 0);
          this.say('This is ' + app.locations[app.state.index].name + '. What would you change here?', { heard });
          break;
        case 'map':
          app.showHub();
          this.say('Back to the map. Say "go to" and a place name, like "go to King Street".', { heard });
          break;
        case 'era':
          if (!inPlace) {
            this.say('Pick a place first, then I can show it today or in 2040.', { heard });
          } else {
            app.setEra(r.era);
            this.say(r.era === 'future'
              ? 'Here is the 2040 concept. ' + (loc.future.caption || '')
              : 'Back to today. ' + (loc.now.caption || ''), { heard });
          }
          break;
        case 'describe':
          this.say(loc
            ? loc.name + '. ' + (loc[app.state.era].caption || loc.summary || '')
            : 'This is the map of places. Point at one, or say "go to Union Station".', { heard });
          break;
        case 'plan':
          if (!inPlace) {
            this.say('Choose a place first, then tell me what to change there.', { heard });
          } else {
            this.addPlan(r, loc, heard);
          }
          break;
        default:
          this.say("I'm not sure how to plan that yet. " + HELP, { heard });
      }
    }

    // Where the viewer is looking, as a yaw in the panorama's own frame.
    gazeYaw() {
      const head = this.app.headPose();
      return wrapYaw((this.app.state.rotation - head.rotY) / DEG);
    }

    addPlan(r, loc, heard) {
      const presets = (this.cfg.zones || {})[loc.id] || {};
      const gaze = this.gazeYaw();
      const added = r.interventions.map((iv) => ({
        iv,
        n: ++this.counter,
        polygons: !r.here && presets[iv.id] ? presets[iv.id] : [gazeZone(iv.placement, gaze)]
      }));
      this.items = this.items.concat(added).slice(-MAX_ITEMS);
      this.drawLayer();
      this.drawPins();
      if (this.app.state.era !== 'future') this.app.setEra('future');

      let reply = added[0].iv.reply;
      if (added.length > 1) reply += ' Also on the plan: ' + added.slice(1).map((a) => a.iv.title.toLowerCase()).join(' and ') + '.';
      if (added[0].iv.policy) reply += ' (' + added[0].iv.policy + '.)';
      this.say(reply, { heard });
    }

    clearPlan() {
      this.items = [];
      this.counter = 0;
      this.drawLayer();
      this.drawPins();
    }

    // --- hooks from app.js ----------------------------------------------------------

    onEnterLocation(loc, head) {
      const rot = this.app.state.rotation;
      this.sky.object3D.rotation.y = rot - Math.PI / 2;
      this.sky.object3D.visible = true;
      this.pinRoot.object3D.position.set(head.pos.x, head.pos.y, head.pos.z);
      this.pinRoot.object3D.rotation.set(0, rot, 0);
      this.clearPlan();
      this.reply = this.cfg.greeting || HELP;
      this.heard = '';
      this.render();
      // In the headset, fetch the speech model while the judge looks around.
      if (this.inVR) this.voice.preload();
    }

    onHub() {
      this.clearPlan();
      this.sky.object3D.visible = false;
      this.hidePanel();
    }

    onModeChange(inVR) {
      this.inVR = inVR;
      this.dom.box.classList.toggle('hidden', inVR);
      if (!inVR) this.hidePanel();
      else this.voice.preload();
      this.updateStatus();
    }
  }

  FC.Planner = Planner;
})(window);
