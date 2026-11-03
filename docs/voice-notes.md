# Dictation — design notes

Written 2026-11-03, while adding a microphone to the new-task dialog. A set of decisions with their reasoning attached, so the reasoning can be attacked instead of the conclusions having to be rediscovered.

The spine, in two sentences: **the new-task description can be spoken, and the transcription runs on the machine that recorded it.** There is no hosted API in the path, which is the only version of this feature that belongs in a tool whose promise is "your machine, your keys".

## 1. Local means local

**Decision.** Transcription runs through a `whisper.cpp` binary on the same machine as the board. The browser records; the local server transcribes.

**Why.** The obvious implementation, `webkitSpeechRecognition`, is not local: Chrome streams the audio to Google, and Safari's on-device path cannot be forced from script and falls back to Apple's servers when it feels like it. A readme that says "nothing leaves your machine" and a feature that quietly uploads a sentence naming a private repo is worse than no feature. Local batch transcription costs a few seconds and no trust.

**Notes.** The microphone permission is the browser's own. Nothing beyond it is asked for: no Apple TCC grant, no key, no account.

## 2. whisper.cpp, not the OS

**Decision.** The bundler-agnostic binary is `whisper-cli` from whisper.cpp, found on `PATH`, in the managed directory, or named by `ZELIO_WHISPER_BIN`.

**Why.** macOS ships `SFSpeechRecognizer`, and with `requiresOnDeviceRecognition` it needs no model download at all. But it needs a native process that holds the microphone — a second binary, an entitlement, and a permission prompt that a browser tab cannot give — and it is macOS-only. whisper.cpp is one executable that reads a file, works the same on Linux, and lets the model be chosen by path. The browser already holds the microphone; the server only has to read a WAV.

## 3. Nothing is bundled

**Decision.** The binary is not shipped and is not downloaded; the model is downloaded on first use (142 MB, `ggml-base.en.bin`) into `~/.zelio/voice`, shared across repos.

**Why.** A universal binary plus a model is larger than the rest of Zelio combined, and `npx zelio` should not grow a 150 MB install for a feature most people never press. The model is the part fetching can fix without a toolchain, so it is the part that is fetched. The binary gets a sentence naming the fix instead: `brew install whisper-cpp`, or `ZELIO_WHISPER_BIN`.

**Notes.** The download is `.part` + rename, so an interrupted fetch is never mistaken for a model, and the first four bytes are checked for the `ggml` magic together with a size floor — a CDN error page handed to whisper is a segfault, not a message.

## 4. Live means the tail keeps being re-decoded

**Decision.** The microphone stays open. While the person talks, the phrase so far is re-decoded about every 650 ms and shown as the _tail_ of the sentence — a preview, replaced each time it improves. An energy segmenter in the page cuts the phrase at a pause of about 750 ms (or at 8 s of unbroken speech); that cut is decoded once more and folded into the part of the sentence that no longer changes.

**Why.** Waiting for a pause before showing anything is a worse keyboard, not a faster one — the request that started this was literally "word by word, instead of waiting till I shut up". Whisper has no streaming decoder, so the only honest way to get there is to decode the same growing audio again and again: the phrase at 2 s is a prefix of the phrase at 4 s, so the text grows the way typing does. What is shown is never committed until a pause confirms it, which is what lets a later decode fix an earlier guess without the sentence crawling backwards at random.

**Engines.** Moonshine is the default, because it is the one that makes this feature feel live: it does not pad short audio to a 30-second window, so a three-second phrase decodes in tens of milliseconds and the preview can refresh every ~350 ms. Whisper stays for the machines that already had it, for `ZELIO_VOICE_ENGINE=whisper`, and as the fallback when Moonshine's model cannot be fetched — its text is better (promptable vocabulary, punctuation, English-plus) and its decode is about a second.

**Notes.** Two costs sit in front of every refresh: the preview interval and one decode. The load was the larger one — about a second on an M1 Pro, often longer than the phrase itself — so decodes go to a `whisper-server` started on first use with the model already in memory. Measured through the local route: 1.5 s for a 6.6 s sentence, 1.2 s for a 3 s one, against 2.2 s and 2.0 s through the CLI. Previews are throttled by what is in flight and by how much new audio arrived, so a slow machine shows text less often instead of falling behind; a failed preview is silent, because the phrase commit will report the real failure.

The more literal alternative — replace the tail every second from a fixed sliding window, or keep only tokens two consecutive hypotheses agree on (local agreement) — decodes the same audio several times _and_ rewrites text that was already on screen. Re-decoding one growing phrase is simpler, and a prefix of it is what the person just said.

## 5. WAV, because the containers browsers record are not readable

**Decision.** The page takes raw float blocks from an `AudioWorklet`, cuts phrases from them, and renders each phrase once through a 16 kHz `OfflineAudioContext` into 16-bit mono PCM WAV.

**Why.** `whisper-cli` reads flac, mp3, ogg and wav through miniaudio. Browsers _record_ WebM/Opus in Chrome and MP4/AAC in Safari, neither of which is on that list, and a WebM fragment cannot be cut at an arbitrary point — which is what streaming needs. Raw blocks can be cut anywhere, so the worklet is the capture and the container problem disappears: no ffmpeg, no decode step, no 70 MB binary.

## 6. The decoder is biased, not constrained

**Decision.** Every run passes a one-line `--prompt` naming this app's vocabulary, overridable with `ZELIO_WHISPER_PROMPT`.

**Why.** Measured, not guessed: on the base model a test sentence came back as "**Zileo** should show me a weekly digest of **full requests**", and with the prompt the same audio came back correct. Those are exactly the words the planner needs, and a person should not have to fix two words before the ticket is drafted.

**Notes.** It is a bias, not a grammar: speech outside the list still transcribes, which is what makes it safe to leave on. A per-repo vocabulary derived from the index would be better and is not done.

## 7. No second model pass

**Decision.** Whatever whisper says goes into the field, minus non-speech tags. No filler removal, no "cleanup" call.

**Why.** The planner already reads messy sentences for a living, and it is the component whose job is to find the goal inside a rambling description. Adding a model to remove words another model produced is circular, and it would put a second network call inside a feature whose point is not having one.

## 8. A build that aborts on Metal gets one CPU retry

**Decision.** Run with the GPU, and if the process dies of `SIGABRT` (`exit 134`) before producing text, mark that binary CPU-only for the rest of the process and retry once without it.

**Why.** The Homebrew 1.9.5 build on this machine aborts before decoding anything: `ggml_backend_sched_buffer_supported ... MTL0 ... cannot run the operation (NONE)`. That is a property of the installed build, not of the utterance, so the discovery is paid once. Measured on an M1 Pro: a 7-second sentence transcribes in ~3.4 s on CPU, including model load; the aborted probe costs ~0.3 s once.

**Notes.** `ZELIO_WHISPER_GPU=0` skips the probe entirely for anyone who knows their build. Threads are left at whisper's default of four: on this machine `-t 8` was measurably slower than four, so "more threads" is not a safe default either.

## 9. The words arrive, the turn does not start

**Decision.** The microphone button appends to the field and focuses it. It never submits.

**Why.** The description field starts a planner turn on Enter. A transcript that auto-submitted would start work on a half-heard sentence, and the whole capture flow assumes a card is a draft until it is confirmed. Voice is a faster keyboard, not a second button.

## 10. Limits, because the input is a person

**Decision.** Two minutes of recording in the page, 8 MB on the wire (checked by `content-length` before the body is read), 120 s subprocess timeout, audio deleted in a `finally`, token-authenticated like every other route.

**Why.** The endpoint is a door into the machine that runs whisper; it should not be a way to fill a disk or pin a core. Eight megabytes is four minutes of this format, so the network cap is generous even for a long description.

## Not done

- **A real VAD.** The segmenter is an energy threshold with an adaptive floor. It is defeated by a noisy room and by very quiet microphones; `silero-vad` would not be.
- **A warm server for every machine.** `whisper-server` is used when installed, and its Metal path is off by default because a backend that cannot allocate aborts at startup, in front of the person. `ZELIO_WHISPER_GPU=1` opts in; a machine where it works deserves better than the CPU.
- **Dictation in comments and answers.** The route is generic; the button is the only thing that would need placing, and the wizard's other fields are choices, not sentences.

## Open

- Should a transcript get a trailing space or a new sentence? Today it joins with a space, and a person who paused between two thoughts gets one paragraph.
- Is `base.en` the right default? `small.en` is 3× larger and better on names; the prompt covers the jargon at `base`, so the default stays small until the failures are about accents rather than nouns.
