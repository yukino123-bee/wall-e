#!/usr/bin/env python3
"""Offline speech-to-text from the microphone (faster-whisper, any of ~99 languages).
  listen.py once [--seconds 15] [--lang en|tl|auto]   wait for speech, stop after 1.2 s of silence, print the text
  listen.py wake [--langs en,tl]                      keep listening; print "COMMAND <lang>: ..." each time the wake word is heard,
                                                       and "HEARD <ms> <lang>: ..." for other speech (<ms> = when it began, epoch ms);
                                                       <lang> is the language heard, kept to --langs when given
            [--source NAME --barge LEVEL]              read the mic from NAME (the app's echo-cancel source) and print
                                                       "VOICE <ms>" as soon as a voice louder than LEVEL lasts 0.3 s, so the
                                                       app can stop talking while Mark is still speaking (barge-in)
  listen.py file AUDIO                                 transcribe an audio or video file
  listen.py --self-test
Run with ~/agent-workspace/tools/stt-venv/bin/python. Audio stays on this machine."""
import os, re, subprocess, sys, time
import numpy as np

RATE = 16000
CHUNK = RATE // 10  # 100 ms
MODEL_DIR = os.path.expanduser('~/agent-workspace/tools/stt-models')
SIZE = os.environ.get('STT_MODEL', 'base')  # tiny is faster, small is more accurate
WAKE = r'\b(?:hey\s+|hi\s+|ok(?:ay)?\s+)?(?:wall[\s-]?e|wally|wali|walley|wolly)\b[\s,.!?:-]*'
_model = None

def model():
    global _model
    if _model is None:
        from faster_whisper import WhisperModel
        _model = WhisperModel(SIZE, device='cpu', compute_type='int8', download_root=MODEL_DIR)
    return _model

def transcribe(audio, lang=None, langs=None):
    segs, info = model().transcribe(audio, language=None if lang in (None, 'auto') else lang, vad_filter=True, beam_size=1)
    if langs and info.language not in langs:  # short clips are often taken for a language Mark does not speak
        best = pick_lang(info.all_language_probs, langs)
        if best:
            return transcribe(audio, best)
    return ' '.join(s.text.strip() for s in segs).strip(), info.language

def pick_lang(probs, langs):
    """The most likely of Mark's languages in Whisper's [(lang, prob)] list, or None."""
    return max(((p, l) for l, p in probs or [] if l in langs), default=(0, None))[1]

def load_file(path):
    # ffmpeg instead of faster-whisper's own decoder: the installed PyAV does not match it
    raw = subprocess.run(['ffmpeg', '-v', 'error', '-i', path, '-f', 's16le', '-ac', '1', '-ar', str(RATE), '-'],
                         capture_output=True, check=True).stdout
    return np.frombuffer(raw, np.int16).astype(np.float32) / 32768

def after_wake(text):
    """Text after the wake word, '' if it was said alone, None if it was not said."""
    m = re.search(WAKE, text, re.I)
    return None if not m else text[m.end():].strip()

def rms(chunk):
    return np.sqrt(np.mean(chunk.astype(np.float32) ** 2))

def is_speech(chunk, floor):
    return rms(chunk) > max(150, floor * 3)

def record(max_seconds=15, silence=1.2, wait=30, source=None, barge=0, on_voice=None):
    """One utterance: wait up to `wait` s for speech, then record until `silence` s of quiet or max_seconds.
    With `barge`, on_voice(began) is called once 3 chunks in a row are louder than that.
    Returns (audio, epoch ms when the speech began) or (None, 0)."""
    target = ['--target', source] if source else []
    p = subprocess.Popen(['pw-record', *target, '--format=s16', f'--rate={RATE}', '--channels=1', '-'], stdout=subprocess.PIPE)
    try:
        floor, frames, quiet, started, t0, began, loud = 0.0, [], 0, False, time.time(), 0, 0
        while True:
            raw = p.stdout.read(CHUNK * 2)
            if len(raw) < CHUNK * 2:
                break
            c = np.frombuffer(raw, np.int16)
            if not started:
                level = np.sqrt(np.mean(c.astype(np.float32) ** 2))
                floor = level if not floor else 0.95 * floor + 0.05 * level  # learn the room noise
                if time.time() - t0 > 0.5 and is_speech(c, floor):
                    started, frames, began = True, [c], int(time.time() * 1000)
                    loud = 1 if barge and rms(c) > max(barge, floor * 8) else 0
                elif time.time() - t0 > wait:
                    return None, 0
                continue
            frames.append(c)
            quiet = 0 if is_speech(c, floor) else quiet + 1
            if barge and 0 <= loud < 3:
                loud = loud + 1 if rms(c) > max(barge, floor * 8) else 0
                if loud == 3:
                    on_voice(began)
                    loud = -1  # once per utterance
            if quiet * 0.1 >= silence or len(frames) * 0.1 >= max_seconds:
                break
        return (np.concatenate(frames).astype(np.float32) / 32768, began) if frames else (None, 0)
    finally:
        p.terminate()

def arg(name, default):
    a = sys.argv
    return a[a.index(name) + 1] if name in a else default

def self_test():
    assert after_wake('Hey Wall-E, open the calculator.') == 'open the calculator.'
    assert after_wake('wally turn the volume down') == 'turn the volume down'
    assert after_wake('Wall-E.') == ''
    assert after_wake('the wall is white') is None
    assert pick_lang([('es', 0.5), ('tl', 0.3), ('en', 0.2)], ['en', 'tl']) == 'tl'
    assert pick_lang([('es', 0.9)], ['en']) is None
    print('self-test ok')

if __name__ == '__main__':
    mode = sys.argv[1] if len(sys.argv) > 1 else ''
    if mode == '--self-test':
        self_test()
    elif mode == 'file':
        print(transcribe(load_file(sys.argv[2]), arg('--lang', None))[0])
    elif mode == 'once':
        audio, _ = record(float(arg('--seconds', 15)))
        if audio is None:
            sys.exit('No speech heard.')
        text, lang = transcribe(audio, arg('--lang', None))
        print(f'[{lang}] {text}')
    elif mode == 'wake':
        print('Listening for the wake word. Ctrl+C to stop.', flush=True)
        model()
        source, barge = arg('--source', None), float(arg('--barge', 0))
        langs = [l for l in arg('--langs', '').split(',') if l]
        voice = lambda began: print(f'VOICE {began}', flush=True)
        while True:
            audio, began = record(15, wait=3600, source=source, barge=barge if source else 0, on_voice=voice)
            if audio is None:
                continue
            text, lang = transcribe(audio, arg('--lang', None), langs)
            cmd = after_wake(text)
            if cmd is not None:
                print(f'COMMAND {lang}: {cmd}', flush=True)
            elif text:  # the app only uses it as a follow-up right after a spoken answer, else drops it
                print(f'HEARD {began} {lang}: {text}', flush=True)
    else:
        sys.exit(__doc__)
