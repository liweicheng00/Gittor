#!/usr/bin/env python3
"""Makes the music of the brand film with the sounds of real instruments: a piano, strings, a marimba,
a bass, plucked strings and a soft drum kit.

    python3 score.py <spec.json> <out.wav>

It writes the notes as a MIDI file next to <out.wav>, and FluidSynth plays them with a sound font of
recorded instruments. It needs the programs `fluidsynth` and the Python module `mido`, and a General MIDI
sound font: FluidR3_GM (the package fluid-soundfont-gm), or the file that SOUNDFONT names.

The spec: {"duration": seconds, "end": the start of the end card, "sections": {"build", "break", "main",
"calm"}, the start of each part in seconds, "accents": [seconds, ...]}. The parts start on a bar of 120
beats in a minute (2 s). A soft note marks each accent. No effect sound marks the end.
"""
import json
import os
import random
import subprocess
import sys
import wave

import mido
import numpy as np

SR = 44100
TICKS = 480
FONTS = [os.environ.get("SOUNDFONT", ""), "/usr/share/sounds/sf2/FluidR3_GM.sf2", "/opt/homebrew/share/soundfonts/FluidR3_GM.sf2"]
# The channel and the General MIDI program of each instrument. Channel 9 is the drum kit.
PIANO, STRINGS, MARIMBA, BASS, PLUCKED, BELLS, DRUMS = 0, 1, 2, 3, 4, 5, 9
PROGRAMS = {PIANO: 0, STRINGS: 48, MARIMBA: 12, BASS: 32, PLUCKED: 45, BELLS: 11}
KICK, STICK, SHAKER = 36, 37, 82
# D major: the root of the bass and the notes of the chord.
I, V, VI, IV = (38, [57, 62, 66, 69]), (33, [57, 61, 64, 69]), (35, [59, 62, 66, 71]), (31, [59, 62, 67, 71])
# The melody of the marimba over I, V, vi, IV: (beat, note).
LEAD = [[(0, 78), (1.5, 81), (3, 78)], [(0, 76), (1.5, 81), (3, 76)], [(0, 74), (1.5, 78), (3, 83)], [(0, 79), (1.5, 74), (2.5, 78), (3.5, 76)]]
# The notes of the chord that the right hand of the piano plays, in eighths.
BROKEN = [0, 2, 1, 3, 2, 3, 1, 2]


class Score:
    """The notes of all instruments, with times in beats."""

    def __init__(self):
        self.events = []
        self.rand = random.Random(7)

    def note(self, channel, pitch, at, beats, loud, human=True):
        # A player is never exact: a few ticks and a little loudness differ from note to note.
        shift = self.rand.randint(-5, 5) if human and at > 0 else 0
        loud = max(1, min(127, loud + (self.rand.randint(-4, 4) if human else 0)))
        start = max(0, int(at * TICKS) + shift)
        self.events.append((start, 1, mido.Message("note_on", channel=channel, note=pitch, velocity=loud)))
        self.events.append((start + max(10, int(beats * TICKS)), 0, mido.Message("note_off", channel=channel, note=pitch)))

    def control(self, channel, number, value, at):
        self.events.append((int(at * TICKS), 0, mido.Message("control_change", channel=channel, control=number, value=value)))

    def save(self, path, beats):
        track = mido.MidiTrack()
        track.append(mido.MetaMessage("set_tempo", tempo=mido.bpm2tempo(120)))
        for channel, program in PROGRAMS.items():
            track.append(mido.Message("program_change", channel=channel, program=program))
        now = 0
        for tick, _, message in sorted(self.events, key=lambda e: (e[0], e[1])):
            track.append(message.copy(time=tick - now))
            now = tick
        track.append(mido.MetaMessage("end_of_track", time=max(0, int(beats * TICKS) - now)))
        midi = mido.MidiFile(ticks_per_beat=TICKS)
        midi.tracks.append(track)
        midi.save(path)


def write(spec):
    duration, end = spec["duration"], spec["end"]
    bars = round(end / 2.0)
    at_bar = lambda name: round(spec["sections"][name] / 2.0)
    build, brk, main, calm = at_bar("build"), at_bar("break"), at_bar("main"), at_bar("calm")
    s = Score()

    def chord_of(b):
        if b < build:
            return [I, VI, IV, V][b % 4]
        if b < brk:
            return [VI, IV, V][(b - brk) % 3]
        if b < main:
            return [IV, V][(b - main) % 2]
        if b < calm:
            return [I, V, VI, IV][(b - main) % 4]
        return [IV, V][(b - bars) % 2]

    def pedal(b):
        # The pedal of the piano holds the notes of one bar.
        s.control(PIANO, 64, 127, b * 4 + 0.05)
        s.control(PIANO, 64, 0, b * 4 + 3.9)

    def strings(b, chord, loud, notes=3):
        for m in chord[:notes]:
            s.note(STRINGS, m, b * 4, 4.05, loud, False)

    def right_hand(b, chord, steps, loud):
        for i in range(steps):
            k = BROKEN[i * 8 // steps]
            s.note(PIANO, chord[k] + 12, b * 4 + i * 4 / steps, 4 / steps * 1.5, loud + (8 if i * 8 // steps in (0, 3, 6) else 0))

    def left_hand(b, root, loud):
        s.note(PIANO, root + 12, b * 4, 2, loud)
        s.note(PIANO, root + 24, b * 4 + 2, 2, loud - 8)

    for b in range(bars):
        t0 = b * 4
        root, chord = chord_of(b)
        pedal(b)
        if b < build:
            # The start: single notes of the piano, as marks, over quiet strings.
            strings(b, chord, 58 + 4 * b, 4)
            for at, m in ((0, chord[2] + 12), (2, chord[3] + 12), (3, chord[1] + 12))[: 2 + b % 2]:
                s.note(PIANO, m, t0 + at, 2, 86)
            if b >= 1:
                s.note(PIANO, root + 24, t0, 4, 66)
        elif b < brk:
            # It builds: the piano plays eighths, each bar louder; the bass, the kick and the shaker come in.
            k = (b - build + 1) / (brk - build)
            strings(b, chord, int(44 + 14 * k))
            right_hand(b, chord, 4 if b == build else 8, int(52 + 16 * k))
            left_hand(b, root, int(52 + 12 * k))
            s.note(BASS, root, t0, 3.5, int(52 + 12 * k))
            for at in (0, 2):
                s.note(DRUMS, KICK, t0 + at, 0.5, int(52 + 20 * k))
            if b > build:
                for i in range(8):
                    s.note(DRUMS, SHAKER, t0 + i / 2, 0.2, int((20 if i % 2 else 30) + 12 * k))
            if b == brk - 1:
                for i, m in enumerate(chord):
                    s.note(PLUCKED, m + 12, t0 + 2 + i / 2, 0.5, 58 + 6 * i)
        elif b < main:
            # The break: one full chord that rings, then a line of the piano that goes up to the main part.
            strings(b, chord, 52, 4)
            if b == brk:
                for i, m in enumerate([root + 12] + chord):
                    s.note(PIANO, m, t0 + i * 0.03, 4, 82 - 3 * i)
                s.note(BASS, root, t0, 6, 78)
                s.note(DRUMS, KICK, t0, 0.5, 74)
            else:
                left_hand(b, root, 56)
            if b == main - 1:
                up = chord + [m + 12 for m in chord]
                for i, m in enumerate(up):
                    s.note(PIANO, m, t0 + i / 2, 1, 52 + 4 * i)
            else:
                s.note(PIANO, chord[3] + 12, t0 + 2, 2, 60)
        elif b < calm:
            # The main part: all instruments. Every four bars one more comes in.
            phrase = (b - main) // 4
            strings(b, chord, 54 + 4 * phrase, 4)
            right_hand(b, chord, 8, 62)
            left_hand(b, root, 62)
            s.note(BASS, root, t0, 1.4, 80)
            s.note(BASS, root, t0 + 2.5, 0.9, 70)
            s.note(BASS, root + (7 if root < 36 else -5), t0 + 3.5, 0.5, 62)
            for at in (0, 2):
                s.note(DRUMS, KICK, t0 + at, 0.5, 72)
            s.note(DRUMS, KICK, t0 + 2.5, 0.5, 48)
            for at in (1, 3):
                s.note(DRUMS, STICK, t0 + at, 0.3, 46)
                for m in chord[1:]:
                    s.note(PLUCKED, m, t0 + at, 0.5, 54)
            for i in range(8):
                s.note(DRUMS, SHAKER, t0 + i / 2, 0.2, 26 if i % 2 else 38)
            if phrase >= 1:
                for at, m in LEAD[(b - main) % 4]:
                    s.note(MARIMBA, m, t0 + at, 1, 76)
            if phrase >= 2:
                s.note(STRINGS, chord[3] + 12, t0, 4.05, 50, False)
        else:
            # The calm part before the end: the piano and the strings only.
            strings(b, chord, 64, 4)
            left_hand(b, root, 68)
            for i in range(4):
                s.note(PIANO, chord[BROKEN[i * 2]] + 12, t0 + i, 2, 76 - 3 * (b - calm))
            if b == calm:
                s.note(BASS, root, t0, 6, 70)
            if b == bars - 1:
                for i, m in enumerate(chord):
                    s.note(PIANO, m + 12, t0 + 2 + i / 2, 1, 56 + 5 * i)

    # A soft note of the vibraphone on each accent, on the eighth that is nearest.
    for i, at in enumerate(a for a in spec.get("accents", []) if 0.2 < a < end - 0.5):
        beat = round(at * 4) / 2
        chord = chord_of(int(beat // 4))[1]
        s.note(BELLS, chord[(i * 2) % 3] + 24, beat, 2, 52)

    # The end card: the home chord with its ninth, a long low note, and three notes that go up. They fade.
    root, chord = I
    e = bars * 4
    last = (duration - 0.6) * 2 - e
    s.control(PIANO, 64, 127, e + 0.05)
    for i, m in enumerate([root + 12, root + 24] + chord + [76]):
        s.note(PIANO, m, e + i * 0.04, last, 94 - 2 * i)
    for m in chord + [76]:
        s.note(STRINGS, m, e, last, 66, False)
    s.note(BASS, root, e, last, 76)
    for i, m in enumerate((74, 81, 86)):
        s.note(MARIMBA, m, e + 1 + i / 2, 2, 72)
    return s, duration * 2


def render(midi, out, duration):
    font = next((f for f in FONTS if f and os.path.exists(f)), None)
    if not font:
        sys.exit("no sound font: install fluid-soundfont-gm, or set SOUNDFONT to a General MIDI .sf2 file")
    raw = out + ".raw.wav"
    # A room with a soft echo, and no chorus: the chorus of the synthesizer sounds like a machine.
    subprocess.run(["fluidsynth", "-ni", "-q", "-r", str(SR), "-g", "0.6", "-o", "synth.chorus.active=0", "-o", "synth.reverb.active=1",
                    "-o", "synth.reverb.room-size=0.62", "-o", "synth.reverb.damp=0.5", "-o", "synth.reverb.level=0.55", "-o", "synth.reverb.width=0.9",
                    "-F", raw, font, midi], check=True, stdout=subprocess.DEVNULL)
    with wave.open(raw) as f:
        mix = np.frombuffer(f.readframes(f.getnframes()), "<i2").reshape(-1, 2).T / 32768
    os.remove(raw)
    n = int(duration * SR)
    mix = np.pad(mix, ((0, 0), (0, max(0, n - mix.shape[1]))))[:, :n]
    fade = int(2.4 * SR)
    mix[:, -fade:] *= np.linspace(1, 0, fade) ** 2
    mix[:, : int(0.05 * SR)] *= np.linspace(0, 1, int(0.05 * SR))
    # The level only: no limit that changes the sound. The peak is at -1 dB.
    mix = mix / np.max(np.abs(mix)) * 0.89
    with wave.open(out, "wb") as f:
        f.setnchannels(2)
        f.setsampwidth(2)
        f.setframerate(SR)
        f.writeframes((mix.T * 32767).astype("<i2").tobytes())


def main():
    spec = json.load(open(sys.argv[1]))
    out = sys.argv[2]
    score, beats = write(spec)
    midi = os.path.splitext(out)[0] + ".mid"
    score.save(midi, beats)
    render(midi, out, spec["duration"])
    print(f"score: 120 bpm, {spec['duration']:.1f} s, {midi}")


if __name__ == "__main__":
    main()
