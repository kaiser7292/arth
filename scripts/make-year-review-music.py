"""
Year in Review music - "Bahi", an original piece composed in code, so the app ships no
third-party audio.

    python scripts/make-year-review-music.py            the app's loop: assets/audio/year-review-loop.wav
    python scripts/make-year-review-music.py --promo    a version with an ending, for the promo video:
                                                        build-output/promo/year-review-promo-music.wav (stereo, 44.1 kHz)

D minor, 112 BPM, 32 bars (about 69 seconds), in four sections of eight bars:
  A  a tanpura-style drone, a santoor-like plucked figure with echoes, a soft pad
  B  tabla-style percussion, shaker, sub bass; the pad breathes with the beat
  C  a bansuri-style flute melody
  D  the full band: kick on every beat, claps, the melody an octave up, a lift into the top
Chords: Dm9 - Bbmaj7 - Fmaj7 - C(add9), with Gm9 opening the last section. The loop is made
circularly (reverb and echoes wrap round the end), so it repeats without a seam. Everything is
synthesised with numpy: no samples.
"""

import os
import sys
import wave

import numpy as np

PROMO = "--promo" in sys.argv
SR = 44100 if PROMO else 24000
BPM = 112
BEAT = 60 / BPM
BAR = BEAT * 4
rng = np.random.default_rng(2026)

# Bar plan: one section letter per bar. The promo opens on the drone, builds fast, and ends.
if PROMO:
    PLAN = ["A"] * 2 + ["B"] * 4 + ["C"] * 8 + ["D"] * 4
    TAIL = 4.0
else:
    PLAN = ["A"] * 8 + ["B"] * 8 + ["C"] * 8 + ["D"] * 8
    TAIL = 0.0
BARS = len(PLAN)
LENGTH = int(SR * (BAR * BARS + TAIL))
LOOP = not PROMO


def midi(n):
    return 440.0 * 2 ** ((n - 69) / 12)


def t_of(n):
    return np.arange(n) / SR


class Bus:
    """One instrument's track. Notes ringing past the end wrap round (loop) or are cut (promo)."""

    def __init__(self):
        self.x = np.zeros(LENGTH)

    def add(self, sig, start_s, gain=1.0):
        i = int(round(start_s * SR))
        n = len(sig)
        if LOOP:
            i %= LENGTH
            end = i + n
            if end <= LENGTH:
                self.x[i:end] += sig * gain
            else:
                k = LENGTH - i
                self.x[i:] += sig[:k] * gain
                rest = sig[k:]
                while len(rest):
                    m = min(len(rest), LENGTH)
                    self.x[:m] += rest[:m] * gain
                    rest = rest[m:]
        else:
            if i >= LENGTH:
                return
            end = min(LENGTH, i + n)
            self.x[i:end] += sig[: end - i] * gain


def env_adsr(n, a=0.005, d=0.1, s=0.7, r=0.2):
    t = t_of(n)
    dur = n / SR
    e = np.ones(n) * s
    e[t < a] = t[t < a] / a
    m = (t >= a) & (t < a + d)
    e[m] = 1 - (1 - s) * (t[m] - a) / d
    rel = t > dur - r
    e[rel] *= np.clip((dur - t[rel]) / r, 0, 1)
    return e


def fft_filter(x, lo=None, hi=None, circular=LOOP):
    """Gentle low/high-pass in the frequency domain (the whole array at once; wraps round, which a loop wants)."""
    n = len(x)
    X = np.fft.rfft(x)
    f = np.fft.rfftfreq(n, 1 / SR)
    g = np.ones_like(f)
    if hi:
        g *= 1 / np.sqrt(1 + (f / hi) ** 4)
    if lo:
        g *= 1 / np.sqrt(1 + (lo / np.maximum(f, 1e-3)) ** 4)
    return np.fft.irfft(X * g, n)


# ── Instruments ──


def santoor(note, dur=1.6, bright=1.0):
    """A hammered string: bright attack, slightly stretched partials, highs dying first."""
    n = int(SR * dur)
    t = t_of(n)
    f0 = midi(note)
    sig = np.zeros(n)
    for h in range(1, 9):
        fh = f0 * h * (1 + 0.0007 * h * h)
        if fh > SR / 2.2:
            break
        amp = (1 / h ** 0.9) * (bright if h > 2 else 1)
        decay = 2.2 + 1.8 * h
        # Two strings per course, a hair apart: the santoor's shimmer.
        sig += amp * np.exp(-decay * t) * (np.sin(2 * np.pi * fh * t) + 0.7 * np.sin(2 * np.pi * fh * 1.0018 * t + 0.3))
    click = rng.standard_normal(n) * np.exp(-t * 900) * 0.25
    return (sig + click) * np.minimum(1, t / 0.002)


def tanpura(note, dur):
    """A drone string with the buzzing bridge: many partials, each swelling at its own pace."""
    n = int(SR * dur)
    t = t_of(n)
    f0 = midi(note)
    sig = np.zeros(n)
    for h in range(1, 18):
        fh = f0 * h
        if fh > SR / 2.5:
            break
        swell = 0.5 + 0.5 * np.sin(2 * np.pi * (0.13 + 0.05 * h) * t + h)
        sig += (1 / h ** 0.7) * swell * np.sin(2 * np.pi * fh * t + rng.uniform(0, 6.28))
    return sig * np.exp(-0.35 * t) * np.minimum(1, t / 0.03)


def pad(notes, dur, detune=0.004, seed=0):
    """Warm chord: detuned soft saws (few partials), slow attack and release."""
    n = int(SR * dur)
    t = t_of(n)
    r = np.random.default_rng(seed)
    sig = np.zeros(n)
    for note in notes:
        f0 = midi(note)
        for d in (-detune, 0, detune):
            ph = r.uniform(0, 6.28)
            for h in range(1, 7):
                sig += (1 / h ** 1.3) * np.sin(2 * np.pi * f0 * (1 + d) * h * t + ph * h)
    sig /= len(notes) * 3
    return sig * env_adsr(n, a=0.6, d=0.5, s=0.85, r=0.8)


def bass(note, dur):
    n = int(SR * dur)
    t = t_of(n)
    f0 = midi(note)
    sig = np.sin(2 * np.pi * f0 * t) + 0.25 * np.sin(4 * np.pi * f0 * t) + 0.08 * np.sin(6 * np.pi * f0 * t)
    return np.tanh(1.4 * sig) * env_adsr(n, a=0.008, d=0.2, s=0.8, r=0.08)


def flute(notes, gain_env=None):
    """A bansuri-style line: sine with soft overtones, breath, vibrato that grows into long notes,
    and a short glide between notes. `notes` is [(midi, start_beat, beats)] in one phrase."""
    start = notes[0][1]
    end = max(s + b for _, s, b in notes)
    n = int(SR * (end - start) * BEAT + SR * 0.4)
    t = t_of(n)
    freq = np.zeros(n)
    amp = np.zeros(n)
    for k, (note, s, b) in enumerate(notes):
        i0 = int((s - start) * BEAT * SR)
        i1 = int((s - start + b) * BEAT * SR)
        f = midi(note)
        prev = midi(notes[k - 1][0]) if k else f
        glide = min(int(0.06 * SR), i1 - i0)
        seg = np.full(i1 - i0, f)
        seg[:glide] = np.linspace(prev, f, glide)
        freq[i0:i1] = seg
        a = np.ones(i1 - i0)
        a[: int(0.04 * SR)] = np.linspace(0.55, 1, int(0.04 * SR))[: len(a)]
        a[-int(0.03 * SR):] *= np.linspace(1, 0.75, int(0.03 * SR))[: len(a[-int(0.03 * SR):])]
        amp[i0:i1] = a
    last = int((end - start) * BEAT * SR)
    freq[last:] = freq[last - 1]
    amp[last:] = np.linspace(amp[last - 1], 0, n - last)
    # Vibrato comes in a little after each note starts.
    vib_depth = np.zeros(n)
    for _, s, b in notes:
        i0 = int((s - start) * BEAT * SR)
        i1 = int((s - start + b) * BEAT * SR)
        ramp = np.clip((t_of(i1 - i0) - 0.18) / 0.4, 0, 1) * 0.006
        vib_depth[i0:i1] = ramp
    freq = freq * (1 + vib_depth * np.sin(2 * np.pi * 5.2 * t))
    phase = 2 * np.pi * np.cumsum(freq) / SR
    tone = np.sin(phase) + 0.18 * np.sin(2 * phase) + 0.06 * np.sin(3 * phase)
    breath = fft_filter(rng.standard_normal(n), lo=1500, hi=5000, circular=False) * 0.12
    sm = np.convolve(amp, np.ones(int(0.01 * SR)) / int(0.01 * SR), mode="same")
    return (tone + breath) * sm, start


def kick(dur=0.45):
    n = int(SR * dur)
    t = t_of(n)
    f = 46 + 90 * np.exp(-t * 28)
    ph = 2 * np.pi * np.cumsum(f) / SR
    return np.sin(ph) * np.exp(-t * 7) * np.minimum(1, t / 0.001)


def tabla_ge(dur=0.6):
    """The bass drum of the pair: a low tone that bends up, then settles."""
    n = int(SR * dur)
    t = t_of(n)
    f = 85 + 35 * (1 - np.exp(-t * 9)) - 20 * np.exp(-t * 40)
    ph = 2 * np.pi * np.cumsum(f) / SR
    return np.sin(ph) * np.exp(-t * 5.5)


def tabla_na(pitch=62, dur=0.35, bright=1.0):
    """The treble drum: a ringing tone with its odd overtones, struck."""
    n = int(SR * dur)
    t = t_of(n)
    f0 = midi(pitch)
    sig = np.zeros(n)
    for h, a in ((1, 1), (2, 0.55), (3, 0.45 * bright), (4, 0.3 * bright), (5, 0.18 * bright)):
        sig += a * np.sin(2 * np.pi * f0 * h * t) * np.exp(-t * (9 + 5 * h))
    hit = fft_filter(rng.standard_normal(n), lo=2000, hi=8000, circular=False) * np.exp(-t * 300) * 0.4
    return sig + hit


def shaker(dur=0.09):
    n = int(SR * dur)
    t = t_of(n)
    x = fft_filter(rng.standard_normal(n), lo=5000, hi=None, circular=False)
    return x * np.minimum(1, t / 0.012) * np.exp(-t * 45)


def clap():
    n = int(SR * 0.3)
    t = t_of(n)
    x = fft_filter(rng.standard_normal(n), lo=900, hi=6000, circular=False)
    e = np.zeros(n)
    for k, d in enumerate((0, 0.009, 0.019)):
        i = int(d * SR)
        e[i:] += np.exp(-(t[i:] - d) * (180 if k < 2 else 22))
    return x * e


def riser(dur):
    n = int(SR * dur)
    t = t_of(n)
    x = rng.standard_normal(n)
    # Opening filter: mix a dark and a bright copy as the swell grows.
    dark = fft_filter(x, lo=200, hi=1200, circular=False)
    brt = fft_filter(x, lo=2500, hi=9000, circular=False)
    p = (t / dur) ** 2
    return (dark * (1 - p) + brt * p) * p


# ── Score ──

D = 50  # D3
CHORDS = {
    "Dm9": ([50, 53, 57, 60, 64], 38),
    "Bbmaj7": ([46, 50, 53, 57, 60], 34),
    "Fmaj7": ([45, 48, 53, 57, 64], 41),
    "Cadd9": ([48, 52, 55, 62, 64], 36),
    "Gm9": ([43, 50, 53, 57, 58], 43),
}
CYCLE = ["Dm9", "Bbmaj7", "Fmaj7", "Cadd9"]


def chord_for(bar):
    sec = PLAN[bar]
    first_d = PLAN.index("D") if "D" in PLAN else -1
    if sec == "D" and (bar - first_d) % 8 == 0:
        return "Gm9"
    return CYCLE[bar % 4]


# The flute's eight bars, as (midi, beat in bar, beats); D minor pentatonic with the 9th and 6th.
MELODY = [
    [(81, 0, 1.5), (79, 1.5, 0.5), (77, 2, 1), (79, 3, 1)],
    [(77, 0, 2), (74, 2, 1), (77, 3, 1)],
    [(79, 0, 1), (81, 1, 1), (84, 2, 1.5), (81, 3.5, 0.5)],
    [(79, 0, 3), (76, 3, 1)],
    [(81, 0, 1.5), (79, 1.5, 0.5), (77, 2, 1), (81, 3, 1)],
    [(86, 0, 3), (84, 3, 1)],
    [(81, 0, 1), (79, 1, 1), (77, 2, 1), (79, 3, 1)],
    [(76, 0, 2), (74, 2, 2)],
]

# Santoor figure per bar, as (index into the chord's upper notes, sixteenth step).
FIGURE = [(4, 0), (2, 3), (3, 6), (1, 8), (4, 10), (2, 12), (3, 14)]

# Tabla bol per bar on sixteenths: (step, sound). dha = ge + na together.
BOL = [(0, "dha"), (3, "na"), (6, "ge"), (7, "na"), (8, "dha"), (10, "ge"), (11, "tin"), (14, "na"), (15, "na")]

drone, sant, pads, bas, fl, kik, tab, shk, clp, fx = (Bus() for _ in range(10))
pads_r = Bus()

for bar, sec in enumerate(PLAN):
    t0 = bar * BAR
    name = chord_for(bar)
    notes, root = CHORDS[name]
    level = {"A": 0, "B": 1, "C": 2, "D": 3}[sec]

    # Drone: pa - sa - sa - low sa, one cycle per bar, ringing over.
    for k, nt in enumerate((45, 50, 50, 38)):
        drone.add(tanpura(nt, BAR * 1.6), t0 + k * BEAT, 0.5 if k < 3 else 0.6)

    # Pad, two voicings a hair apart for width.
    pads.add(pad(notes, BAR + 0.9, seed=bar), t0, 1.0)
    pads_r.add(pad(notes, BAR + 0.9, detune=0.006, seed=bar + 100), t0, 1.0)

    # Santoor figure from the chord's upper notes, an octave up; busier from section B.
    upper = sorted(n + 12 for n in notes[1:]) + [notes[1] + 24]
    for idx, step in FIGURE:
        if level == 0 and step % 4 not in (0, 2):
            continue
        nt = upper[min(idx, len(upper) - 1)]
        vel = 0.9 if step % 4 == 0 else 0.6
        sant.add(santoor(nt, 1.4, bright=0.8 + 0.1 * level), t0 + step * BEAT / 4, vel)
    if level >= 3:
        for step in (5, 13):
            sant.add(santoor(upper[-1] + 2, 1.0, bright=1.2), t0 + step * BEAT / 4, 0.45)

    if level >= 1:
        # Bass: root on 1, a push before 3, the fifth leading back.
        for beat, nt, ln in ((0, root, 1.4), (1.75, root, 0.6), (2.5, root + 7, 0.9), (3.5, root + 12 if bar % 2 else root, 0.45)):
            bas.add(bass(nt - 12 if nt > 40 else nt, ln * BEAT), t0 + beat * BEAT, 0.9)
        # Tabla.
        for step, bol in BOL:
            at = t0 + step * BEAT / 4
            if bol in ("dha", "ge"):
                tab.add(tabla_ge(), at, 0.9 if bol == "dha" else 0.7)
            if bol in ("dha", "na"):
                tab.add(tabla_na(62, bright=1.0), at, 0.5 if bol == "dha" else 0.35)
            if bol == "tin":
                tab.add(tabla_na(69, bright=0.6), at, 0.3)
        # Shaker on sixteenths, swung.
        for step in range(16):
            swing = 0.08 * BEAT / 4 if step % 2 else 0
            shk.add(shaker(), t0 + step * BEAT / 4 + swing, 0.35 if step % 4 == 2 else 0.18)

    if level >= 2:
        phrase = MELODY[bar % 8]
        up = 12 if level == 3 and bar % 8 >= 4 else 0
        line, _ = flute([(n + up, b, l) for n, b, l in phrase])
        fl.add(line, t0 + phrase[0][1] * BEAT, 0.55)

    if level >= 3:
        for b in range(4):
            kik.add(kick(), t0 + b * BEAT, 1.0)
        for b in (1, 3):
            clp.add(clap(), t0 + b * BEAT, 0.5)
    elif level >= 1:
        kik.add(kick(), t0, 0.8)
        kik.add(kick(), t0 + 2.5 * BEAT, 0.5)

    # A lift into each new section.
    nxt = PLAN[(bar + 1) % BARS] if (LOOP or bar + 1 < BARS) else None
    if nxt and nxt != sec:
        fx.add(riser(BAR), t0, 0.16)

if PROMO:
    # The ending: the home chord and drone ring out under one last santoor note.
    t_end = BARS * BAR
    notes, root = CHORDS["Dm9"]
    pads.add(pad(notes, TAIL, seed=999), t_end, 1.1)
    pads_r.add(pad(notes, TAIL, detune=0.006, seed=998), t_end, 1.1)
    drone.add(tanpura(38, TAIL), t_end, 0.7)
    bas.add(bass(26, 1.2), t_end, 0.9)
    sant.add(santoor(86, 3.5), t_end, 0.9)
    sant.add(santoor(74, 3.5), t_end + 0.01, 0.6)
    kik.add(kick(), t_end, 0.9)

# ── Mix ──


def norm(x):
    p = np.max(np.abs(x))
    return x / p if p > 0 else x


def echo(x, delay_s, feedback, count=5):
    """Feedback echo, darker each repeat."""
    out = x.copy()
    tap = x
    for k in range(1, count + 1):
        tap = fft_filter(tap, hi=3500) * feedback
        shift = int(delay_s * SR * k)
        out += np.roll(tap, shift) if LOOP else np.concatenate([np.zeros(shift), tap[: len(tap) - shift]])
    return out


def reverb(x, seconds=2.4, seed=0):
    n_ir = int(SR * seconds)
    r = np.random.default_rng(seed)
    t = t_of(n_ir)
    ir = r.standard_normal(n_ir) * np.exp(-t * 6.9 / seconds)
    ir = fft_filter(ir, lo=180, hi=6000, circular=False)
    ir[: int(0.012 * SR)] = 0  # pre-delay
    ir /= np.sqrt(np.sum(ir ** 2))
    if LOOP:
        L = len(x)
        irp = np.zeros(L)
        irp[:n_ir] = ir
        return np.fft.irfft(np.fft.rfft(x) * np.fft.rfft(irp), L)
    L = len(x) + n_ir
    return np.fft.irfft(np.fft.rfft(x, L) * np.fft.rfft(ir, L), L)[: len(x)]


# Sidechain: the pad, drone and bass duck a little on each kick, so the groove breathes.
env = np.zeros(LENGTH)
for bar, sec in enumerate(PLAN):
    if sec == "A":
        continue
    beats = range(4) if sec == "D" else (0, 2.5)
    for b in beats:
        i = int((bar * BAR + b * BEAT) * SR) % LENGTH
        n = int(0.32 * SR)
        shape = 0.45 * np.exp(-t_of(n) * 9)
        end = min(LENGTH, i + n)
        env[i:end] = np.maximum(env[i:end], shape[: end - i])
duck = 1 - env

sant_wet = echo(sant.x, BEAT * 0.75, 0.38)
pad_l = norm(fft_filter(pads.x, hi=2600)) * duck
pad_r = norm(fft_filter(pads_r.x, hi=2600)) * duck
drn = norm(fft_filter(drone.x, hi=3800)) * (0.6 + 0.4 * duck)
bs = norm(fft_filter(bas.x, hi=900)) * duck
sn = norm(sant_wet)
fln = norm(fl.x) if np.any(fl.x) else fl.x
kk = norm(kik.x) if np.any(kik.x) else kik.x
tb = norm(tab.x) if np.any(tab.x) else tab.x
sh = norm(shk.x) if np.any(shk.x) else shk.x
cl = norm(clp.x) if np.any(clp.x) else clp.x
fxn = norm(fx.x) if np.any(fx.x) else fx.x

# (left, right) gains per part.
# Balanced by measured level per bar: bass and kick at the bottom, santoor and flute on top, the
# percussion between, the shaker just audible.
dry_l = 0.30 * pad_l + 0.16 * pad_r + 0.22 * drn + 0.21 * bs + 0.46 * sn + 0.27 * fln + 0.60 * kk + 0.48 * tb + 0.30 * sh + 0.16 * cl + 0.12 * fxn
dry_r = 0.16 * pad_l + 0.30 * pad_r + 0.22 * drn + 0.21 * bs + 0.58 * sn + 0.24 * fln + 0.60 * kk + 0.42 * tb + 0.39 * sh + 0.16 * cl + 0.12 * fxn
send = 0.5 * sn + 0.45 * fln + 0.25 * (pad_l + pad_r) + 0.18 * tb + 0.12 * cl + 0.2 * drn
wet_l = reverb(send, seed=1)
wet_r = reverb(send, seed=2)
L = dry_l + 0.32 * wet_l
R = dry_r + 0.32 * wet_r

# Gentle glue: soft saturation, then level to -1 dBFS.
L = np.tanh(1.3 * L)
R = np.tanh(1.3 * R)
peak = max(np.max(np.abs(L)), np.max(np.abs(R)))
gain = 10 ** (-1 / 20) / peak
L *= gain
R *= gain
if PROMO:
    fade = int(SR * 1.2)
    L[-fade:] *= np.linspace(1, 0, fade)
    R[-fade:] *= np.linspace(1, 0, fade)

root = os.path.join(os.path.dirname(__file__), "..")
if PROMO:
    path = os.path.join(root, "build-output", "promo", "year-review-promo-music.wav")
    os.makedirs(os.path.dirname(path), exist_ok=True)
    data = np.stack([L, R], axis=1)
    channels = 2
else:
    # Phones play this through one speaker most of the time: mono keeps the app small.
    path = os.path.join(root, "assets", "audio", "year-review-loop.wav")
    data = ((L + R) / 2)[:, None]
    data = data / np.max(np.abs(data)) * 10 ** (-1 / 20)
    channels = 1
pcm = (np.clip(data, -1, 1) * 32767).astype("<i2")
with wave.open(path, "wb") as w:
    w.setnchannels(channels)
    w.setsampwidth(2)
    w.setframerate(SR)
    w.writeframes(pcm.tobytes())
print(f"wrote {path}: {len(pcm) / SR:.1f} s, {channels} ch, {SR} Hz, {os.path.getsize(path) / 1e6:.1f} MB")
