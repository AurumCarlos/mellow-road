# Engine sound credits

## Road and drift cars

Engine loops taken from the [350Chev](https://github.com/Jxstrr0/350Chev/tree/main/sounds) project
(`sounds/`, downloaded 2026-10-28). That project trimmed each recording, held it at one measured rpm, cut
it to whole engine cycles, looped it with a crossfade, normalised loudness and encoded it as mono 96 kbps MP3.
Every source below is CC0 or public domain, so no attribution is required; it is listed for provenance.

| File | Used for | Recording | Author | License | Source | Loop rpm |
|---|---|---|---|---|---|---|
| `i4s_idle.mp3` | Highway | Chevrolet Lacetti 1.4 start and idle (I4) | AlexanderChe | CC0 1.0 | [Freesound 362942](https://freesound.org/people/AlexanderChe/sounds/362942/) | 877 |
| `i4_rev.mp3` | Highway | Peugeot 308 acceleration close to the exhaust (I4) | Nox_Sound | CC0 1.0 | [Freesound 522221](https://freesound.org/people/Nox_Sound/sounds/522221/) | 2274 |
| `f4_rev.mp3` | Highway | Scion FR-S on a DynoJet (flat-4) | dezoris | CC0 1.0 | [Freesound 183654](https://freesound.org/people/dezoris/sounds/183654/) | 5472 |
| `i6_idle.mp3` | Drift | BMW 320 (1988) engine (I6) | ninebilly | CC0 1.0 | [Freesound 173005](https://freesound.org/people/ninebilly/sounds/173005/) | 757 |
| `i6t_rev.mp3` | Drift | Toyota Supra on a chassis dyno, turbo (I6) | editboy23 | CC0 1.0 | [Freesound 496171](https://freesound.org/people/editboy23/sounds/496171/) | 3530 |
| `v6_rev.mp3` | Drift | Nissan Fuga 350GT VQ35HR (V6) | TTTNIS | Public domain | [Wikimedia Commons](https://commons.wikimedia.org/wiki/File:NISSAN_VQ35HR_engine.ogg) | 4111 |

## F1

Built by `scripts/build-engine-loops.cjs` from Freesound's public HQ preview MP3s (downloaded 2026-10-31). Both
recordings are trackside, so no stretch holds a steady rpm: for each loop the script tracks the firing frequency
(the strongest line of the exhaust note) through a short stretch, resamples the stretch to a constant pitch,
flattens its loudness, keeps a whole number of engine cycles, blends the tail over the head, normalises it and
encodes it as mono 96 kbps MP3. The firing frequency of each finished loop is measured again from its spectrum;
the loop rpm is that frequency × 120 / cylinders. The V8 was moving away from the microphone, so its rpm reads a
little low (Doppler shift); what the game uses is the firing frequency, which is exact.

| File | Recording | Author | License | Source | Stretch | Firing | Loop rpm |
|---|---|---|---|---|---|---|---|
| `f1_v6_a.mp3` | V6 formula race car at the Fairbairn hillclimb, Canberra (April 2013): pulling away up the hill | Ears68 | CC0 1.0 | [Freesound 185152](https://freesound.org/people/Ears68/sounds/185152/) | 16.9–17.8 s | 188 Hz | 3767 (V6) |
| `f1_v6_b.mp3` | same | Ears68 | CC0 1.0 | [Freesound 185152](https://freesound.org/people/Ears68/sounds/185152/) | 19.2–19.9 s | 286 Hz | 5715 (V6) |
| `f1_v6_c.mp3` | same, revs held on the line during the burnout | Ears68 | CC0 1.0 | [Freesound 185152](https://freesound.org/people/Ears68/sounds/185152/) | 4.5–5.4 s | 352 Hz | 7035 (V6) |
| `f1_v8_a.mp3` | Formula 1 2012 Red Bull Renault V8, demonstration race start at Sydney Motorsport Park (March 2013) | Ears68 | CC0 1.0 | [Freesound 181187](https://freesound.org/people/Ears68/sounds/181187/) | 11.95–12.6 s | 440 Hz | 6604 (V8) |
| `f1_v8_b.mp3` | same | Ears68 | CC0 1.0 | [Freesound 181187](https://freesound.org/people/Ears68/sounds/181187/) | 8.6–10.2 s | 476 Hz | 7140 (V8) |
| `f1_v8_c.mp3` | same | Ears68 | CC0 1.0 | [Freesound 181187](https://freesound.org/people/Ears68/sounds/181187/) | 10.65–11.7 s | 537 Hz | 8053 (V8) |
| `f1_v8_d.mp3` | same | Ears68 | CC0 1.0 | [Freesound 181187](https://freesound.org/people/Ears68/sounds/181187/) | 7.06–7.45 s | 585 Hz | 8770 (V8) |

## Tyre squeal

| File | Recording | Author | License | Source |
|---|---|---|---|---|
| `tyre_squeal.mp3` | Chrysler LHS tire squeal 04 (04-25-2009): tyres squealing while driving circles around the microphone | audible-edge (Tom Haigh) | CC0 1.0 | [Freesound 71739](https://freesound.org/people/audible-edge/sounds/71739/) |

Cut from the site's public HQ preview MP3 (downloaded 2026-10-28): the MPEG frames from 10.0 s to 14.0 s,
copied without re-encoding. The game drops the first 0.25 s, crossfades the last 0.5 s over the head to loop it,
and normalises its loudness at load time.
