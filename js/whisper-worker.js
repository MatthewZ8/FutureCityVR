/*
 * whisper-worker.js (module worker)
 *
 * On-device speech to text with Whisper via transformers.js. Runs off the main
 * thread so VR keeps rendering smoothly. The library comes from a CDN and the
 * model (whisper-tiny.en, ~40 MB) from the Hugging Face hub; the browser caches
 * both after the first use.
 *
 * Messages in:  { type: 'load' } | { type: 'transcribe', id, audio: Float32Array (16 kHz mono) }
 * Messages out: { type: 'progress', file, loaded, total } | { type: 'ready' }
 *               { type: 'result', id, text } | { type: 'error', id?, message }
 */
import { pipeline, env } from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3';

const MODEL = 'Xenova/whisper-tiny.en';
env.allowLocalModels = false;

let loading = null;

function load() {
  if (!loading) {
    loading = pipeline('automatic-speech-recognition', MODEL, {
      progress_callback: (p) => {
        if (p.status === 'progress') {
          self.postMessage({ type: 'progress', file: p.file, loaded: p.loaded, total: p.total });
        }
      }
    }).then((asr) => {
      self.postMessage({ type: 'ready' });
      return asr;
    }).catch((err) => {
      loading = null; // allow a retry
      throw err;
    });
  }
  return loading;
}

self.onmessage = async (evt) => {
  const m = evt.data;
  try {
    if (m.type === 'load') {
      await load();
    } else if (m.type === 'transcribe') {
      const asr = await load();
      const out = await asr(m.audio);
      self.postMessage({ type: 'result', id: m.id, text: (out && out.text) || '' });
    }
  } catch (err) {
    self.postMessage({ type: 'error', id: m.id, message: (err && err.message) || String(err) });
  }
};
