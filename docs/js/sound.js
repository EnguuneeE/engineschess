// Real audio sample player (Web Audio API buffer pool for zero-latency playback) + subtle Web Audio accents
const SOUND_URLS = {
  move: './assets/sounds/Move.mp3',
  capture: './assets/sounds/Capture.mp3',
  notify: './assets/sounds/GenericNotify.mp3',
  confirm: './assets/sounds/Confirmation.mp3',
  error: './assets/sounds/Error.mp3',
};

class SoundManager {
  constructor() {
    this.ctx = null;
    this.enabled = true;
    this.buffers = new Map();
    this.loading = false;
  }

  _ensureCtx() {
    if (!this.enabled) return null;
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx) this.ctx = new AudioCtx();
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    if (this.ctx && !this.loading && this.buffers.size === 0) {
      this._preloadAll();
    }
    return this.ctx;
  }

  async _preloadAll() {
    if (!this.ctx || this.loading) return;
    this.loading = true;
    await Promise.all(
      Object.entries(SOUND_URLS).map(async ([key, url]) => {
        try {
          const res = await fetch(url);
          if (!res.ok) return;
          const arr = await res.arrayBuffer();
          const decoded = await this.ctx.decodeAudioData(arr);
          this.buffers.set(key, decoded);
        } catch {
          // Fallback to HTML Audio if decode fails
        }
      })
    );
  }

  _playSample(key, delaySec = 0, volume = 0.85, playbackRate = 1.0) {
    const ctx = this._ensureCtx();
    if (!ctx) return false;

    const buf = this.buffers.get(key);
    if (buf) {
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.playbackRate.value = playbackRate;
      const gain = ctx.createGain();
      gain.gain.value = volume;
      src.connect(gain);
      gain.connect(ctx.destination);
      src.start(ctx.currentTime + delaySec);
      return true;
    }

    // Immediate fallback via HTML5 Audio while Web Audio buffers are still decoding
    const url = SOUND_URLS[key];
    if (url) {
      const playHtml = () => {
        const a = new Audio(url);
        a.volume = Math.min(1, volume);
        a.playbackRate = playbackRate;
        a.play().catch(() => {});
      };
      if (delaySec > 0) setTimeout(playHtml, delaySec * 1000);
      else playHtml();
      return true;
    }
    return false;
  }

  _tone(freq, startOffset, duration, gainVal = 0.12, type = 'triangle') {
    const ctx = this._ensureCtx();
    if (!ctx) return;
    const now = ctx.currentTime + startOffset;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    gain.gain.setValueAtTime(gainVal, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + duration);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + duration);
  }

  unlock() {
    this._ensureCtx();
  }

  playMove() {
    this._playSample('move', 0, 0.9, 1.0);
  }

  playPremove() {
    this._playSample('move', 0, 0.72, 1.18);
  }

  playPremoveCancel() {
    this._playSample('error', 0, 0.45, 1.0);
  }

  playCapture() {
    this._playSample('capture', 0, 0.95, 1.0);
  }

  playCastle() {
    this._playSample('move', 0, 0.85, 0.96);
    this._playSample('move', 0.1, 0.85, 1.08);
  }

  playCheck() {
    this._playSample('capture', 0, 0.85, 1.05);
    this._tone(740, 0.02, 0.15, 0.11, 'sine');
    this._tone(554.37, 0.09, 0.18, 0.1, 'sine');
  }

  playPromote() {
    this._playSample('confirm', 0, 0.9, 1.05);
    this._tone(523.25, 0.02, 0.14, 0.1, 'triangle');
    this._tone(659.25, 0.08, 0.14, 0.1, 'triangle');
    this._tone(783.99, 0.14, 0.2, 0.11, 'triangle');
  }

  playGameStart() {
    this._playSample('notify', 0, 0.85, 1.0);
  }

  playGameEnd(outcome = 'draw') {
    this._playSample('notify', 0, 0.8, 1.0);
    const chords = {
      win: [523.25, 659.25, 783.99, 1046.5],
      lose: [392.0, 349.23, 311.13],
      draw: [440, 440],
    };
    const notes = chords[outcome] || chords.draw;
    notes.forEach((f, idx) => this._tone(f, 0.06 + idx * 0.09, 0.26, 0.1, 'triangle'));
  }
}

export const sound = new SoundManager();
