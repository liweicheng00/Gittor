#!/usr/bin/env python3
"""Makes the music of a short video: a WAV file that numpy computes, with no samples and no service.

    python3 music.py <spec.json> <out.wav>

The spec: {"duration": seconds, "end": the start of the end card, "accents": [seconds, ...],
"style": "pulse" | "lofi" | "drive", "quiet": [bars without drums and bass, from 0]}. The tempo changes a little so that a bar starts at "end": the
last chord comes with the end card. A soft note marks each accent.

The style "launch" is the music of a brand film, as the films of software products have it: bright
plucks in sixteenths with an echo, a kick on each beat, claps, a pad that the kick pushes down, and
parts that build. It needs "sections": {"build", "break", "drop", "calm"}, the start of each part in
seconds, on a bar of 120 beats in a minute (2 s).
"""
import json
import sys
import wave

import numpy as np

SR = 44100
rng = np.random.default_rng(7)

STYLES = {
    # Soft low plucks in eighths, a low kick, light hats.
    "pulse": {"bpm": 84, "down": 5, "arp": 2, "keys": False, "kick": [0, 2], "snare": [], "hats": 2, "bass": [0, 2.5], "tone": 0.6, "noise": 0.0},
    # A slow electric piano, a soft snare, swing, the hiss of a tape.
    "lofi": {"bpm": 70, "down": 4, "arp": 0, "keys": True, "kick": [0, 2.5], "snare": [1, 3], "hats": 2, "bass": [0, 2.5], "tone": 0.7, "noise": 0.002},
    # Sixteenths, a kick on each beat, a bass in eighths.
    "drive": {"bpm": 104, "down": 4, "arp": 4, "keys": False, "kick": [0, 1, 2, 3], "snare": [1, 3], "hats": 4, "bass": [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5], "tone": 0.4, "noise": 0.0},
}
# The number of semitones that all notes go down: the style sets it.
DOWN = 0
# vi, IV, I, V in C major: the root of the bass and the notes of the chord, as MIDI numbers.
CHORDS = [(45, [57, 60, 64, 71]), (41, [57, 60, 64, 65]), (48, [55, 60, 64, 67]), (43, [55, 59, 62, 67])]
HOME = (48, [55, 60, 64, 67, 74])


def hz(midi):
    return 440.0 * 2 ** ((midi - DOWN - 69) / 12)


def clock(seconds):
    return np.arange(int(seconds * SR)) / SR


def attack(sig, seconds=0.004):
    n = min(len(sig), int(seconds * SR))
    sig[:n] *= np.linspace(0, 1, n)
    return sig


def pluck(midi, seconds=0.9, bright=1.0):
    t, f = clock(seconds), hz(midi)
    return attack(sum(np.sin(2 * np.pi * k * f * t) / k * np.exp(-t * (2.5 + k * 3.0 / bright)) for k in range(1, 7)))


def keys(midi, seconds=2.2):
    t, f = clock(seconds), hz(midi)
    tine = 0.25 * np.sin(2 * np.pi * 14 * f * t) * np.exp(-t * 30)
    return attack((np.sin(2 * np.pi * f * t + 1.3 * np.exp(-t * 4) * np.sin(2 * np.pi * f * t)) + tine) * np.exp(-t / 0.9), 0.008)


def pad(midi, seconds):
    t, f = clock(seconds), hz(midi)
    sig = np.sin(2 * np.pi * f * 0.997 * t) + np.sin(2 * np.pi * f * 1.003 * t) + 0.25 * np.sin(2 * np.pi * 2 * f * t)
    edge = min(len(t) // 2, int(0.5 * SR))
    sig[:edge] *= np.linspace(0, 1, edge)
    sig[-edge:] *= np.linspace(1, 0, edge)
    return sig


def bass(midi, seconds):
    t, f = clock(seconds), hz(midi)
    sig = attack(np.sin(2 * np.pi * f * t + 0.6 * np.sin(2 * np.pi * f * t)) * np.exp(-t / (seconds * 0.7)), 0.006)
    tail = min(len(sig), int(0.03 * SR))
    sig[-tail:] *= np.linspace(1, 0, tail)
    return sig


def kick():
    t = clock(0.35)
    return attack(np.sin(2 * np.pi * (45 * t - 90 / 30 * (np.exp(-t * 30) - 1))) * np.exp(-t * 11), 0.002)


def hat(seconds=0.06):
    t = clock(seconds)
    return np.diff(rng.standard_normal(len(t) + 1)) * np.exp(-t * 70)


def snare():
    t = clock(0.22)
    return 0.7 * np.diff(rng.standard_normal(len(t) + 1)) * np.exp(-t * 22) + 0.5 * np.sin(2 * np.pi * 190 * t) * np.exp(-t * 28)


class Bus:
    def __init__(self, seconds):
        self.n = int(seconds * SR)
        self.out = np.zeros((2, self.n))

    def add(self, sig, at, gain=1.0, pan=0.0):
        i = int(at * SR)
        if i < 0 or i >= self.n:
            return
        sig = sig[: self.n - i]
        angle = (pan + 1) * np.pi / 4
        self.out[0, i : i + len(sig)] += sig * gain * np.cos(angle)
        self.out[1, i : i + len(sig)] += sig * gain * np.sin(angle)


def reverb(stereo, seconds=1.6, wet=0.22):
    """A room: each channel with its own burst of noise that fades."""
    t = clock(seconds)
    size = 1 << int(np.ceil(np.log2(stereo.shape[1] + len(t))))
    out = stereo.copy()
    for ch in range(2):
        room = rng.standard_normal(len(t)) * np.exp(-t * 4.2)
        room /= np.sqrt(np.sum(room**2))
        tail = np.fft.irfft(np.fft.rfft(stereo[ch], size) * np.fft.rfft(room, size), size)[: stereo.shape[1]]
        out[ch] += wet * tail
    return out


def lowpass(stereo, amount):
    """Removes the top of the sound; amount 0 to 1."""
    if amount <= 0:
        return stereo
    spectrum = np.fft.rfft(stereo, axis=1)
    freq = np.fft.rfftfreq(stereo.shape[1], 1 / SR)
    cut = 9000 - 6000 * amount
    return np.fft.irfft(spectrum / np.sqrt(1 + (freq / cut) ** 4), stereo.shape[1], axis=1)


def compose(spec):
    global DOWN
    style = STYLES[spec.get("style", "pulse")]
    DOWN = style["down"]
    duration, end = spec["duration"], spec["end"]
    # The tempo is the tempo of the style or a little slower, never faster.
    bars = max(2, int(end / (240 / style["bpm"]) + 0.2))
    beat = end / (bars * 4)
    dry, wet = Bus(duration), Bus(duration)
    swing = beat * 0.08 if style["keys"] else 0.0

    for b in range(bars):
        t0 = b * 4 * beat
        root, chord = CHORDS[b % 4]
        # The first bar is thin: the drums and the bass start at bar 2. A bar of "quiet" is thin too,
        # for a calm part of the video.
        full = b >= 1 and b not in spec.get("quiet", [])
        for m in chord[:3]:
            wet.add(pad(m, 4 * beat + 0.4), t0, 0.035)
        if style["arp"]:
            step = beat / (style["arp"] / 2) / 2
            order = [0, 2, 1, 3, 2, 1, 3, 2] if style["arp"] == 2 else [0, 1, 2, 3, 2, 1, 2, 3, 0, 2, 1, 3, 2, 1, 3, 2]
            for i, k in enumerate(order):
                wet.add(pluck(chord[k], 1.0, 0.7 if style["arp"] == 2 else 1.1), t0 + i * step, 0.12 if i % 2 == 0 else 0.08, 0.5 * (-1) ** i)
                wet.add(pluck(chord[k], 1.0, 0.7), t0 + i * step + 0.75 * beat, 0.03, -0.5 * (-1) ** i)
        if style["keys"]:
            for at in (0, 1.5, 2.5):
                for j, m in enumerate(chord):
                    wet.add(keys(m), t0 + at * beat + j * 0.018, 0.085 if at == 0 else 0.055, (j - 1.5) * 0.3)
        if not full:
            continue
        for at in style["bass"]:
            dry.add(bass(root - 12 if root > 44 else root, beat * (0.45 if len(style["bass"]) > 4 else 1.4)), t0 + at * beat, 0.34)
        for at in style["kick"]:
            dry.add(kick(), t0 + at * beat, 0.55)
        for at in style["snare"]:
            dry.add(snare(), t0 + at * beat, 0.16)
            wet.add(snare(), t0 + at * beat, 0.05)
        if b >= 2 and b - 1 not in spec.get("quiet", []):
            n = 4 * style["hats"]
            for i in range(n):
                off = swing if i % 2 else 0.0
                dry.add(hat(), t0 + i * 4 * beat / n + off, (0.022 if i % 2 else 0.012) * (1.5 if style["hats"] == 4 and i % 4 == 2 else 1), 0.25)

    # A soft note on each accent, on the sixteenth that is nearest, with a note of the chord of that bar.
    for i, at in enumerate(a for a in spec.get("accents", []) if 0.2 < a < end - beat):
        at = round(at / (beat / 4)) * beat / 4
        chord = CHORDS[int(at // (4 * beat)) % 4][1]
        wet.add(pluck(chord[(i * 2) % 3] + 12, 1.6, 0.6), at, 0.085, 0.3 * (-1) ** i)

    # The end card: the home chord and a long bass note, which fade. No other sound marks the end.
    root, chord = HOME
    for j, m in enumerate(chord[:4]):
        wet.add(pad(m, duration - end + 0.3), end, 0.05)
        wet.add((keys if style["keys"] else pluck)(m, 2.5, *(() if style["keys"] else (0.6,))), end + j * 0.03, 0.07, (j - 1.5) * 0.25)
    dry.add(bass(root - 12, duration - end), end, 0.3)

    mix = dry.out + reverb(wet.out)
    if style["noise"]:
        mix += style["noise"] * rng.standard_normal(mix.shape)
    mix = lowpass(mix, style["tone"])
    fade = min(int(1.6 * SR), int((duration - end) * SR))
    mix[:, -fade:] *= np.linspace(1, 0, fade) ** 2
    mix[:, : int(0.05 * SR)] *= np.linspace(0, 1, int(0.05 * SR))
    # A soft limit, then the peak at -1 dB.
    mix = np.tanh(mix / (np.sqrt(np.mean(mix**2)) * 5.5))
    return mix / np.max(np.abs(mix)) * 0.89, 60 / beat, bars


# ---- The style "launch". D major: the root of the bass and the notes of the chord.
L_I, L_V, L_VI, L_IV = (38, [57, 62, 66, 69]), (33, [57, 61, 64, 69]), (35, [59, 62, 66, 71]), (31, [59, 62, 67, 71])
# The melody of the bells over I, V, vi, IV: (beat, note).
L_LEAD = [[(0, 78), (1.5, 81), (3, 78)], [(0, 76), (1.5, 81), (3, 76)], [(0, 74), (1.5, 78), (3, 83)], [(0, 79), (1.5, 74), (2.5, 78), (3.5, 76)]]
L_ARP = [0, 2, 1, 3, 2, 4, 3, 5, 4, 2, 3, 1, 2, 3, 1, 2]
L_LOUD = {0, 3, 6, 10, 12}
_notes = {}


def note(make, *args):
    """The same note is computed once."""
    key = (make.__name__, *args)
    if key not in _notes:
        _notes[key] = make(*args)
    return _notes[key]


def bright_pluck(midi, seconds, bright):
    t, f = clock(seconds), hz(midi)
    top = max(2, min(12, int(9000 / f)))
    sig = sum(np.sin(2 * np.pi * k * f * t) / k**0.8 * np.exp(-t * (5 + k * 3.5 / bright)) for k in range(1, top + 1))
    tail = int(0.02 * SR)
    sig[-tail:] *= np.linspace(1, 0, tail)
    return attack(sig, 0.002)


def bell(midi, seconds):
    t, f = clock(seconds), hz(midi)
    sig = np.sin(2 * np.pi * f * t) + 0.45 * np.sin(2 * np.pi * 2.76 * f * t) * np.exp(-t * 9) + 0.25 * np.sin(2 * np.pi * 4 * f * t) * np.exp(-t * 6)
    return attack(sig * np.exp(-t * 3.0), 0.003)


def warm_pad(midi, seconds):
    t, f = clock(seconds), hz(midi)
    sig = sum(np.sin(2 * np.pi * k * f * d * t + k) / k**1.4 for k in range(1, 7) for d in (0.9975, 1.0025))
    a, r = min(len(t) // 2, int(0.3 * SR)), min(len(t) // 2, int(0.35 * SR))
    sig[:a] *= np.linspace(0, 1, a)
    sig[-r:] *= np.linspace(1, 0, r)
    return sig


def swell(midi, seconds):
    """A note that grows to its end, as a sound played backward."""
    t, f = clock(seconds), hz(midi)
    sig = sum(np.sin(2 * np.pi * k * f * d * t) / k for k in range(1, 5) for d in (0.997, 1.003)) * np.exp((t - seconds) / (seconds * 0.28))
    tail = int(0.012 * SR)
    sig[-tail:] *= np.linspace(1, 0, tail)
    return sig


def air(seconds):
    """Noise that grows to its end: the breath before the drop."""
    t = clock(seconds)
    sig = np.diff(rng.standard_normal(len(t) + 1)) * np.exp((t - seconds) / (seconds * 0.3))
    tail = int(0.012 * SR)
    sig[-tail:] *= np.linspace(1, 0, tail)
    return sig


def sub(midi, seconds):
    t, f = clock(seconds), hz(midi)
    sig = attack(np.sin(2 * np.pi * f * t + 0.9 * np.exp(-t * 5) * np.sin(2 * np.pi * f * t)) + 0.3 * np.sin(2 * np.pi * 2 * f * t), 0.005)
    tail = min(len(sig), int(0.04 * SR))
    sig[-tail:] *= np.linspace(1, 0, tail)
    return sig * np.exp(-t / (seconds * 1.2))


def punch():
    """A kick with a clear start, for a small speaker too."""
    t = clock(0.32)
    body = np.sin(2 * np.pi * (50 * t - 110 / 38 * (np.exp(-t * 38) - 1))) * np.exp(-t * 10)
    return attack(body + 0.25 * np.sin(2 * np.pi * 1800 * t) * np.exp(-t * 320), 0.001)


def clap():
    t = clock(0.3)
    bursts = sum(np.exp(-np.clip(t - d, 0, None) * 160) * (t >= d) for d in (0.0, 0.011, 0.023)) / 3 + 0.5 * np.exp(-t * 20)
    noise = rng.standard_normal(len(t))
    spectrum, freq = np.fft.rfft(noise), np.fft.rfftfreq(len(t), 1 / SR)
    noise = np.fft.irfft(spectrum * np.exp(-((np.log2(np.maximum(freq, 1) / 1700)) ** 2) / 0.9), len(t))
    return noise / np.max(np.abs(noise)) * bursts


def shaker(seconds=0.07):
    """A short noise around 6 kHz: softer on the ear than a hat."""
    t = clock(seconds)
    spectrum, freq = np.fft.rfft(rng.standard_normal(len(t))), np.fft.rfftfreq(len(t), 1 / SR)
    noise = np.fft.irfft(spectrum * np.exp(-((np.log2(np.maximum(freq, 1) / 6000)) ** 2) / 0.5), len(t))
    return noise / np.max(np.abs(noise)) * np.exp(-t * 55)


def echo(stereo, delay, gain):
    """An echo that goes from one side to the other."""
    n = int(delay * SR)
    out = stereo.copy()
    out[1, n:] += gain * stereo[0, :-n]
    out[0, n:] += gain * stereo[1, :-n]
    out[:, 2 * n :] += gain * gain * stereo[:, : -2 * n]
    return out


def shelf(stereo, db, corner=2500.0):
    """Makes the top of the sound louder by `db`, with a soft step at `corner`."""
    spectrum = np.fft.rfft(stereo, axis=1)
    freq = np.fft.rfftfreq(stereo.shape[1], 1 / SR)
    gain = 10 ** (db / 20 / (1 + (corner / np.maximum(freq, 1)) ** 2))
    return np.fft.irfft(spectrum * gain, stereo.shape[1], axis=1)


def compose_launch(spec):
    global DOWN
    DOWN = 0
    duration, end = spec["duration"], spec["end"]
    bars = max(8, round(end / 2.0))
    beat = end / (bars * 4)
    bar = 4 * beat
    at_bar = lambda name: round(spec["sections"][name] / bar)
    build, brk, drop, calm = at_bar("build"), at_bar("break"), at_bar("drop"), at_bar("calm")

    def chord_of(b):
        if b < build:
            return [L_I, L_VI, L_IV, L_V][b % 4]
        if b < brk:
            return [L_VI, L_IV, L_V][(b - brk) % 3]
        if b < drop:
            return [L_IV, L_V][(b - drop) % 2]
        if b < calm:
            return [L_I, L_V, L_VI, L_IV][(b - drop) % 4]
        return [L_IV, L_V][(b - bars) % 2]

    drums, tops, low, pads, plucks, bells = (Bus(duration) for _ in range(6))
    duck = np.ones(int(duration * SR))

    def kick_at(at, gain, depth=0.7):
        drums.add(punch(), at, gain)
        i, n = int(at * SR), int(0.3 * SR)
        shape = 1 - depth * (1 - np.linspace(0, 1, n)) ** 2
        duck[i : i + n] = np.minimum(duck[i : i + n], shape[: len(duck[i : i + n])])

    def arp(b, chord, steps, gain, bright):
        notes = chord + [m + 12 for m in chord]
        for i in range(steps):
            k = L_ARP[(i * 16 // steps) % 16]
            loud = (i * 16 // steps) in L_LOUD
            plucks.add(note(bright_pluck, notes[k % 8], 0.45, bright), b * bar + i * bar / steps, gain * (1.0 if loud else 0.6), 0.45 * (-1) ** i)

    for b in range(bars):
        t0 = b * bar
        root, chord = chord_of(b)
        if b < build:
            # The start: a pad that comes in, and single bells, as marks.
            for m in chord[:3]:
                pads.add(warm_pad(m, bar + 0.3), t0, 0.022 * min(1, 0.45 + b / 3))
            for at, m in ((0, chord[2] + 12), (2, chord[3] + 12), (3, chord[1] + 12))[: 2 + b % 2]:
                bells.add(note(bell, m, 1.6), t0 + at * beat, 0.07, 0.3 * (-1) ** at)
            if b >= 1:
                arp(b, chord, 4, 0.035, 0.6)
        elif b < brk:
            # It builds: the plucks go faster and brighter, the kick comes in, then hats, then claps.
            k = (b - build + 1) / (brk - build)
            for m in chord[:3]:
                pads.add(warm_pad(m, bar + 0.3), t0, 0.026)
            arp(b, chord, 8 if b == build else 16, 0.045 + 0.04 * k, 0.6 + 0.9 * k)
            low.add(sub(root, bar * 0.9), t0, 0.26)
            for i in (range(4) if b > build else (0, 2)):
                kick_at(t0 + i * beat, 0.34 + 0.16 * k, 0.45)
            if b > build:
                for i in range(4):
                    tops.add(shaker(), t0 + (i + 0.5) * beat, 0.035 + 0.025 * k, 0.2)
            if b == brk - 1:
                for i in (1, 3):
                    tops.add(clap(), t0 + i * beat, 0.11)
                    bells.add(clap(), t0 + i * beat, 0.03)
                for m in chord[:3]:
                    pads.add(swell(m + 12, 2 * beat), t0 + 2 * beat, 0.05)
                tops.add(air(2 * beat), t0 + 2 * beat, 0.03)
        elif b < drop:
            # The break: one hit, then a held chord. The last bar grows into the drop.
            for m in chord:
                pads.add(warm_pad(m, bar + 0.3), t0, 0.022)
            if b == brk:
                kick_at(t0, 0.6, 0.5)
                low.add(sub(root, bar * 1.6), t0, 0.22)
                for j, m in enumerate(chord):
                    plucks.add(note(bright_pluck, m + 12, 0.9, 1.2), t0 + j * 0.012, 0.09, (j - 1.5) * 0.3)
            for at, m in ((0, chord[3] + 12), (2, chord[2] + 12)):
                bells.add(note(bell, m, 1.6), t0 + at * beat, 0.075, 0.3 * (-1) ** at)
            if b == drop - 1:
                arp(b, chord, 8, 0.05, 0.9)
                for m in chord[:3]:
                    pads.add(swell(m + 12, 3 * beat), t0 + beat, 0.055)
                tops.add(air(3 * beat), t0 + beat, 0.035)
                for at in (3, 3.5):
                    tops.add(clap(), t0 + at * beat, 0.08)
        elif b < calm:
            # The drop: all of it. Every four bars a part comes in.
            phrase = (b - drop) // 4
            for m in chord:
                pads.add(warm_pad(m, bar + 0.3), t0, 0.034)
            arp(b, chord, 16, 0.085, 1.5)
            for i in range(4):
                kick_at(t0 + i * beat, 0.58)
                low.add(sub(root + 12 if root < 34 else root, beat * 0.42), t0 + (i + 0.5) * beat, 0.3)
                tops.add(shaker(), t0 + (i + 0.5) * beat, 0.07, 0.2)
                if phrase >= 1:
                    for q in (0.25, 0.75):
                        tops.add(shaker(0.04), t0 + (i + q) * beat, 0.03, -0.2)
            low.add(sub(root, beat * 0.9), t0, 0.2)
            for i in (1, 3):
                tops.add(clap(), t0 + i * beat, 0.19)
                bells.add(clap(), t0 + i * beat, 0.04)
            if phrase >= 2:
                tops.add(hat(0.2), t0 + 3.5 * beat, 0.05, 0.3)
            if phrase >= 1:
                for at, m in L_LEAD[(b - drop) % 4]:
                    bells.add(note(bell, m, 1.4), t0 + at * beat, 0.085, 0.25 * (-1) ** int(at * 2))
            if (b - drop) % 4 == 0 and b > drop:
                for j, m in enumerate(chord):
                    plucks.add(note(bright_pluck, m + 12, 0.9, 1.2), t0 + j * 0.012, 0.06, (j - 1.5) * 0.3)
        else:
            # The calm part before the end: no drums, the plucks go away, and the last bar grows.
            k = (b - calm) / max(1, bars - calm)
            for m in chord:
                pads.add(warm_pad(m, bar + 0.3), t0, 0.026)
            if b == calm:
                kick_at(t0, 0.5, 0.5)
            low.add(sub(root, bar * 0.9), t0, 0.18)
            arp(b, chord, 8, 0.045 * (1 - 0.4 * k), 1.0)
            for at, m in ((0, chord[2] + 12), (2, chord[3] + 12)):
                bells.add(note(bell, m, 1.6), t0 + at * beat, 0.075, 0.3 * (-1) ** at)
            if b == bars - 1:
                for m in chord[:3]:
                    pads.add(swell(m + 12, 3 * beat), t0 + beat, 0.05)

    # A bell on each accent, on the sixteenth that is nearest, with a note of the chord of that bar.
    for i, at in enumerate(a for a in spec.get("accents", []) if 0.2 < a < end - beat):
        at = round(at / (beat / 4)) * beat / 4
        chord = chord_of(int(at // bar))[1]
        bells.add(note(bell, chord[(i * 2) % 3] + 24, 1.8), at, 0.06, 0.3 * (-1) ** i)

    # The end card: the home chord with its ninth, a long low note, and three bells that go up. They
    # fade. No other sound marks the end.
    root, chord = L_I
    for j, m in enumerate(chord + [76]):
        pads.add(warm_pad(m, duration - end + 0.2), end, 0.04)
        plucks.add(note(bright_pluck, m + 12, 1.2, 1.3), end + j * 0.02, 0.085, (j - 2) * 0.25)
    low.add(sub(root, duration - end), end, 0.36)
    for j, m in enumerate((74, 81, 86)):
        bells.add(note(bell, m, 2.4), end + j * beat / 2, 0.08, 0.3 * (-1) ** j)

    # The kick pushes the pad, the bass and the plucks down, which gives the pulse of the drop.
    # The levels of the groups: the top is bright and the bass is light, for the speaker of a phone.
    wet = (1.3 * pads.out + 2.4 * echo(plucks.out, 1.5 * beat, 0.36)) * duck + 1.5 * echo(bells.out, 1.5 * beat, 0.3)
    mix = shelf(0.8 * drums.out + 2.6 * tops.out + 0.42 * low.out * duck + reverb(wet, 1.8, 0.2), 6)
    fade = min(int(2.2 * SR), int((duration - end) * SR))
    mix[:, -fade:] *= np.linspace(1, 0, fade) ** 2
    mix[:, : int(0.05 * SR)] *= np.linspace(0, 1, int(0.05 * SR))
    # A soft limit on the level of the drop, then the peak at -1 dB.
    loud = mix[:, int(drop * bar * SR) : int(calm * bar * SR)]
    mix = np.tanh(mix / (np.sqrt(np.mean(loud**2)) * 4.2))
    return mix / np.max(np.abs(mix)) * 0.89, 60 / beat, bars


def main():
    spec = json.load(open(sys.argv[1]))
    mix, bpm, bars = (compose_launch if spec.get("style") == "launch" else compose)(spec)
    with wave.open(sys.argv[2], "wb") as f:
        f.setnchannels(2)
        f.setsampwidth(2)
        f.setframerate(SR)
        f.writeframes((mix.T * 32767).astype("<i2").tobytes())
    print(f"{spec.get('style', 'pulse')}: {bpm:.1f} bpm, {bars} bars, {spec['duration']:.1f} s")


if __name__ == "__main__":
    main()
