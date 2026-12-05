/*
 * panorama-loader.js
 *
 * Turns a location's config into ready-to-use images:
 *   - loads the real 360° photo if the file exists
 *   - otherwise draws a placeholder with FutureCity.Placeholder
 *   - makes a small thumbnail (the forward-facing part) for the map cards
 *
 * Images (<img>) and generated placeholders (<canvas>) are kept in a hidden
 * container so A-Frame can use them with a "#id" selector.
 */
(function (global) {
  'use strict';

  const FC = (global.FutureCity = global.FutureCity || {});
  let container = null;

  function holder() {
    if (!container) {
      container = document.createElement('div');
      container.id = 'futurecity-images';
      container.style.display = 'none';
      document.body.appendChild(container);
    }
    return container;
  }

  function loadImage(url) {
    return new Promise((resolve) => {
      if (!url) return resolve(null);
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => resolve(null);
      img.src = url;
    });
  }

  function register(el, id) {
    el.id = id;
    holder().appendChild(el);
    return '#' + id;
  }

  // The middle 90° x 45° of an equirectangular image = what you see straight ahead.
  function makeThumbnail(source) {
    const canvas = document.createElement('canvas');
    canvas.width = 1024;
    canvas.height = 512;
    const w = source.naturalWidth || source.width;
    const h = source.naturalHeight || source.height;
    canvas.getContext('2d').drawImage(source, w * 0.375, h * 0.375, w * 0.25, h * 0.25, 0, 0, 1024, 512);
    return canvas;
  }

  FC.Panoramas = {
    /**
     * @param {object} loc   location from locations.json
     * @param {'now'|'future'} era
     * @param {{width:number}} options  size of generated placeholders
     * @returns {Promise<{src:string, thumb:string, placeholder:boolean}>}
     */
    async prepare(loc, era, options) {
      const eraCfg = loc[era] || {};
      const id = 'pano-' + loc.id + '-' + era;
      let source = await loadImage(eraCfg.image);
      let placeholder = false;
      if (source) {
        // Decode now so switching to 2040 later doesn't stall.
        // (Capped at a few seconds: a background tab may never finish decoding.)
        if (source.decode) {
          await Promise.race([source.decode().catch(() => {}), new Promise((r) => setTimeout(r, 4000))]);
        }
      } else {
        if (eraCfg.image) console.info('[FutureCity] ' + eraCfg.image + ' not found, using a placeholder.');
        source = FC.Placeholder.render({
          theme: loc.placeholder,
          era: era,
          seed: loc.id,
          width: options.width,
          label: 'PLACEHOLDER - put your 360 photo at ' + (eraCfg.image || 'the "image" path in locations.json')
        });
        placeholder = true;
      }
      const thumb = makeThumbnail(source);
      return { src: register(source, id), thumb: register(thumb, id + '-thumb'), placeholder };
    },

    async prepareHub() {
      return register(FC.Placeholder.renderHub({ width: 2048 }), 'pano-hub');
    }
  };
})(window);
