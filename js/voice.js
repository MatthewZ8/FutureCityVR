/*
 * voice.js
 *
 * Speech to text for the urban planner, with two engines:
 *
 *  - "native": the browser's SpeechRecognition (desktop Chrome / Edge).
 *  - "whisper": records the microphone and transcribes it on the device with
 *    Whisper (transformers.js, see whisper-worker.js). Used on the Quest,
 *    whose browser has no working SpeechRecognition. The model (~40 MB) is
 *    downloaded the first time and cached by the browser after that.
 *
 *   const voice = new FutureCity.Voice({ onState, onPartial, onFinal, onError, onNotice });
 *   voice.toggle();   // start listening, or stop and transcribe
 *
 * States: idle -> starting -> listening -> transcribing -> idle
 */
(function (global) {
  'use strict';

  const FC = (global.FutureCity = global.FutureCity || {});
  const NativeSR = global.SpeechRecognition || global.webkitSpeechRecognition;
  const IS_QUEST = /OculusBrowser|Quest/i.test(navigator.userAgent);
  const TARGET_RATE = 16000;     // Whisper expects 16 kHz mono
  const SPEECH_RMS = 0.02;       // loudness that counts as speech
  const END_SILENCE_S = 1.3;     // stop after this much quiet following speech
  const MAX_RECORD_S = 12;

  // Linear resampling is plenty for speech recognition.
  function resample(data, fromRate, toRate) {
    if (fromRate === toRate) return data;
    const ratio = fromRate / toRate;
    const out = new Float32Array(Math.floor(data.length / ratio));
    for (let i = 0; i < out.length; i++) {
      const pos = i * ratio;
      const k = Math.floor(pos);
      const frac = pos - k;
      out[i] = data[k] * (1 - frac) + (data[k + 1] || 0) * frac;
    }
    return out;
  }

  function concat(chunks) {
    const total = chunks.reduce((n, c) => n + c.length, 0);
    const out = new Float32Array(total);
    let offset = 0;
    chunks.forEach((c) => { out.set(c, offset); offset += c.length; });
    return out;
  }

  // Whisper sometimes returns markers like "[BLANK_AUDIO]" or "(wind blowing)".
  function cleanTranscript(text) {
    return String(text || '').replace(/\[[^\]]*\]|\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim();
  }

  class Voice {
    constructor(handlers) {
      this.h = handlers || {};
      this.mode = NativeSR && !IS_QUEST ? 'native' : 'whisper';
      this.state = 'idle';
      this.modelProgress = null; // 0..1 while the Whisper model downloads
      this.modelReady = false;
      this.pending = new Map();
      this.nextId = 1;
    }

    get supported() {
      if (this.mode === 'native') return true;
      return !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && global.Worker);
    }

    setState(state) {
      this.state = state;
      if (this.h.onState) this.h.onState(state);
    }

    toggle() {
      if (this.state === 'listening') this.stop();
      else if (this.state === 'idle') this.start();
    }

    start() {
      if (!this.supported) {
        this.error('Voice input is not available in this browser. Type your idea instead.');
        return;
      }
      if (this.mode === 'native') this.startNative();
      else this.startRecording();
    }

    stop() {
      if (this.mode === 'native') {
        if (this.rec) this.rec.stop();
      } else {
        this.finishRecording();
      }
    }

    error(message) {
      if (this.h.onError) this.h.onError(message);
    }

    // --- native SpeechRecognition ---------------------------------------------

    startNative() {
      const rec = new NativeSR();
      rec.lang = 'en-CA';
      rec.interimResults = true;
      rec.continuous = false;
      rec.maxAlternatives = 1;
      let finalText = '';
      let failed = false;

      rec.onresult = (evt) => {
        let interim = '';
        for (let i = evt.resultIndex; i < evt.results.length; i++) {
          const r = evt.results[i];
          if (r.isFinal) finalText += r[0].transcript;
          else interim += r[0].transcript;
        }
        if (this.h.onPartial) this.h.onPartial((finalText + ' ' + interim).trim());
      };
      rec.onerror = (evt) => {
        failed = true;
        if (['network', 'service-not-allowed', 'language-not-supported', 'audio-capture'].includes(evt.error)) {
          // The browser has the API but no working speech service: use Whisper instead.
          this.mode = 'whisper';
          if (this.h.onNotice) this.h.onNotice('Built-in speech recognition is unavailable here (' + evt.error + '). Switched to on-device Whisper: press Talk again.');
        } else if (evt.error === 'not-allowed') {
          this.error('Microphone permission was denied. Allow the microphone for this site and try again.');
        } else if (evt.error === 'no-speech') {
          this.error("I didn't hear anything. Press Talk and speak after the tone.");
        } else if (evt.error !== 'aborted') {
          this.error('Speech recognition error: ' + evt.error);
        }
      };
      rec.onend = () => {
        this.rec = null;
        this.setState('idle');
        const text = finalText.trim();
        if (!failed && text && this.h.onFinal) this.h.onFinal(text);
      };

      this.rec = rec;
      this.setState('listening');
      try {
        rec.start();
      } catch (e) {
        this.rec = null;
        this.setState('idle');
        this.error('Could not start speech recognition: ' + e.message);
      }
    }

    // --- Whisper (recording + on-device transcription) --------------------------

    // Start downloading the model early so the first answer is quick.
    preload() {
      if (this.mode !== 'whisper' || !this.supported) return;
      this.ensureWorker();
    }

    ensureWorker() {
      if (this.worker) return;
      this.worker = new Worker('js/whisper-worker.js', { type: 'module' });
      const files = {};
      this.worker.onmessage = (evt) => {
        const m = evt.data;
        if (m.type === 'progress') {
          files[m.file] = { loaded: m.loaded || 0, total: m.total || 0 };
          const sum = Object.values(files).reduce((a, f) => ({ loaded: a.loaded + f.loaded, total: a.total + f.total }), { loaded: 0, total: 0 });
          this.modelProgress = sum.total ? sum.loaded / sum.total : null;
          if (this.h.onState) this.h.onState(this.state);
        } else if (m.type === 'ready') {
          this.modelReady = true;
          this.modelProgress = null;
          if (this.h.onState) this.h.onState(this.state);
        } else if (m.type === 'result' || m.type === 'error') {
          const job = this.pending.get(m.id);
          if (job) {
            this.pending.delete(m.id);
            if (m.type === 'result') job.resolve(m.text);
            else job.reject(new Error(m.message));
          } else if (m.type === 'error') {
            this.modelProgress = null;
            this.error('The speech model could not load: ' + m.message);
          }
        }
      };
      this.worker.onerror = (evt) => {
        this.error('The speech model could not start (' + (evt.message || 'worker error') + '). Check the internet connection.');
      };
      this.worker.postMessage({ type: 'load' });
    }

    transcribe(audio) {
      this.ensureWorker();
      const id = this.nextId++;
      return new Promise((resolve, reject) => {
        this.pending.set(id, { resolve, reject });
        this.worker.postMessage({ type: 'transcribe', id, audio }, [audio.buffer]);
      });
    }

    async startRecording() {
      this.setState('starting');
      this.ensureWorker();
      try {
        this.stream = await navigator.mediaDevices.getUserMedia({
          audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true }
        });
      } catch (e) {
        this.setState('idle');
        this.error(e.name === 'NotAllowedError'
          ? 'Microphone permission was denied. Allow the microphone for this site and try again.'
          : 'No microphone available (' + (e.message || e.name) + ').');
        return;
      }

      const AC = global.AudioContext || global.webkitAudioContext;
      this.ctx = this.ctx || new AC();
      await this.ctx.resume();
      const src = this.ctx.createMediaStreamSource(this.stream);
      // ScriptProcessor is old but works everywhere, including the Quest Browser.
      const proc = this.ctx.createScriptProcessor(4096, 1, 1);
      const rate = this.ctx.sampleRate;
      const chunks = [];
      let heard = false;
      let quiet = 0;
      let elapsed = 0;

      proc.onaudioprocess = (evt) => {
        const data = evt.inputBuffer.getChannelData(0);
        chunks.push(new Float32Array(data));
        let sum = 0;
        for (let i = 0; i < data.length; i++) sum += data[i] * data[i];
        const rms = Math.sqrt(sum / data.length);
        const dt = data.length / rate;
        elapsed += dt;
        if (rms > SPEECH_RMS) { heard = true; quiet = 0; } else if (heard) quiet += dt;
        if (this.h.onLevel) this.h.onLevel(rms);
        if ((heard && quiet > END_SILENCE_S) || elapsed > MAX_RECORD_S) this.finishRecording();
      };
      src.connect(proc);
      proc.connect(this.ctx.destination); // outputs silence; needed for processing to run

      this.recording = { src, proc, chunks, rate, heardRef: () => heard };
      this.setState('listening');
    }

    finishRecording() {
      if (this.state !== 'listening' || !this.recording) return;
      const { src, proc, chunks, rate, heardRef } = this.recording;
      this.recording = null;
      proc.onaudioprocess = null;
      src.disconnect();
      proc.disconnect();
      this.stream.getTracks().forEach((t) => t.stop());

      const audio = resample(concat(chunks), rate, TARGET_RATE);
      if (!heardRef() || audio.length < TARGET_RATE * 0.4) {
        this.setState('idle');
        this.error("I didn't hear anything. Press Talk and speak clearly, close to the headset.");
        return;
      }
      this.setState('transcribing');
      this.transcribe(audio)
        .then((text) => {
          this.setState('idle');
          text = cleanTranscript(text);
          if (text && this.h.onFinal) this.h.onFinal(text);
          else this.error("Sorry, I didn't catch that. Try again?");
        })
        .catch((err) => {
          this.setState('idle');
          this.error('Speech-to-text failed: ' + err.message);
        });
    }
  }

  FC.Voice = Voice;
})(window);
