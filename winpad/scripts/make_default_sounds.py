#!/usr/bin/env python3
"""Generate the bundled default sounds for WinPad (all synthesized, no samples needed)."""
import math
import random
import wave
from pathlib import Path

import numpy as np

RATE = 22050
OUT = Path(__file__).resolve().parent.parent / "assets" / "default-sounds"
OUT.mkdir(parents=True, exist_ok=True)


def t(dur):
    return np.arange(int(RATE * dur)) / RATE


def adsr(n, attack=0.01, release=0.08, sustain=1.0):
    env = np.ones(n)
    a = min(int(attack * RATE), n)
    r = min(int(release * RATE), n)
    if a > 0:
        env[:a] = np.linspace(0, 1, a)
    if r > 0:
        env[-r:] *= np.linspace(1, 0, r)
    return env * sustain


def saw(freq, tt):
    return 2 * ((freq * tt) % 1.0) - 1


def square(freq, tt):
    return np.sign(np.sin(2 * np.pi * freq * tt))


def sine(freq, tt):
    return np.sin(2 * np.pi * freq * tt)


def noise(n):
    return np.random.uniform(-1, 1, n)


def lowpass(x, alpha=0.25):
    y = np.empty_like(x)
    acc = 0.0
    for i, v in enumerate(x):
        acc += alpha * (v - acc)
        y[i] = acc
    return y


def save(name, samples):
    samples = np.asarray(samples, dtype=np.float64)
    peak = np.max(np.abs(samples)) or 1.0
    samples = samples / peak * 0.89
    pcm = (samples * 32767).astype(np.int16)
    with wave.open(str(OUT / f"{name}.wav"), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(RATE)
        w.writeframes(pcm.tobytes())
    print(f"  {name}.wav  {len(pcm) / RATE:.2f}s")


def airhorn():
    tt = t(1.15)
    body = saw(466, tt) * 0.6 + saw(622, tt) * 0.35 + square(233, tt) * 0.25
    tremolo = 1 + 0.28 * np.sin(2 * np.pi * 31 * tt)
    env = adsr(len(tt), 0.012, 0.09)
    return np.tanh(body * tremolo * env * 1.6)


def rimshot():
    tt = t(0.18)
    n = noise(len(tt)) * 0.9
    thump = sine(190, tt) * 0.8
    env = np.exp(-tt * 34)
    return (n * 0.6 + thump) * env


def applause():
    dur = 2.6
    x = np.zeros(int(RATE * dur))
    rng = random.Random(42)
    for _ in range(340):
        start = rng.randrange(0, len(x) - 700)
        amp = rng.uniform(0.25, 1.0)
        burst = (noise(700) * np.exp(-np.arange(700) / 95)) * amp
        x[start:start + 700] += burst
    env = np.concatenate([np.linspace(0, 1, int(0.08 * RATE)),
                          np.ones(len(x) - int(0.5 * RATE)),
                          np.linspace(1, 0, int(0.42 * RATE))])
    return lowpass(x, 0.35) * env


def boo():
    tt = t(1.6)
    pitch = 92 - 14 * tt
    tone = sine(pitch, tt) * 0.7 + noise(len(tt)) * 0.35
    env = adsr(len(tt), 0.25, 0.5)
    return lowpass(tone, 0.18) * env * 1.3


def sad_trombone():
    pieces = [(233.1, 0.42), (220.0, 0.42), (207.7, 0.42), (196.0, 1.15)]
    chunks = []
    for freq, dur in pieces:
        tt = t(dur)
        vib = 1 + 0.012 * np.sin(2 * np.pi * 5.4 * tt)
        glide = freq * (1 - (0.06 * tt / dur if dur > 1 else 0.0))
        wob = 1 + 0.05 * np.sin(2 * np.pi * (1.6 + 1.1 * tt) * tt)
        tone = saw(glide * vib * wob, tt) * 0.7 + sine(glide / 2, tt) * 0.4
        chunks.append(np.tanh(tone * lowpass(np.ones(len(tt)), 0.3) * adsr(len(tt), 0.02, 0.09) * 1.4))
    out = np.concatenate(chunks)
    out[-int(0.55 * RATE):] *= np.linspace(1, 0, int(0.55 * RATE))
    return out


def coin():
    tt = t(0.42)
    x = np.where(tt < 0.085, sine(987.77, tt), sine(1318.51, tt))
    env = np.exp(-tt * 4.2)
    return x * env


def record_scratch():
    tt = t(0.95)
    sweep = 1350 * np.exp(-tt * 3.6) + 120
    x = saw(sweep, tt) * 0.55 + noise(len(tt)) * 0.30
    x *= (1 + 0.55 * np.sin(2 * np.pi * 17 * tt))
    return np.tanh(lowpass(x, 0.5) * adsr(len(tt), 0.005, 0.12) * 1.5)


def violin():
    seq = [(220.0, 0.75), (207.65, 0.75), (196.0, 1.35)]
    chunks = []
    for freq, dur in seq:
        tt = t(dur)
        vib = 1 + 0.028 * np.sin(2 * np.pi * 5.1 * tt + 0.7)
        tone = saw(freq * vib, tt) * 0.5 + saw(freq * 2 * vib, tt) * 0.18
        body = lowpass(tone, 0.32)
        chunks.append(body * adsr(len(tt), 0.08, 0.18) * 1.5)
    out = np.concatenate(chunks)
    out[-int(0.5 * RATE):] *= np.linspace(1, 0, int(0.5 * RATE))
    return np.tanh(out)


def drumroll():
    dur = 2.0
    x = np.zeros(int(RATE * dur))
    pos = 0
    gap = 0.075
    while pos < len(x) - 2000:
        burst = (noise(1400) * np.exp(-np.arange(1400) / 120)) * 0.8
        end = min(pos + 1400, len(x))
        x[pos:end] += burst[:end - pos]
        pos += int(gap * RATE)
        gap = max(0.028, gap * 0.94)
    crash = (noise(int(0.4 * RATE)) * np.exp(-np.arange(int(0.4 * RATE)) / 2200)) * 1.2
    x[-int(0.4 * RATE):] += crash
    return np.tanh(x * 1.4)


def crickets():
    dur = 2.7
    x = np.zeros(int(RATE * dur))
    pos = 0
    while pos < len(x) - 4000:
        chirp_len = int(0.045 * RATE)
        pulse = np.sin(2 * np.pi * 4250 * np.arange(chirp_len) / RATE)
        pulse *= np.exp(-np.arange(chirp_len) / (chirp_len / 3.2))
        for k in range(4):
            s = pos + k * int(0.075 * RATE)
            if s + chirp_len < len(x):
                x[s:s + chirp_len] += pulse * (0.55 + 0.35 * k / 3)
        pos += int(0.62 * RATE)
    return x + noise(len(x)) * 0.012


def wow():
    tt = t(1.25)
    sweep = 290 + 430 * (tt / 1.25) ** 0.8
    vib = 1 + 0.02 * np.sin(2 * np.pi * 5.8 * tt)
    x = sine(sweep * vib, tt) * 0.75 + sine(sweep * 2 * vib, tt) * 0.2
    return x * adsr(len(tt), 0.09, 0.4) * 1.2


def bruh():
    tt = t(0.72)
    drop = 138 - 34 * tt
    x = saw(drop, tt) * 0.6 + sine(drop / 2, tt) * 0.5
    return np.tanh(lowpass(x, 0.22) * adsr(len(tt), 0.02, 0.22) * 1.6)


SOUNDS = {
    "airhorn": airhorn,
    "rimshot": rimshot,
    "applause": applause,
    "boo": boo,
    "sad-trombone": sad_trombone,
    "coin": coin,
    "record-scratch": record_scratch,
    "violin": violin,
    "drumroll": drumroll,
    "crickets": crickets,
    "wow": wow,
    "bruh": bruh,
}

if __name__ == "__main__":
    print(f"Generating default sounds into {OUT}")
    for name, fn in SOUNDS.items():
        save(name, fn())
    print("done")
