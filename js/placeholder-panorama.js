/*
 * placeholder-panorama.js
 *
 * Draws stand-in 360° panoramas (equirectangular, 2:1) for locations that do
 * not have real photos yet, so the whole experience can be built and tested
 * before anyone goes out with a 360° camera.
 *
 * Coordinate system (same as the rest of the app):
 *   - viewer stands at the origin, eye height EYE metres
 *   - forward is -z, right is +x, up is +y
 *   - image column for yaw: centre of the image = straight ahead (yaw 0),
 *     yaw grows to the right, so u = 0.5 + yaw / 360
 *
 * Each theme describes a place twice ("now" and "future") from the same
 * random layout seed, so buildings stay put and only the street changes.
 *
 * Public API:
 *   FutureCity.Placeholder.render({ theme, era, seed, width, label }) -> canvas
 *   FutureCity.Placeholder.renderHub({ width }) -> canvas
 *   FutureCity.Placeholder.themes -> list of theme names
 */
(function (global) {
  'use strict';

  var TAU = Math.PI * 2;
  var EYE = 1.6;

  // Canvas size for the render in progress (rendering is synchronous).
  var W = 4096;
  var H = 2048;

  // ---------------------------------------------------------------------------
  // Small utilities
  // ---------------------------------------------------------------------------

  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function hashString(s) {
    var h = 2166136261;
    for (var i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  // Deterministic 0..1 noise for an integer grid cell.
  function hash2(ix, iz) {
    var h = (Math.imul(ix | 0, 374761393) + Math.imul(iz | 0, 668265263)) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  }

  function clamp01(v) { return v < 0 ? 0 : v > 1 ? 1 : v; }

  function pick(rand, list) { return list[Math.floor(rand() * list.length)]; }

  function hexToRgb(hex) {
    var n = parseInt(hex.slice(1), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }

  function shade(hex, f) {
    var c = hexToRgb(hex);
    var r = Math.round(clamp01(c[0] * f / 255) * 255);
    var g = Math.round(clamp01(c[1] * f / 255) * 255);
    var b = Math.round(clamp01(c[2] * f / 255) * 255);
    return 'rgb(' + r + ',' + g + ',' + b + ')';
  }

  // Pixel colour helpers for the per-pixel ground pass. `o` is a 3-array.
  function setc(o, c) { o[0] = c[0]; o[1] = c[1]; o[2] = c[2]; }
  function mixc(o, c, t) {
    if (t <= 0) return;
    if (t > 1) t = 1;
    o[0] += (c[0] - o[0]) * t;
    o[1] += (c[1] - o[1]) * t;
    o[2] += (c[2] - o[2]) * t;
  }
  function jitter(o, amount, n) {
    var j = (n - 0.5) * amount;
    o[0] += j; o[1] += j; o[2] += j;
  }

  // Anti-aliased coverage of a painted stripe of half-width `hw` at signed
  // distance `dist`, given the ground footprint `fw` of one pixel (metres).
  function lineCov(dist, hw, fw) {
    var a = dist < 0 ? -dist : dist;
    return clamp01((hw + fw * 0.5 - a) / fw) * Math.min(1, (2 * hw) / fw);
  }

  // Coverage of a repeating stripe pattern along v.
  function stripes(v, period, hw, fw) {
    var m = v - Math.round(v / period) * period;
    return lineCov(m, hw, fw);
  }

  function noiseAt(x, z, scale) {
    return hash2(Math.floor(x * scale), Math.floor(z * scale));
  }

  // Smooth value noise (bilinear), for patches like oil stains or wetland.
  function smoothNoise(x, z) {
    var ix = Math.floor(x), iz = Math.floor(z);
    var fx = x - ix, fz = z - iz;
    fx = fx * fx * (3 - 2 * fx);
    fz = fz * fz * (3 - 2 * fz);
    var a = hash2(ix, iz), b = hash2(ix + 1, iz);
    var c = hash2(ix, iz + 1), d = hash2(ix + 1, iz + 1);
    return a + (b - a) * fx + (c - a) * fz + (a - b - c + d) * fx * fz;
  }

  // ---------------------------------------------------------------------------
  // Projection: world point -> equirectangular pixel
  // ---------------------------------------------------------------------------

  function project(x, y, z) {
    var d = Math.sqrt(x * x + z * z);
    if (d < 1e-4) d = 1e-4;
    var yaw = Math.atan2(x, -z);
    var pitch = Math.atan2(y - EYE, d);
    return [W / 2 + (yaw / TAU) * W, H / 2 - (pitch / Math.PI) * H, d];
  }

  // Project, choosing the horizontal copy closest to refX (handles the seam).
  function projectNear(pt, refX) {
    var p = project(pt[0], pt[1], pt[2]);
    while (p[0] - refX > W / 2) p[0] -= W;
    while (p[0] - refX < -W / 2) p[0] += W;
    return p;
  }

  // Straight 3D edges become curves in an equirectangular image; subdivide
  // until the projected curve is smooth.
  function pushEdge(out, a, b, pa, pb, depth) {
    if (depth < 9) {
      var m = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
      var pm = projectNear(m, pa[0]);
      var dx = pm[0] - (pa[0] + pb[0]) / 2;
      var dy = pm[1] - (pa[1] + pb[1]) / 2;
      var span = Math.abs(pb[0] - pa[0]) + Math.abs(pb[1] - pa[1]);
      if (dx * dx + dy * dy > 0.5 || span > 160) {
        pushEdge(out, a, m, pa, pm, depth + 1);
        pushEdge(out, m, b, pm, pb, depth + 1);
        return;
      }
    }
    out.push(pb);
  }

  function polyPath(pts) {
    var out = [];
    var first = project(pts[0][0], pts[0][1], pts[0][2]);
    out.push(first);
    var prev = first;
    for (var i = 0; i < pts.length; i++) {
      var a = pts[i];
      var b = pts[(i + 1) % pts.length];
      var pb = projectNear(b, prev[0]);
      pushEdge(out, a, b, prev, pb, 0);
      prev = out[out.length - 1];
    }
    return out;
  }

  // Draw fn at x offsets so shapes crossing the image seam wrap around.
  function forEachWrap(minX, maxX, fn) {
    fn(0);
    if (minX < 0) fn(W);
    if (maxX > W) fn(-W);
  }

  function fillPoly3D(ctx, pts, style) {
    var path = polyPath(pts);
    var minX = Infinity, maxX = -Infinity;
    for (var i = 0; i < path.length; i++) {
      if (path[i][0] < minX) minX = path[i][0];
      if (path[i][0] > maxX) maxX = path[i][0];
    }
    ctx.fillStyle = style;
    forEachWrap(minX, maxX, function (ox) {
      ctx.beginPath();
      ctx.moveTo(path[0][0] + ox, path[0][1]);
      for (var k = 1; k < path.length; k++) ctx.lineTo(path[k][0] + ox, path[k][1]);
      ctx.closePath();
      ctx.fill();
    });
  }

  function strokeLine3D(ctx, a, b, style, width) {
    var pa = project(a[0], a[1], a[2]);
    var out = [pa];
    pushEdge(out, a, b, pa, projectNear(b, pa[0]), 0);
    var minX = Infinity, maxX = -Infinity;
    for (var i = 0; i < out.length; i++) {
      minX = Math.min(minX, out[i][0]);
      maxX = Math.max(maxX, out[i][0]);
    }
    ctx.strokeStyle = style;
    ctx.lineWidth = width;
    forEachWrap(minX, maxX, function (ox) {
      ctx.beginPath();
      ctx.moveTo(out[0][0] + ox, out[0][1]);
      for (var k = 1; k < out.length; k++) ctx.lineTo(out[k][0] + ox, out[k][1]);
      ctx.stroke();
    });
  }

  // Angular size helpers for billboard sprites (trees, people...).
  function pxPerMetre(d, pitchPx) {
    var pitch = ((H / 2 - pitchPx) / H) * Math.PI;
    var v = (H / Math.PI) / d;
    return { v: v, h: v / Math.max(0.15, Math.cos(pitch)) };
  }

  // ---------------------------------------------------------------------------
  // Scene: collects drawables, then paints them back to front
  // ---------------------------------------------------------------------------

  function Scene(ctx, era, seed) {
    this.ctx = ctx;
    this.era = era;
    this.future = era === 'future';
    this.items = [];
    this.seed = seed;
  }

  Scene.prototype.add = function (distance, draw) {
    this.items.push({ d: distance, draw: draw });
  };

  // Things closer than this would fill the view, so they are skipped.
  var MIN_DIST = { person: 3.5, tree: 3.5, car: 4.5, lamp: 4 };

  function tooClose(kind, x, z) {
    return Math.sqrt(x * x + z * z) < MIN_DIST[kind];
  }

  Scene.prototype.paint = function () {
    this.items.sort(function (a, b) { return b.d - a.d; });
    for (var i = 0; i < this.items.length; i++) this.items[i].draw(this.ctx);
  };

  function boxDistance(b) {
    // Distance to the nearest point of the footprint (good for sorting).
    var cx = Math.max(b.x0, Math.min(0, b.x1));
    var cz = Math.max(b.z0, Math.min(0, b.z1));
    var near = Math.sqrt(cx * cx + cz * cz);
    var mx = (b.x0 + b.x1) / 2, mz = (b.z0 + b.z1) / 2;
    return near * 0.7 + Math.sqrt(mx * mx + mz * mz) * 0.3;
  }

  // Faces of an axis-aligned box that can be seen from the origin.
  function visibleFaces(b) {
    var f = [];
    if (b.x0 > 0) f.push({ axis: 'x', at: b.x0, out: -1, u0: b.z0, u1: b.z1 });
    if (b.x1 < 0) f.push({ axis: 'x', at: b.x1, out: 1, u0: b.z0, u1: b.z1 });
    if (b.z0 > 0) f.push({ axis: 'z', at: b.z0, out: -1, u0: b.x0, u1: b.x1 });
    if (b.z1 < 0) f.push({ axis: 'z', at: b.z1, out: 1, u0: b.x0, u1: b.x1 });
    return f;
  }

  // Point on a face: u runs along the face, y is height.
  function facePoint(face, u, y, inset) {
    var at = face.at + face.out * (inset || 0);
    return face.axis === 'x' ? [at, y, u] : [u, y, at];
  }

  function faceQuad(face, u0, u1, y0, y1, inset) {
    return [
      facePoint(face, u0, y0, inset), facePoint(face, u1, y0, inset),
      facePoint(face, u1, y1, inset), facePoint(face, u0, y1, inset)
    ];
  }

  function drawPlainBox(ctx, b) {
    var faces = visibleFaces(b);
    for (var i = 0; i < faces.length; i++) {
      var col = faces[i].axis === 'z' ? b.front : (b.side || shade(b.color || '#888888', 0.8));
      fillPoly3D(ctx, faceQuad(faces[i], faces[i].u0, faces[i].u1, b.y0, b.y1), col);
    }
    if (b.y1 < EYE && b.top) {
      fillPoly3D(ctx, [[b.x0, b.y1, b.z0], [b.x1, b.y1, b.z0], [b.x1, b.y1, b.z1], [b.x0, b.y1, b.z1]], b.top);
    }
    return faces;
  }

  // ---- Buildings -------------------------------------------------------------

  var FACADES = ['#b8a58f', '#a3a8ad', '#c9b99a', '#8f8a84', '#b07f66', '#d6cfc2', '#9aa3a0', '#c2a88c', '#7f8b96'];

  Scene.prototype.building = function (b) {
    var scene = this;
    b.color = b.color || FACADES[0];
    b.front = b.front || shade(b.color, 1.0);
    b.side = b.side || shade(b.color, 0.78);
    b.top = b.top || shade(b.color, 0.6);
    this.add(boxDistance(b), function (ctx) { drawBuilding(ctx, b, scene.future); });
  };

  function drawBuilding(ctx, b, future) {
    var r = mulberry32(b.seed);
    var faces = drawPlainBox(ctx, b);
    var lit = future ? '#f3e3b0' : '#e9d9a6';
    var glass = b.glass || '#3e4d5c';

    // Windows: skip when they would be smaller than ~1.5 px.
    for (var i = 0; i < faces.length; i++) {
      var face = faces[i];
      var mid = facePoint(face, (face.u0 + face.u1) / 2, (b.y0 + b.y1) / 2);
      var dist = Math.sqrt(mid[0] * mid[0] + mid[2] * mid[2]);
      var winPx = (1.6 / dist) * (H / Math.PI);
      var len = Math.abs(face.u1 - face.u0);
      if (winPx < 1.5 || b.noWindows) {
        // Far away: suggest floors with faint bands instead.
        if (winPx > 0.4) {
          for (var fy = b.y0 + 3; fy < b.y1 - 1; fy += 3.4) {
            fillPoly3D(ctx, faceQuad(face, face.u0 + 0.6, face.u1 - 0.6, fy, fy + 1.4, 0.02), 'rgba(40,50,60,0.35)');
          }
        }
      } else {
        var spacing = b.winSpacing || 3.2;
        var count = Math.max(1, Math.floor((len - 1.2) / spacing));
        var pad = (len - count * spacing) / 2;
        var lo = Math.min(face.u0, face.u1);
        // Ground floor: shopfront glazing.
        if (b.shopfront) {
          fillPoly3D(ctx, faceQuad(face, lo + 0.8, lo + len - 0.8, 0.4, 3.2, 0.03), future ? '#567a8c' : '#4a5a66');
          fillPoly3D(ctx, faceQuad(face, lo + 0.4, lo + len - 0.4, 3.3, 3.9, 0.04), shade(b.awning || '#7a3b2e', future ? 1.1 : 0.9));
        }
        var startY = b.shopfront ? 4.6 : b.y0 + 1.2;
        for (var y = startY; y + 1.8 < b.y1 - 0.6; y += 3.4) {
          for (var k = 0; k < count; k++) {
            var u = lo + pad + k * spacing + spacing * 0.2;
            var c = r() < 0.18 ? lit : glass;
            fillPoly3D(ctx, faceQuad(face, u, u + spacing * 0.6, y, y + 1.8, 0.03), c);
          }
        }
      }

      if (future) drawFutureFacade(ctx, b, face, r, len);
      else if (!b.noClutter && winPx > 1.5 && r() < 0.5) {
        // Rooftop clutter on today's buildings (AC units / tanks).
        var u2 = Math.min(face.u0, face.u1) + r() * Math.max(1, len - 3);
        fillPoly3D(ctx, faceQuad(face, u2, u2 + 2.2, b.y1, b.y1 + 1.4, -0.8), '#6f7377');
      }
    }
  }

  // 2040 retrofits: green roofs, rooftop solar and vertical gardens.
  function drawFutureFacade(ctx, b, face, r, len) {
    var lo = Math.min(face.u0, face.u1);
    var kind = b.seed % 3; // stable per building: 0 green, 1 solar, 2 both
    if (kind === 0 || kind === 2) {
      // Green roof edge with shrubs peeking over the parapet.
      fillPoly3D(ctx, faceQuad(face, lo, lo + len, b.y1, b.y1 + 0.5, 0.01), '#4f8a3c');
      var n = Math.max(2, Math.floor(len / 3));
      for (var i = 0; i < n; i++) {
        var u = lo + (i + 0.5) * (len / n);
        var p = facePoint(face, u, b.y1 + 0.4, -1.0);
        drawBush(ctx, p, 0.9 + r() * 1.1, r);
      }
    }
    if (kind === 1 || kind === 2) {
      // Tilted solar array visible above the roof line.
      var start = kind === 2 ? lo + len * 0.5 : lo + 0.5;
      var end = lo + len - 0.5;
      fillPoly3D(ctx, faceQuad(face, start, end, b.y1 + 0.1, b.y1 + 1.3, -1.2), '#1f3c6e');
      fillPoly3D(ctx, faceQuad(face, start, end, b.y1 + 1.15, b.y1 + 1.3, -1.2), '#6d8fc4');
    }
    // Vertical garden on some façades.
    if (b.seed % 5 < 2 && b.y1 > 9) {
      var u0 = lo + len * (0.15 + r() * 0.3);
      var w = Math.min(len * 0.35, 3 + r() * 6);
      var top = b.y1 * (0.5 + r() * 0.4);
      fillPoly3D(ctx, faceQuad(face, u0, u0 + w, 3.6, top, 0.06), 'rgba(70,130,60,0.85)');
      fillPoly3D(ctx, faceQuad(face, u0 + w * 0.2, u0 + w * 0.7, 4.5, top * 0.9, 0.07), 'rgba(110,170,80,0.7)');
    }
  }

  // A rough bush/canopy sprite at a world point.
  function drawBush(ctx, p3, radius, r, palette) {
    var p = project(p3[0], p3[1], p3[2]);
    var s = pxPerMetre(p[2], p[1]);
    var rv = radius * s.v, rh = radius * s.h;
    if (rv < 0.6) return;
    var cols = palette || ['#2f6b2d', '#3f8a37', '#5aa847'];
    forEachWrap(p[0] - rh, p[0] + rh, function (ox) {
      ctx.fillStyle = cols[0];
      ctx.beginPath(); ctx.ellipse(p[0] + ox, p[1], rh, rv, 0, 0, TAU); ctx.fill();
      ctx.fillStyle = cols[1];
      ctx.beginPath(); ctx.ellipse(p[0] + ox - rh * 0.25, p[1] - rv * 0.2, rh * 0.7, rv * 0.7, 0, 0, TAU); ctx.fill();
      ctx.fillStyle = cols[2];
      ctx.beginPath(); ctx.ellipse(p[0] + ox - rh * 0.35, p[1] - rv * 0.35, rh * 0.35, rv * 0.35, 0, 0, TAU); ctx.fill();
    });
  }

  // ---- Street furniture and people ------------------------------------------

  Scene.prototype.tree = function (x, z, h, radius, opts) {
    opts = opts || {};
    if (tooClose('tree', x, z)) return;
    var base = opts.y0 || 0;
    var d = Math.sqrt(x * x + z * z);
    var palette = opts.palette || (opts.sparse
      ? ['#6b7a3f', '#7f8c4a', '#97a35a']
      : ['#2c6a2b', '#3d8a36', '#5cab48']);
    this.add(d, function (ctx) {
      var foot = project(x, base, z);
      var crown = project(x, base + h - radius, z);
      var s = pxPerMetre(crown[2], crown[1]);
      var tw = Math.max(1, 0.35 * s.h);
      forEachWrap(foot[0] - radius * s.h, foot[0] + radius * s.h, function (ox) {
        ctx.fillStyle = '#5b4332';
        ctx.fillRect(foot[0] + ox - tw / 2, crown[1], tw, foot[1] - crown[1]);
      });
      var r = mulberry32(hashString(x.toFixed(2) + ',' + z.toFixed(2)));
      // Several overlapping blobs read as a canopy.
      var blobs = opts.sparse ? 3 : 5;
      for (var i = 0; i < blobs; i++) {
        var a = (i / blobs) * TAU + r();
        var off = radius * 0.45;
        drawBush(ctx, [x + Math.cos(a) * off * 0.6, base + h - radius + Math.sin(a) * off * 0.6, z],
          radius * (opts.sparse ? 0.45 : 0.65), r, palette);
      }
      drawBush(ctx, [x, base + h - radius * 0.8, z], radius * (opts.sparse ? 0.4 : 0.6), r, palette);
    });
  };

  var CLOTHES = ['#c0392b', '#2e86c1', '#f1c40f', '#27ae60', '#8e44ad', '#e67e22', '#34495e', '#ecf0f1', '#d35400'];

  Scene.prototype.person = function (x, z, rand) {
    var shirt = pick(rand, CLOTHES);
    var pants = pick(rand, ['#2c3e50', '#34495e', '#5d4037', '#1b2631', '#7f8c8d']);
    var skin = pick(rand, ['#f1c27d', '#e0ac69', '#c68642', '#8d5524', '#ffdbac']);
    if (tooClose('person', x, z)) return;
    var d = Math.sqrt(x * x + z * z);
    this.add(d, function (ctx) {
      var foot = project(x, 0, z);
      var head = project(x, 1.72, z);
      var s = pxPerMetre(foot[2], (foot[1] + head[1]) / 2);
      var hgt = foot[1] - head[1];
      if (hgt < 2) return;
      var bw = 0.46 * s.h;
      forEachWrap(foot[0] - bw, foot[0] + bw, function (ox) {
        var cx = foot[0] + ox;
        ctx.fillStyle = pants;
        ctx.fillRect(cx - bw * 0.4, head[1] + hgt * 0.52, bw * 0.8, hgt * 0.48);
        ctx.fillStyle = shirt;
        ctx.fillRect(cx - bw * 0.5, head[1] + hgt * 0.16, bw, hgt * 0.4);
        ctx.fillStyle = skin;
        ctx.beginPath();
        ctx.ellipse(cx, head[1] + hgt * 0.08, bw * 0.3, hgt * 0.08, 0, 0, TAU);
        ctx.fill();
      });
    });
  };

  Scene.prototype.bike = function (x, z, rand) {
    var frame = pick(rand, ['#e74c3c', '#16a085', '#f39c12', '#2980b9']);
    if (tooClose('person', x, z)) return;
    var d = Math.sqrt(x * x + z * z);
    var self = this;
    this.add(d - 0.01, function (ctx) {
      var foot = project(x, 0, z);
      var s = pxPerMetre(foot[2], foot[1]);
      var wr = 0.34 * s.v;
      if (wr < 0.8) return;
      forEachWrap(foot[0] - 1 * s.h, foot[0] + 1 * s.h, function (ox) {
        ctx.strokeStyle = '#222';
        ctx.lineWidth = Math.max(1, wr * 0.18);
        [-0.55, 0.55].forEach(function (dx) {
          ctx.beginPath();
          ctx.ellipse(foot[0] + ox + dx * s.h, foot[1] - wr, wr * s.h / s.v, wr, 0, 0, TAU);
          ctx.stroke();
        });
        ctx.strokeStyle = frame;
        ctx.beginPath();
        ctx.moveTo(foot[0] + ox - 0.55 * s.h, foot[1] - wr);
        ctx.lineTo(foot[0] + ox, foot[1] - 0.85 * s.v);
        ctx.lineTo(foot[0] + ox + 0.55 * s.h, foot[1] - wr);
        ctx.stroke();
      });
    });
    // Rider, drawn just in front of the bike.
    this.person(x, z, rand);
    self.items[self.items.length - 1].d = d - 0.02;
  };

  Scene.prototype.lamp = function (x, z, height) {
    height = height || 7;
    if (tooClose('lamp', x, z)) return;
    var d = Math.sqrt(x * x + z * z);
    this.add(d, function (ctx) {
      var s = pxPerMetre(d, project(x, height / 2, z)[1]);
      strokeLine3D(ctx, [x, 0, z], [x, height, z], '#3d4246', Math.max(1, 0.16 * s.h));
      var head = project(x, height, z);
      forEachWrap(head[0] - 5, head[0] + 5, function (ox) {
        ctx.fillStyle = '#2c3135';
        ctx.fillRect(head[0] + ox - 0.5 * s.h, head[1] - 0.15 * s.v, 1.0 * s.h, 0.3 * s.v);
      });
    });
  };

  Scene.prototype.car = function (x, z, color, alongZ) {
    var hx = alongZ ? 0.9 : 2.2, hz = alongZ ? 2.2 : 0.9;
    var nx = Math.max(Math.abs(x) - hx, 0), nz = Math.max(Math.abs(z) - hz, 0);
    if (Math.sqrt(nx * nx + nz * nz) < MIN_DIST.car - 1) return;
    var cx = alongZ ? 0.8 : 1.1, cz = alongZ ? 1.1 : 0.8;
    var body = { x0: x - hx, x1: x + hx, z0: z - hz, z1: z + hz, y0: 0.3, y1: 1.0,
      front: shade(color, 1), side: shade(color, 0.8), top: shade(color, 1.15) };
    var cabin = { x0: x - cx, x1: x + cx, z0: z - cz, z1: z + cz, y0: 1.0, y1: 1.45,
      front: '#2a3540', side: '#24303a', top: shade(color, 1.05) };
    var wheels = { x0: x - hx + 0.15, x1: x + hx - 0.15, z0: z - hz + 0.15, z1: z + hz - 0.15, y0: 0, y1: 0.35,
      front: '#151515', side: '#151515', top: '#151515' };
    this.add(boxDistance(body), function (ctx) {
      drawPlainBox(ctx, wheels);
      drawPlainBox(ctx, body);
      drawPlainBox(ctx, cabin);
    });
  };

  Scene.prototype.tram = function (x0, x1, z) {
    var b = { x0: x0, x1: x1, z0: z - 1.32, z1: z + 1.32, y0: 0.35, y1: 3.5,
      front: '#f2f1ec', side: '#e2e1dc' };
    this.add(boxDistance(b), function (ctx) {
      var faces = drawPlainBox(ctx, b);
      faces.forEach(function (f) {
        var lo = Math.min(f.u0, f.u1), hi = Math.max(f.u0, f.u1);
        fillPoly3D(ctx, faceQuad(f, lo, hi, 0.75, 1.05, 0.03), '#2e9e5b');
        if (f.axis === 'z') {
          for (var u = lo + 0.8; u + 1.6 < hi; u += 2.3) {
            fillPoly3D(ctx, faceQuad(f, u, u + 1.7, 1.35, 2.75, 0.04), '#33424f');
          }
          // Section joints.
          for (var j = lo + 10; j < hi - 2; j += 10) {
            fillPoly3D(ctx, faceQuad(f, j - 0.15, j + 0.15, 0.4, 3.5, 0.05), '#8b8f93');
          }
        } else {
          fillPoly3D(ctx, faceQuad(f, lo + 0.4, hi - 0.4, 1.3, 2.9, 0.04), '#33424f');
        }
      });
      // Pantograph to the overhead wire.
      var mx = (x0 + x1) / 2;
      strokeLine3D(ctx, [mx - 1, 3.5, z], [mx, 5.8, z], '#333', 2);
      strokeLine3D(ctx, [mx + 1, 3.5, z], [mx, 5.8, z], '#333', 2);
    });
  };

  Scene.prototype.wire = function (a, b) {
    var mid = [(a[0] + b[0]) / 2, (a[2] + b[2]) / 2];
    this.add(Math.sqrt(mid[0] * mid[0] + mid[1] * mid[1]) * 0.5, function (ctx) {
      strokeLine3D(ctx, a, b, 'rgba(40,40,40,0.8)', 1.5);
    });
  };

  Scene.prototype.turbine = function (x, z, height, phase) {
    var d = Math.sqrt(x * x + z * z);
    this.add(d, function (ctx) {
      var base = project(x, 0, z);
      var hub = project(x, height, z);
      var s = pxPerMetre(d, hub[1]);
      forEachWrap(hub[0] - 60, hub[0] + 60, function (ox) {
        ctx.strokeStyle = '#f4f6f7';
        ctx.lineWidth = Math.max(1.5, 4 * s.h);
        ctx.beginPath();
        ctx.moveTo(base[0] + ox, base[1]);
        ctx.lineTo(hub[0] + ox, hub[1]);
        ctx.stroke();
        ctx.lineWidth = Math.max(1.2, 2.5 * s.h);
        for (var i = 0; i < 3; i++) {
          var a = phase + (i * TAU) / 3;
          ctx.beginPath();
          ctx.moveTo(hub[0] + ox, hub[1]);
          ctx.lineTo(hub[0] + ox + Math.cos(a) * height * 0.45 * s.h, hub[1] + Math.sin(a) * height * 0.45 * s.v);
          ctx.stroke();
        }
      });
    });
  };

  Scene.prototype.chimney = function (x, z, height, smoke) {
    var b = { x0: x - 3, x1: x + 3, z0: z - 3, z1: z + 3, y0: 0, y1: height,
      front: '#8a6f5f', side: '#755d50', noWindows: true };
    var d = Math.sqrt(x * x + z * z);
    this.add(d, function (ctx) {
      drawPlainBox(ctx, b);
      fillPoly3D(ctx, faceQuad(visibleFaces(b)[0], b.x0, b.x1, height - 8, height - 5, 0.05), '#d9d2c5');
      if (!smoke) return;
      var r = mulberry32(99);
      for (var i = 0; i < 14; i++) {
        var t = i / 14;
        var p = project(x + t * 160, height + 6 + t * 70 + r() * 8, z + t * 40);
        var s = pxPerMetre(p[2], p[1]);
        var rad = (6 + t * 40) * s.v;
        ctx.fillStyle = 'rgba(120,112,100,' + (0.55 - t * 0.35).toFixed(2) + ')';
        ctx.beginPath();
        ctx.ellipse(p[0], p[1], rad * 1.4, rad, 0, 0, TAU);
        ctx.fill();
      }
    });
  };

  Scene.prototype.boat = function (x0, x1, z, hull, cabin, solar) {
    var b = { x0: x0, x1: x1, z0: z - 2.5, z1: z + 2.5, y0: 0, y1: 1.6, front: hull, side: shade(hull, 0.8) };
    var c = { x0: x0 + (x1 - x0) * 0.3, x1: x1 - (x1 - x0) * 0.15, z0: z - 2, z1: z + 2, y0: 1.6, y1: 4,
      front: cabin, side: shade(cabin, 0.85) };
    this.add(boxDistance(b), function (ctx) {
      drawPlainBox(ctx, b);
      var faces = drawPlainBox(ctx, c);
      faces.forEach(function (f) {
        if (f.axis !== 'z') return;
        for (var u = c.x0 + 0.5; u + 1.2 < c.x1; u += 1.8) {
          fillPoly3D(ctx, faceQuad(f, u, u + 1.2, 2.3, 3.4, 0.03), '#2d3e4e');
        }
      });
      if (solar) {
        fillPoly3D(ctx, [[c.x0 - 1, 4.2, z - 2.6], [c.x1 + 1, 4.2, z - 2.6], [c.x1 + 1, 4.5, z + 2.6], [c.x0 - 1, 4.5, z + 2.6]], '#1f3c6e');
      }
    });
  };

  Scene.prototype.reeds = function (x, z, rand) {
    var d = Math.sqrt(x * x + z * z);
    var h = 1.0 + rand() * 0.8;
    var seed = (rand() * 1e9) | 0;
    this.add(d, function (ctx) {
      var r = mulberry32(seed);
      var foot = project(x, 0, z);
      var s = pxPerMetre(foot[2], foot[1]);
      if (h * s.v < 2) return;
      forEachWrap(foot[0] - 20, foot[0] + 20, function (ox) {
        ctx.lineWidth = Math.max(1, 0.04 * s.h);
        for (var i = 0; i < 9; i++) {
          var dx = (r() - 0.5) * 1.2 * s.h;
          ctx.strokeStyle = r() < 0.5 ? '#7a9a3c' : '#a0a85a';
          ctx.beginPath();
          ctx.moveTo(foot[0] + ox + dx, foot[1]);
          ctx.lineTo(foot[0] + ox + dx * 1.6, foot[1] - h * s.v * (0.7 + r() * 0.3));
          ctx.stroke();
        }
      });
    });
  };

  // A ring of distant buildings that fills the horizon in every direction.
  Scene.prototype.skyline = function (rand, rMin, rMax, count, opts) {
    opts = opts || {};
    var from = (opts.fromDeg === undefined ? -180 : opts.fromDeg) * Math.PI / 180;
    var to = (opts.toDeg === undefined ? 180 : opts.toDeg) * Math.PI / 180;
    for (var i = 0; i < count; i++) {
      var a = from + (to - from) * rand();
      var r = rMin + (rMax - rMin) * rand();
      var w = 14 + rand() * 26;
      var h = (opts.minH || 15) + rand() * (opts.maxH || 80);
      var cx = Math.sin(a) * r, cz = -Math.cos(a) * r;
      var color = pick(rand, ['#9aa3ab', '#a8a49c', '#8c949c', '#b3ada3', '#7d8792']);
      this.building({ x0: cx - w / 2, x1: cx + w / 2, z0: cz - w / 2, z1: cz + w / 2, y0: 0, y1: h,
        color: color, seed: (rand() * 1e9) | 0, noClutter: true });
    }
  };

  // ---------------------------------------------------------------------------
  // Sky and ground
  // ---------------------------------------------------------------------------

  var SKY = {
    now: { top: '#7f93a3', mid: '#a9b2b4', horizon: [196, 188, 170], cloud: 'rgba(205,200,190,0.55)', fog: 170 },
    future: { top: '#2f73c4', mid: '#79b2e3', horizon: [206, 228, 240], cloud: 'rgba(255,255,255,0.85)', fog: 420 }
  };

  function paintSky(ctx, era, rand) {
    var sky = SKY[era];
    var hz = 'rgb(' + sky.horizon.join(',') + ')';
    var g = ctx.createLinearGradient(0, 0, 0, H / 2);
    g.addColorStop(0, sky.top);
    g.addColorStop(0.6, sky.mid);
    g.addColorStop(1, hz);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H / 2 + 2);

    // Sun glow (same position in both eras).
    var sunX = W * 0.68, sunY = H * 0.22;
    var sg = ctx.createRadialGradient(sunX, sunY, 0, sunX, sunY, H * 0.12);
    sg.addColorStop(0, era === 'future' ? 'rgba(255,253,235,1)' : 'rgba(250,240,215,0.85)');
    sg.addColorStop(0.15, 'rgba(255,248,220,0.6)');
    sg.addColorStop(1, 'rgba(255,248,220,0)');
    ctx.fillStyle = sg;
    ctx.fillRect(sunX - H * 0.12, sunY - H * 0.12, H * 0.24, H * 0.24);

    // Clouds: flattened puffs in the band above the horizon.
    for (var i = 0; i < 26; i++) {
      var cx = rand() * W;
      var cy = H * (0.18 + rand() * 0.24);
      var size = W * (0.012 + rand() * 0.02);
      for (var k = 0; k < 6; k++) {
        var px = cx + (rand() - 0.5) * size * 3;
        var py = cy + (rand() - 0.5) * size * 0.5;
        ctx.fillStyle = sky.cloud;
        forEachWrap(px - size * 2, px + size * 2, function (ox) {
          ctx.beginPath();
          ctx.ellipse(px + ox, py, size * 1.6, size * 0.55, 0, 0, TAU);
          ctx.fill();
        });
      }
    }

    if (era === 'now') {
      // Brown smog band near the horizon.
      var sm = ctx.createLinearGradient(0, H * 0.38, 0, H / 2);
      sm.addColorStop(0, 'rgba(150,130,100,0)');
      sm.addColorStop(1, 'rgba(150,130,100,0.45)');
      ctx.fillStyle = sm;
      ctx.fillRect(0, H * 0.38, W, H * 0.12 + 2);
    }
  }

  function paintGround(ctx, theme, era) {
    var rows = H / 2;
    var img = ctx.createImageData(W, rows);
    var data = img.data;
    var sinY = new Float32Array(W), cosY = new Float32Array(W);
    for (var c = 0; c < W; c++) {
      var yaw = ((c + 0.5) / W - 0.5) * TAU;
      sinY[c] = Math.sin(yaw);
      cosY[c] = Math.cos(yaw);
    }
    var o = [0, 0, 0];
    var hz = SKY[era].horizon;
    var fogDist = SKY[era].fog;
    var future = era === 'future';
    var dPitch = Math.PI / H;
    var lat = TAU / W;
    for (var r = 0; r < rows; r++) {
      var down = ((r + 0.5) / H) * Math.PI;
      var d = EYE / Math.tan(down);
      if (d > 6000) d = 6000;
      var fw = Math.max((d * dPitch) / Math.sin(down), d * lat);
      var fog = 1 - Math.exp(-d / fogDist);
      var idx = r * W * 4;
      for (var col = 0; col < W; col++) {
        var x = d * sinY[col];
        var z = -d * cosY[col];
        theme.ground(x, z, fw, future, o);
        mixc(o, hz, fog);
        data[idx] = o[0]; data[idx + 1] = o[1]; data[idx + 2] = o[2]; data[idx + 3] = 255;
        idx += 4;
      }
    }
    ctx.putImageData(img, 0, H / 2);
  }

  // Shared ground materials (RGB arrays for the per-pixel pass).
  var C = {
    asphalt: [62, 63, 66], asphaltOld: [84, 84, 86], concrete: [158, 155, 148], concreteDark: [122, 120, 114],
    white: [228, 228, 222], yellow: [214, 176, 52], pavers: [188, 168, 142], paversLight: [214, 204, 186],
    bikeRed: [170, 76, 60], grass: [104, 160, 72], grassDark: [78, 130, 56], soil: [104, 76, 52],
    rail: [140, 143, 148], water: [44, 110, 142], waterMurky: [88, 98, 88], timber: [160, 120, 80],
    sand: [196, 182, 140], gravel: [125, 120, 110], solar: [30, 58, 104]
  };

  // ---------------------------------------------------------------------------
  // Themes
  // ---------------------------------------------------------------------------
  //
  // Each theme: { ground(x, z, fw, future, out), build(scene, rand, rand2) }
  // `rand` drives the shared layout (identical for both eras);
  // `rand2` is for era-specific details.

  var THEMES = {};

  // ---- Main street: 4-lane road running left-right in front of the viewer ----
  THEMES.street = {
    ground: function (x, z, fw, future, o) {
      var n = noiseAt(x, z, 6);
      var inCrossing = x > 6 && x < 10;
      if (z > -3 || z < -17) {
        // Sidewalks.
        if (future) {
          setc(o, C.pavers); jitter(o, 18, n);
          mixc(o, [150, 132, 110], Math.max(stripes(x, 0.6, 0.015, fw), stripes(z, 0.3, 0.015, fw)));
        } else {
          setc(o, C.concrete); jitter(o, 14, n);
          mixc(o, C.concreteDark, Math.max(stripes(x, 1.5, 0.02, fw), stripes(z, 1.5, 0.02, fw)));
        }
        if (z > -3.2 && z <= -3) mixc(o, C.paversLight, 0.6); // curb
        return;
      }
      // Carriageway z in [-17, -3]
      if (!future) {
        setc(o, C.asphalt); jitter(o, 16, n);
        if (inCrossing) {
          mixc(o, C.white, stripes(z, 1.2, 0.3, fw) * 0.9);
        } else {
          var dash = ((x % 9) + 9) % 9 < 4.5 ? 1 : 0;
          mixc(o, C.white, dash * (lineCov(z + 6.5, 0.07, fw) + lineCov(z + 13.5, 0.07, fw)));
          mixc(o, C.yellow, lineCov(z + 9.82, 0.07, fw) + lineCov(z + 10.18, 0.07, fw));
          mixc(o, C.white, lineCov(x - 5.6, 0.2, fw) * (z > -10 ? 1 : 0));
        }
        return;
      }
      // 2040 cross-section.
      if (inCrossing) {
        setc(o, C.paversLight); jitter(o, 10, n);
        mixc(o, [170, 160, 140], stripes(x, 0.5, 0.015, fw));
      } else if (z > -5.5 || z < -14.5) {
        setc(o, C.bikeRed); jitter(o, 10, n);
        mixc(o, C.white, lineCov(z + 3.15, 0.06, fw) + lineCov(z + 5.35, 0.06, fw) +
          lineCov(z + 14.65, 0.06, fw) + lineCov(z + 16.85, 0.06, fw));
      } else if (z > -8 || z < -12) {
        // Rain gardens.
        var p = smoothNoise(x * 0.8, z * 0.8);
        setc(o, p > 0.55 ? C.grassDark : [86, 120, 52]);
        jitter(o, 30, noiseAt(x, z, 10));
        if (p < 0.28) setc(o, C.soil);
      } else {
        setc(o, C.grass); jitter(o, 24, noiseAt(x, z, 10));
      }
      if (z < -8 && z > -12) {
        mixc(o, C.rail, lineCov(z + 10 - 0.72, 0.04, fw) + lineCov(z + 10 + 0.72, 0.04, fw));
      }
    },

    build: function (S, rand, rand2) {
      // Buildings on both sides (identical in both eras).
      [[-22, -40, -1], [5, 23, 1]].forEach(function (side) {
        var x = -230;
        while (x < 230) {
          var w = 9 + rand() * 15;
          if (rand() < 0.07) { x += 14; continue; } // side street
          var tall = rand() < 0.15;
          var h = tall ? 35 + rand() * 40 : 8 + rand() * 22;
          var z0 = side[2] < 0 ? side[1] : side[0];
          var z1 = side[2] < 0 ? side[0] : side[1];
          S.building({ x0: x, x1: x + w - 0.3, z0: z0, z1: z1, y0: 0, y1: h,
            color: pick(rand, FACADES), seed: (rand() * 1e9) | 0, shopfront: true,
            awning: pick(rand, ['#7a3b2e', '#2e5a7a', '#3e6b3a', '#6b5a2e']) });
          x += w;
        }
      });
      S.skyline(rand, 180, 380, 70, { maxH: 90 });

      for (var lx = -100; lx <= 100; lx += 24) {
        S.lamp(lx + 6, -2.6);
        S.lamp(lx - 6, -17.4);
      }

      if (!S.future) {
        [-4.75, -8.25, -11.75, -15.25].forEach(function (lane) {
          var cx = -160 + rand2() * 20;
          while (cx < 160) {
            if (cx < 3 || cx > 13) {
              S.car(cx, lane, pick(rand2, ['#b03a2e', '#e5e7e9', '#1b2631', '#5d6d7e', '#2471a3', '#d4ac0d', '#7b241c', '#aab7b8']));
            }
            cx += 7 + rand2() * 18;
          }
        });
        for (var i = 0; i < 7; i++) S.person(-40 + rand2() * 80, rand2() < 0.5 ? -1 + rand2() * 1.5 : -19 - rand2() * 2, rand2);
        S.tree(-18, -19.5, 6, 1.6, { sparse: true });
        S.tree(26, -19.5, 5.5, 1.5, { sparse: true });
      } else {
        S.tram(-14, 18, -10);
        S.wire([-300, 5.8, -10], [300, 5.8, -10]);
        for (var t = -120; t <= 120; t += 7) {
          if (t > 4 && t < 12) continue;
          if (Math.abs(t) < 5) { rand2(); rand2(); rand2(); continue; } // keep the view ahead open
          S.tree(t + rand2() * 2, -6.75, 7 + rand2() * 3, 2.2 + rand2() * 0.8);
          S.tree(t + 3 + rand2() * 2, -13.25, 7 + rand2() * 3, 2.2 + rand2() * 0.8);
        }
        for (var s2 = -60; s2 <= 60; s2 += 12) {
          if (Math.abs(s2) < 5) continue;
          S.tree(s2, -1.2, 6 + rand2() * 2, 1.8);
        }
        for (var b = 0; b < 8; b++) S.bike(-60 + rand2() * 120, rand2() < 0.5 ? -4.25 : -15.75, rand2);
        for (var p = 0; p < 22; p++) {
          var zone = rand2();
          var pz = zone < 0.45 ? -0.5 + rand2() * 2.5 : zone < 0.85 ? -18 - rand2() * 3.5 : -4 - rand2() * 12;
          var px = zone >= 0.85 ? 6.5 + rand2() * 3 : -45 + rand2() * 90;
          if (Math.abs(px) < 1.2 && pz > -2) continue;
          S.person(px, pz, rand2);
        }
      }
    }
  };

  // ---- Mall parking lot: the lot stretches out in front of the viewer ----
  function inLot(x, z) { return x > -90 && x < 90 && z < -2 && z > -86; }
  var POND = { x: 22, z: -30, rx: 15, rz: 8 };

  THEMES.parking = {
    ground: function (x, z, fw, future, o) {
      var n = noiseAt(x, z, 6);
      if (z > 2 && z < 16) {
        // Arterial road behind the viewer.
        setc(o, C.asphalt); jitter(o, 14, n);
        mixc(o, C.yellow, lineCov(z - 9, 0.08, fw));
        return;
      }
      if (!inLot(x, z)) {
        if (z >= -2 && z <= 2) { setc(o, C.concrete); jitter(o, 12, n); return; }
        setc(o, future ? C.grass : [150, 150, 120]);
        jitter(o, 20, noiseAt(x, z, 8));
        if (z <= -86 && z > -88) setc(o, C.concrete);
        return;
      }
      var stallsLeft = future && x < -45 && z > -20;
      if (!future || stallsLeft) {
        setc(o, C.asphaltOld); jitter(o, 14, n);
        mixc(o, [55, 55, 58], smoothNoise(x * 0.15, z * 0.15) > 0.72 ? 0.5 : 0);
        var m = ((-z - 2) % 18 + 18) % 18;
        var inStall = m < 5.5 || m > 12.5;
        var cov = lineCov(m, 0.06, fw) + lineCov(m - 5.5, 0.06, fw) + lineCov(m - 12.5, 0.06, fw);
        if (inStall) cov += stripes(x, 2.7, 0.06, fw);
        mixc(o, C.white, cov * 0.85);
        return;
      }
      // 2040: park, pond, paths and community garden.
      var pdx = (x - POND.x) / POND.rx, pdz = (z - POND.z) / POND.rz;
      var pond = pdx * pdx + pdz * pdz;
      if (pond < 1) {
        setc(o, C.water);
        jitter(o, 18, smoothNoise(x * 2, z * 0.6));
        mixc(o, [210, 235, 245], stripes(z + Math.sin(x * 0.7) * 0.3, 1.7, 0.03, fw) * 0.6);
        return;
      }
      if (pond < 1.15) { setc(o, C.sand); jitter(o, 14, n); return; }
      var path1 = Math.abs(z - (-24 + 6 * Math.sin(x / 14)));
      var path2 = Math.abs(x - (-10 + 4 * Math.sin(z / 10)));
      if (path1 < 1.5 || path2 < 1.3) {
        setc(o, C.paversLight); jitter(o, 12, n);
        return;
      }
      if (x > -40 && x < -20 && z > -70 && z < -55) {
        var row = ((x % 2) + 2) % 2;
        setc(o, row < 1.1 ? C.soil : [90, 150, 60]);
        jitter(o, 20, noiseAt(x, z, 10));
        return;
      }
      setc(o, C.grass);
      jitter(o, 22, noiseAt(x, z, 8));
      mixc(o, C.grassDark, ((Math.floor(x / 4) & 1) ? 0.12 : 0));
    },

    build: function (S, rand, rand2) {
      // Homes behind the viewer, across the road.
      var x = -150;
      while (x < 150) {
        var w = 10 + rand() * 6;
        S.building({ x0: x, x1: x + w - 2, z0: 20, z1: 32, y0: 0, y1: 6 + rand() * 4,
          color: pick(rand, ['#c9b99a', '#b9c2c9', '#d6cfc2', '#a7b5a0']), seed: (rand() * 1e9) | 0 });
        x += w + 4;
      }
      // Neighbouring stores.
      S.building({ x0: 95, x1: 150, z0: -70, z1: -20, y0: 0, y1: 8, color: '#b7aa98', seed: 11, noClutter: false });
      S.building({ x0: -160, x1: -100, z0: -80, z1: -30, y0: 0, y1: 10, color: '#a9a59d', seed: 12 });
      S.skyline(rand, 220, 420, 60, { maxH: 70 });

      if (!S.future) {
        S.building({ x0: -70, x1: 60, z0: -125, z1: -88, y0: 0, y1: 9, color: '#cbbfa8', seed: 3, noWindows: true });
        S.add(95, function (ctx) {
          // Store sign band.
          fillPoly3D(ctx, [[-20, 6, -87.9], [10, 6, -87.9], [10, 8.3, -87.9], [-20, 8.3, -87.9]], '#8e2a24');
          fillPoly3D(ctx, [[-60, 0.3, -87.9], [-30, 0.3, -87.9], [-30, 3.2, -87.9], [-60, 3.2, -87.9]], '#4a5a66');
        });
        for (var lx = -75; lx <= 75; lx += 30) {
          for (var lz = -12; lz > -80; lz -= 36) S.lamp(lx, lz, 10);
        }
        for (var bay = 0; bay < 5; bay++) {
          var base = -2 - bay * 18;
          [base - 2.75, base - 15.25].forEach(function (cz) {
            for (var sx = -88.65; sx < 88; sx += 2.7) {
              if (rand2() < 0.4) {
                S.car(sx + 1.35, cz, pick(rand2, ['#b03a2e', '#e5e7e9', '#1b2631', '#5d6d7e', '#2471a3', '#aab7b8', '#7d6608']), true);
              }
            }
          });
        }
        for (var i = 0; i < 6; i++) S.person(-30 + rand2() * 60, -10 - rand2() * 60, rand2);
      } else {
        // Mixed-use housing replaces the big-box store.
        var bx = -70;
        while (bx < 60) {
          var bw = 18 + rand2() * 10;
          S.building({ x0: bx, x1: Math.min(60, bx + bw), z0: -118, z1: -92, y0: 0, y1: 14 + rand2() * 12,
            color: pick(rand2, ['#d8c3a5', '#c7b299', '#e3d5c0', '#b5a48d']), seed: (rand2() * 1e9) | 0, shopfront: true,
            awning: '#3e6b3a' });
          bx += bw + 4;
        }
        // Solar canopy over the remaining parking, with EVs underneath.
        S.add(48, function (ctx) {
          for (var px = -86; px <= -48; px += 6) {
            strokeLine3D(ctx, [px, 0, -13], [px, 3.6, -13], '#5c6166', 4);
          }
        });
        S.add(47, function (ctx) {
          fillPoly3D(ctx, [[-88, 3.4, -6], [-46, 3.4, -6], [-46, 4.4, -20], [-88, 4.4, -20]], '#20375c');
          for (var gx = -88; gx < -46; gx += 2.1) {
            strokeLine3D(ctx, [gx, 3.4, -6], [gx, 4.4, -20], 'rgba(120,150,200,0.5)', 1);
          }
        });
        for (var ev = -86; ev < -48; ev += 5.4) {
          if (rand2() < 0.55) S.car(ev + 1.35, -10.5, pick(rand2, ['#e5e7e9', '#2471a3', '#1e8449']), true);
        }
        // Urban forest.
        for (var t = 0; t < 90; t++) {
          var tx = -88 + rand2() * 176, tz = -6 - rand2() * 78;
          var pdx = (tx - POND.x) / (POND.rx + 2), pdz = (tz - POND.z) / (POND.rz + 2);
          if (pdx * pdx + pdz * pdz < 1) continue;
          if (tx < -44 && tz > -22) continue;
          if (Math.abs(tz - (-24 + 6 * Math.sin(tx / 14))) < 3) continue;
          if (Math.abs(tx) < 6 && tz > -12) continue;
          S.tree(tx, tz, 7 + rand2() * 6, 2.2 + rand2() * 1.5);
        }
        for (var p = 0; p < 26; p++) {
          var ppx = -60 + rand2() * 120;
          S.person(ppx, -24 + 6 * Math.sin(ppx / 14) + (rand2() - 0.5) * 2, rand2);
        }
        for (var bk = 0; bk < 4; bk++) {
          var bz = -15 - rand2() * 60;
          S.bike(-10 + 4 * Math.sin(bz / 10), bz, rand2);
        }
      }
    }
  };

  // ---- Riverfront: highway and river in front of the viewer ----
  THEMES.river = {
    ground: function (x, z, fw, future, o) {
      var n = noiseAt(x, z, 6);
      if (z < -88) { setc(o, future ? C.grass : C.concreteDark); jitter(o, 16, n); return; }
      if (z < -80) { setc(o, future ? C.grassDark : C.concrete); jitter(o, 16, n); return; }
      var waterEdge = future ? -16 : -14;
      if (z < waterEdge) {
        if (future && x > -165 && x < -80 && z > -72 && z < -50) {
          // Floating solar.
          setc(o, C.solar);
          mixc(o, [130, 160, 210], Math.max(stripes(x, 2.2, 0.06, fw), stripes(z, 1.2, 0.06, fw)));
          return;
        }
        setc(o, future ? C.water : C.waterMurky);
        jitter(o, 16, smoothNoise(x * 0.5, z * 2));
        mixc(o, future ? [215, 238, 248] : [150, 150, 140], stripes(z + Math.sin(x * 0.4) * 0.4, 2.3, 0.04, fw) * 0.5);
        return;
      }
      if (!future) {
        if (z < -12) { setc(o, C.concreteDark); jitter(o, 10, n); return; }
        if (z < -2) {
          setc(o, C.asphalt); jitter(o, 14, n);
          var dash = ((x % 9) + 9) % 9 < 4.5 ? 1 : 0;
          mixc(o, C.white, dash * (lineCov(z + 4.5, 0.07, fw) + lineCov(z + 9.5, 0.07, fw)));
          return;
        }
        if (z < 2) { setc(o, C.concrete); jitter(o, 12, n); return; }
        setc(o, C.gravel); jitter(o, 26, noiseAt(x, z, 10));
        return;
      }
      if (z < -11) {
        // Wetland edge.
        var wn = smoothNoise(x * 0.6, z * 0.9);
        if (wn + (z + 16) * 0.08 < 0.55) { setc(o, C.water); jitter(o, 14, n); }
        else { setc(o, wn > 0.6 ? [96, 132, 58] : [120, 148, 70]); jitter(o, 26, noiseAt(x, z, 12)); }
        return;
      }
      if (z < -9) {
        setc(o, C.timber); jitter(o, 10, n);
        mixc(o, [110, 80, 52], stripes(x, 0.18, 0.012, fw));
        return;
      }
      if (z < -2) {
        if (Math.abs(z - (-5.5 + 0.8 * Math.sin(x / 9))) < 1.1) { setc(o, C.paversLight); jitter(o, 10, n); return; }
        setc(o, C.grass); jitter(o, 22, noiseAt(x, z, 8));
        return;
      }
      setc(o, C.pavers); jitter(o, 14, n);
      mixc(o, [150, 132, 110], Math.max(stripes(x, 0.6, 0.015, fw), stripes(z, 0.3, 0.015, fw)));
    },

    build: function (S, rand, rand2) {
      // Warehouses behind the viewer.
      var x = -200;
      while (x < 200) {
        var w = 25 + rand() * 25;
        S.building({ x0: x, x1: x + w - 3, z0: 8, z1: 40, y0: 0, y1: 8 + rand() * 7,
          color: pick(rand, ['#8f7f72', '#9d958a', '#7d8590', '#a68b74']), seed: (rand() * 1e9) | 0,
          winSpacing: 5 });
        x += w;
      }
      // City across the river.
      var fx = -320;
      while (fx < 320) {
        var fw = 14 + rand() * 20;
        S.building({ x0: fx, x1: fx + fw - 2, z0: -125, z1: -95, y0: 0, y1: 15 + rand() * (rand() < 0.2 ? 90 : 35),
          color: pick(rand, FACADES), seed: (rand() * 1e9) | 0 });
        fx += fw;
      }
      S.skyline(rand, 300, 480, 50, { maxH: 60 });

      if (!S.future) {
        S.chimney(120, -400, 90, true);
        S.add(1, function (ctx) {
          // Jersey barrier down the middle of the highway.
          fillPoly3D(ctx, [[-400, 0, -6.85], [400, 0, -6.85], [400, 0.8, -6.85], [-400, 0.8, -6.85]], '#b5b2aa');
        });
        S.add(0.5, function (ctx) {
          fillPoly3D(ctx, [[-400, 0, -11.9], [400, 0, -11.9], [400, 1.1, -11.9], [-400, 1.1, -11.9]], '#8f8c86');
        });
        [-3.25, -5.75, -8.25, -10.75].forEach(function (lane) {
          var cx = -200 + rand2() * 15;
          while (cx < 200) {
            S.car(cx, lane, pick(rand2, ['#b03a2e', '#e5e7e9', '#1b2631', '#5d6d7e', '#2471a3', '#aab7b8']));
            cx += 6 + rand2() * 14;
          }
        });
        S.boat(-80, -40, -55, '#7b3b2a', '#a59d90', false);
        for (var i = 0; i < 3; i++) S.person(-30 + rand2() * 60, -0.5 + rand2(), rand2);
      } else {
        S.chimney(120, -400, 90, false);
        for (var k = 0; k < 7; k++) {
          var a = (35 + k * 6) * Math.PI / 180;
          S.turbine(Math.sin(a) * 1600, -Math.cos(a) * 1600, 110, rand2() * TAU);
        }
        S.boat(-38, -18, -45, '#f2f1ec', '#dfe6ea', true);
        S.boat(40, 44, -35, '#e67e22', '#e67e22', false);
        for (var t = -120; t <= 120; t += 9) {
          if (Math.abs(t) < 4) continue;
          S.tree(t + rand2() * 3, -3 - rand2() * 1.2, 7 + rand2() * 4, 2.4 + rand2());
        }
        for (var r = 0; r < 70; r++) {
          var rx = -100 + rand2() * 200;
          var rz = -12 - rand2() * 4;
          if (Math.abs(rx) < 3) continue;
          S.reeds(rx, rz, rand2);
        }
        for (var p = 0; p < 24; p++) {
          var z = rand2() < 0.5 ? -10 + rand2() * 1.5 : 0.2 + rand2() * 1.5;
          var px = -50 + rand2() * 100;
          if (Math.abs(px) < 1.5) continue;
          S.person(px, z, rand2);
        }
        for (var b = 0; b < 5; b++) S.bike(-50 + rand2() * 100, -5.5 + 0.8 * Math.sin(b), rand2);
      }
    }
  };

  // ---------------------------------------------------------------------------
  // Public render functions
  // ---------------------------------------------------------------------------

  function makeCanvas(width) {
    W = width;
    H = width / 2;
    var canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    return canvas;
  }

  function drawLabel(ctx, text) {
    // Written on the ground behind the viewer so it never blocks the view.
    var x = W * (0.5 + 150 / 360);
    var y = H * 0.78;
    ctx.font = 'bold ' + Math.round(W / 110) + 'px sans-serif';
    var w = ctx.measureText(text).width + 40;
    ctx.fillStyle = 'rgba(0,0,0,0.55)';
    ctx.fillRect(x - w / 2, y - W / 120, w, W / 70);
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, x, y);
  }

  function render(opts) {
    var theme = THEMES[opts.theme] || THEMES.street;
    var era = opts.era === 'future' ? 'future' : 'now';
    var seed = typeof opts.seed === 'number' ? opts.seed : hashString(String(opts.seed || 'futurecity'));
    var canvas = makeCanvas(opts.width || 4096);
    var ctx = canvas.getContext('2d');

    paintSky(ctx, era, mulberry32(seed ^ 0x51a7));
    paintGround(ctx, theme, era);

    var scene = new Scene(ctx, era, seed);
    theme.build(scene, mulberry32(seed), mulberry32(seed ^ (era === 'future' ? 0x2040 : 0x2026)));
    scene.paint();

    if (era === 'now') {
      // Haze over everything for the smoggy present.
      ctx.fillStyle = 'rgba(190,180,160,0.10)';
      ctx.fillRect(0, 0, W, H);
    }
    if (opts.label) drawLabel(ctx, opts.label);
    return canvas;
  }

  // Night-to-dawn backdrop for the map/hub scene.
  function renderHub(opts) {
    var canvas = makeCanvas((opts && opts.width) || 2048);
    var ctx = canvas.getContext('2d');
    var g = ctx.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, '#050b16');
    g.addColorStop(0.42, '#10304a');
    g.addColorStop(0.5, '#2a6b6b');
    g.addColorStop(0.52, '#0b1a22');
    g.addColorStop(1, '#04080c');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
    var r = mulberry32(7);
    ctx.fillStyle = '#ffffff';
    for (var i = 0; i < 500; i++) {
      var sy = r() * H * 0.4;
      ctx.globalAlpha = 0.3 + r() * 0.7;
      ctx.fillRect(r() * W, sy, 1.5, 1.5);
    }
    ctx.globalAlpha = 1;
    // Glowing city silhouette on the horizon.
    var x = 0;
    while (x < W) {
      var w = 8 + r() * 30;
      var h = 6 + r() * 60 * (r() < 0.1 ? 2.5 : 1);
      ctx.fillStyle = '#08141c';
      ctx.fillRect(x, H / 2 - h, w, h + 2);
      ctx.fillStyle = 'rgba(120,230,190,0.6)';
      for (var k = 0; k < h / 10; k++) {
        if (r() < 0.35) ctx.fillRect(x + 2 + r() * (w - 4), H / 2 - h + 4 + k * 9, 2, 2);
      }
      x += w + r() * 6;
    }
    return canvas;
  }

  global.FutureCity = global.FutureCity || {};
  global.FutureCity.Placeholder = {
    render: render,
    renderHub: renderHub,
    themes: Object.keys(THEMES),
    hashString: hashString
  };
})(window);
