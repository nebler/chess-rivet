const soundKey = "chess-rivet:sound";
let sound = true;
let audio: AudioContext | undefined;
try { sound = localStorage.getItem(soundKey) !== "off"; } catch { /* Optional preference. */ }

function unlock() {
  if (!sound || typeof AudioContext === "undefined") return;
  try {
    audio ??= new AudioContext({ latencyHint: "interactive" });
    if (audio.state === "suspended") void audio.resume().catch(() => {});
  } catch { /* Audio may be disabled by the browser. */ }
}

export function playSound(kind: "move" | "capture" | "correct" | "miss" | "timeout") {
  const ctx = audio;
  if (!sound || !ctx) return;
  const start = ctx.currentTime;
  const note = (hz: number, after: number, duration: number, volume: number, end = hz) => {
    const at = start + after;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.frequency.setValueAtTime(hz, at);
    osc.frequency.exponentialRampToValueAtTime(end, at + duration);
    gain.gain.setValueAtTime(0, at);
    gain.gain.linearRampToValueAtTime(volume, at + 0.002);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + duration);
    osc.connect(gain).connect(ctx.destination);
    osc.start(at);
    osc.stop(at + duration);
  };
  if (kind === "move" || kind === "capture") {
    const pitch = kind === "move" ? 525 : 375;
    if (kind === "capture") note(960, 0, 0.043, 0.11, 460);
    const delay = kind === "move" ? 0 : 0.028;
    note(pitch, delay, 0.097, 0.21, pitch * .55);
    note(pitch * 2.71, delay, 0.048, 0.074, pitch * 1.8);
    note(pitch * 5.3, delay, 0.023, 0.04);
  } else if (kind === "correct") {
    note(659, .065, .14, .065);
    note(988, .13, .22, .06);
  } else if (kind === "miss") note(330, .07, .19, .09, 196);
  else { note(392, 0, .13, .08); note(294, .115, .2, .08); }
}

export function moveSound(san: string) { playSound(san.includes("x") ? "capture" : "move"); }

export function boardTools() {
  document.addEventListener("pointerdown", unlock, true);
  document.addEventListener("keydown", unlock, true);
  const tools = document.createElement("div");
  tools.className = "board-tools";
  const tool = (label: string, icon: string, title: string) => {
    const button = document.createElement("button");
    button.type = "button";
    button.title = title;
    button.innerHTML = '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' + icon + '</svg>';
    button.append(label);
    tools.append(button);
    return button;
  };
  const draw = tool("Draw", '<path d="M4 20 20 4M8 4h12v12"/>', "Draw an arrow by dragging or pressing Enter on two squares. Tap or choose the same square twice to circle it.");
  const clear = tool("Clear", '<path d="m3 14 10-10 8 8-8 8H9zM8 9l8 8M12 20h9"/>', "Clear drawings (Esc)");
  const speaker = tool("Sound", '<path d="M3 9h4l6-5v16l-6-5H3z"/><path class="waves" d="M16 8q4 4 0 8m3-11q6 7 0 14"/><path class="mute" d="m16 9 6 6m0-6-6 6"/>', "Toggle move and puzzle sounds");
  draw.setAttribute("aria-description", draw.title);
  const mode = (on: boolean) => {
    draw.setAttribute("aria-pressed", String(on));
    document.documentElement.toggleAttribute("data-drawing", on);
    if (!on) for (const board of document.querySelectorAll(".bd,.an-stage")) board.dispatchEvent(new Event("end-drawing"));
  };
  mode(false);
  draw.onclick = () => mode(draw.getAttribute("aria-pressed") !== "true");
  clear.onclick = () => {
    for (const board of document.querySelectorAll(".bd,.an-stage")) board.dispatchEvent(new Event("clear-marks"));
    mode(false);
  };
  document.addEventListener("keydown", event => { if (event.key === "Escape") clear.click(); });
  speaker.setAttribute("aria-pressed", String(sound));
  speaker.onclick = () => {
    sound = !sound;
    speaker.setAttribute("aria-pressed", String(sound));
    try { localStorage.setItem(soundKey, sound ? "on" : "off"); } catch { /* optional */ }
    if (sound) { unlock(); playSound("move"); }
  };
  return tools;
}
