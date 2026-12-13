// A soft two-note "blip" for incoming messages, made with the Web Audio API, so there is no sound
// file to load over the LAN. Can be turned off in Settings (a preference that survives logout).
import { useCallback, useState } from "react";
import { loadJSON, prefKey, saveJSON } from "../realtime/storage";

const KEY = prefKey("sounds");
let ctx = null;

export const soundsOn = () => loadJSON(KEY, true);

export function useSoundsSetting() {
  const [on, setOn] = useState(soundsOn);
  const set = useCallback((value) => { saveJSON(KEY, value); setOn(value); }, []);
  return [on, set];
}

// Browsers only allow sound after the user has tapped the page once; until then this is silent.
export function playBlip({ quiet = false } = {}) {
  if (!soundsOn()) return;
  if (navigator.userActivation && !navigator.userActivation.hasBeenActive) return; // no tap yet
  try {
    ctx ??= new (window.AudioContext || window.webkitAudioContext)();
    if (ctx.state === "suspended") ctx.resume();
    const start = ctx.currentTime + 0.01;
    const peak = quiet ? 0.035 : 0.08;
    [[740, 0], [1110, 0.075]].forEach(([freq, offset]) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0, start + offset);
      gain.gain.linearRampToValueAtTime(peak, start + offset + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + offset + 0.16);
      osc.connect(gain).connect(ctx.destination);
      osc.start(start + offset);
      osc.stop(start + offset + 0.18);
    });
  } catch {
    /* no audio on this device: stay silent */
  }
}
