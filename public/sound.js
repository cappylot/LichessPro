/** Plays Lichess's sounds through Web Audio, so they start without a delay. */
import { SOUND_NAMES, soundUrl } from './catalog.js';
import { prefs } from './prefs.js';

const buffers = new Map(); // url -> Promise<AudioBuffer>
let context = null;

const audio = () => (context ??= new AudioContext({ latencyHint: 'interactive' }));
export const soundOn = () => prefs.sound !== 'silent' && prefs.volume > 0;

function load(name, set = prefs.sound) {
  const url = soundUrl(set, name);
  if (!buffers.has(url)) {
    const loading = fetch(url).then(async (res) => {
      if (!res.ok) throw new Error(`${url} failed (${res.status})`);
      return audio().decodeAudioData(await res.arrayBuffer());
    });
    loading.catch(() => buffers.delete(url)); // so it is tried again next time
    buffers.set(url, loading);
  }
  return buffers.get(url);
}

/** Fetch a whole set ahead of time. Rejects if any of it is unavailable. */
export async function loadSounds(set) {
  if (set !== 'silent') await Promise.all(SOUND_NAMES.map((name) => load(name, set)));
}

/** Never rejects: a missing sound must not get in the way of a game. */
export async function play(name) {
  if (!soundOn()) return;
  try {
    const buffer = await load(name);
    // Browsers hold audio back until the page has been clicked. Sounds from
    // before then are dropped, rather than all played at once later on.
    if (audio().state !== 'running') return;
    const source = audio().createBufferSource();
    const gain = audio().createGain();
    gain.gain.value = prefs.volume;
    source.buffer = buffer;
    source.connect(gain).connect(audio().destination);
    source.start();
  } catch (err) {
    console.warn(`Sound unavailable: ${err.message}`);
  }
}

for (const type of ['pointerdown', 'pointerup', 'keydown']) {
  window.addEventListener(type, () => soundOn() && audio().state === 'suspended' && audio().resume(), {
    capture: true,
    passive: true,
  });
}
