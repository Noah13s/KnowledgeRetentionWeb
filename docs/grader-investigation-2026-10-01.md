# Offline quiz grading investigation — 1 October 2026

## Result and scope

The user resumed the investigation after the usage reset and requested **fully offline phone grading**. Research and initial benchmarks ran without the phone, as requested. The user subsequently connected the OnePlus 8T for Android verification. Private answers and model inference stayed on the PC or phone. No cloud grading service was used.

The replacement implemented in the app is **Gemma 4 E4B using LiteRT-LM 0.17.1**, combined with conservative literal checks, semantic grading, native JSON-schema constraints and strict result validation. A one-time 3.66 GB model download is required; subsequent Android grading uses the native model without network requests. The corrected llama.cpp adapter remains available for custom GGUF models.

The selected mobile export agrees with **166/170 labels (97.6%) on the OnePlus 8T**, and **165/170 (97.1%) in the LiteRT-LM JVM CPU runtime**, versus **141/170 (82.9%)** for the original desktop pipeline. Android has three false accepts and one false reject, with no invalid outputs. On the user's 46 corrections, agreement improves from 38/46 to **43/46**. This is an improvement, **not evidence that every answer will be graded reliably**. Some labels are ambiguous. The original Android grader was not benchmarked; the original desktop score is not a measured phone baseline.

## Data and methodology

- Backup: `D:\(D) Downloads\PersistentDataBackup (2).zip`.
- SHA-256: `f84325836a623026bdc31fe9b0ec755dedd59a4e49f806b26af52e2f32b51483`.
- 249 quizzes, 764 attempts, 46 overridden attempts: 26 corrected to true and 20 to false.
- Each correction matched one quiz by name, question and category. Quiz-key split: 25 development and 21 initially held out; repeated responses to a quiz stay together.
- 24 independently reviewed historical answers from other quiz keys. All are positive and mostly identifications; they are not representative of general semantic grading. Uncorrected historical AI labels were not treated as ground truth.
- 40 authored adversarial answers (20 development, 20 initially held out): lists, negations, identifiers, definitions, dates, signs, units, reversed relationships, translations, typos and prompt injection.
- 60 additional authored answers across 30 other actual backup questions, frozen before their first run. Balanced positive/negative pairs reduce the audit sample's positive bias.

Saved overrides were never used as predictions on these 170 answers. There are 41 literal bypasses. Model-evaluated agreements are **124/129 (96.1%) for the selected LiteRT export**, 120/129 (93.0%) for Qwen 4B in Ollama and 118/129 (91.5%) for Qwen in the vendored engine.

Initial held-out results informed later fixes, and confirmation results informed the command-case fix. **Final scores are regression scores, not untouched hold-out accuracy or a production accuracy estimate.** The initial Qwen 4B held-out run scored 59/65, and its initial fresh confirmation run scored 58/60. The LiteRT score combines the complete fixed 45-case development partition and 125-case remaining partition. Every answer uses a fresh conversation. Development used inline SDK calls; the remaining partition uses the identical API calls in the app's `OfflineGraderEngine.java`. The policy and sampling settings were unchanged between these partitions. Private per-case predictions, metadata and policy hashes remain under ignored `benchmarks/grader/.local/`.

## Final same-case comparison

| Group | Original 1.7B, Ollama | Qwen 4B, Ollama | Qwen 4B, native CPU | Selected Gemma 4 E4B, LiteRT CPU |
| --- | ---: | ---: | ---: | ---: |
| User corrections | 38/46 | 39/46 | 39/46 | 43/46 |
| Independently reviewed history | 24/24 | 24/24 | 23/24 | 24/24 |
| Adversarial answers | 30/40 | 39/40 | 39/40 | 39/40 |
| Confirmation answers | 49/60 | 59/60 | 58/60 | 59/60 |
| Total agreement | 141/170 | 161/170 | 159/170 | 165/170 |
| False accepts | 27 | 4 | 5 | 4 |
| False rejects | 2 | 5 | 6 | 1 |
| Invalid outputs | 0 | 0 | 0 | 0 |

The baseline runs the original TypeScript algorithm against local Ollama. It **does not reproduce the defective Android JNI bridge**, so it is not the old phone's measured accuracy. The replacement changes both model and policy; this comparison does not isolate one change's effect.

The actual Android benchmark scored **43/46 user corrections, 24/24 audited history, 40/40 adversarial cases and 59/60 confirmation cases: 166/170 total**. Of 129 semantic model calls, 125 agreed with their labels (96.9%); the remaining 41 cases used literal checks. Phone and desktop LiteRT verdicts agree on 169/170 cases. Android correctly rejects the contradictory-direction case that desktop accepts, despite identical policy and sampling settings. Runtime results therefore should not be assumed identical.

### Other candidates

Screening uses the same case files, but prompt/policy refinements occurred between early runs. Their metadata hashes identify the exact policies. These rows are not a controlled model-only ranking.

| Candidate | Agreements / cases | Finding |
| --- | ---: | --- |
| Qwen3 1.7B, structured reason-first | 32/45 | Small model remained unreliable |
| Qwen3 4B Q4, initial improved prompt | 43/45 development; 59/65 held out | Native-compatible candidate |
| Qwen3.5 4B Q4, initial prompt | 39/45 development; 62/65 held out | New architecture missing from vendored engine |
| Qwen3.5 4B Q4, final policy | 158/170 | Three false accepts, nine false rejects; worse on user corrections (36/46) |
| LFM2.5 1.2B Q4 | 22/45 | 23 false accepts; also accepted an explicit unknown answer |
| Gemma **3** 4B Q4 | 36/45 development; 58/65 held out | Excess false accepts; this is not Gemma 4 |
| DeepSeek R1 8B | 36/45 | More memory, worse agreement |
| Qwen3 4B Q4, verdict-only | 160/170 | Faster output but six false accepts; reason-first retained |
| Qwen3 4B Q8, verdict-only | 159/170 | Larger weights did not improve agreement |
| Qwen3 4B Q4, example-rich alternate rubric | 156/170 | Rejected translations and valid short answers; discarded |
| Gemma 4 E2B, official QAT Q4_0 | 38/45 development | Six false accepts, one false reject; did not pass the development screen |
| Gemma 4 E4B, official QAT Q4_0 GGUF | 43/45 development; 163/170 total | Better desktop result; native GGUF architecture is unsupported in the vendored engine |
| Gemma 4 E4B, mobile `.litertlm` export | 42/45 development; 123/125 remaining; 165/170 total | Best complete result; selected for Android through LiteRT-LM |

A 23 GB Qwen3.6 reference model failed to produce a usable first result on this 16 GB PC under memory pressure. No score was assigned. Gemma 4 GGUF runs used Ollama's embedded chat template with thinking explicitly disabled. Their architecture is missing from the vendored engine. The separate E4B mobile export justified adding LiteRT-LM; a GGUF score alone did not establish its mobile-runtime grading score.

## Native defects fixed

1. **Sampler reuse:** requests changed settings without rebuilding the existing sampler. Warm-up, preparation and grading shared sampler state. Each completion now initializes a fresh sampler after applying its parameters; prompt KV cache remains reusable.
2. **Grammar/stop parameters:** the bridge ignored them and `rewind()` cleared them. It now applies them after rewinding and forwards them to sampling.
3. **End of generation:** the loop checked hardcoded token 2. The engine detects vocabulary-specific EOG and returns token -1; the loop now respects this and `has_next_token`.
4. **Status:** truncation/context flags were always reported false. Real flags now reach the app; incomplete output is a grading error, without recording a wrong answer.
5. **Model metadata:** initialization forced RoPE base 10,000; the selected GGUF declares 5,000,000. Initialization now uses model metadata. A controlled 22-case desktop comparison scored 22/22 with either setting, so it did **not** establish an accuracy effect from that override.
6. **Concurrency:** warm-up, preparation, grading, preload, configuration changes and unloading serialize through one queue. Configuration changes release the current context before replacement.

Correction to the paused notes: the claim that integer temperature zero fails `getDouble()` was unsupported. The original completion getter uses the correct primitive-double JNI signature, and integer JSON numbers can be converted. The confirmed sampling defect is reuse of an existing sampler. Grading explicitly uses temperature 0, repetition penalty 1 and seed 42.

## Policy and saved corrections

- Preserve signs, units, code symbols and command-option case. Convert supported simple SI quantities. Require full date precision only when requested.
- Remove unsafe substring, natural-language alternative and unordered word-bag shortcuts. Semantic definitions, lists and relationships go to the model.
- Accept paraphrases, translations, minor typos and short answers supplying the requested fact. Generate a brief comparison, then a boolean verdict, within 160 tokens.
- Escape chat control tokens in answer data. Strictly validate JSON. Grammar guarantees format, not truth.
- Exact manual grades remain available. Up to six corrections for this exact quiz can calibrate new paraphrases. Future corrections store the reference and original response to prevent stale reuse after reference edits or option-case changes. Legacy corrections lack that reference metadata.
- Separate eight-case Qwen and selected LiteRT calibration experiments each scored **7/8**. They supply earlier human examples, so they are **not included in the 170-case accuracy score**. Their remaining disagreement involved an alias rejected by the user despite usual factual equivalence.
- Downloads use temporary files, publishing only after a complete transfer. Failed downloads cannot appear installed.

The selected export's five disagreements involve an alias rejected by the user, a descriptive identification the user accepted, an acronym expansion accepted in place of a definition, a contradictory direction claim, and an incomplete acronym expansion. Some source questions/preferences need clearer per-quiz criteria. Image identification receives the stored reference identity, not the photo; it cannot verify whether the photo has the right reference. User data and labels were not silently rewritten.

## Research

- [Qwen3-4B-Instruct-2507](https://huggingface.co/Qwen/Qwen3-4B-Instruct-2507): non-thinking instruction model with a compatible architecture. Published general benchmarks are not grading evidence.
- [Qwen3.5-4B](https://huggingface.co/Qwen/Qwen3.5-4B): newer hybrid architecture requires an engine upgrade; thinking controls/templates need explicit handling.
- [LFM2.5-1.2B-Instruct](https://huggingface.co/LiquidAI/LFM2.5-1.2B-Instruct): small edge model; actual grading results outweighed its suitability claims.
- [Gemma 4 model card](https://ai.google.dev/gemma/docs/core/model_card_4): E2B/E4B target mobile/edge devices. Effective counts exclude embedding tables: E2B has 5.1B total parameters. Thinking/system formatting differs from Gemma 3.
- [LiteRT-LM](https://github.com/google-ai-edge/LiteRT-LM) and [Android API](https://ai.google.dev/edge/litert-lm/android): current Android/JVM runtime alternative using `.litertlm` exports. GPU/NPU support does not establish performance on this OnePlus.
- [Gemma 4 E4B mobile export](https://huggingface.co/litert-community/gemma-4-E4B-it-litert-lm): public CPU/GPU export. Its published Android CPU memory result is about 3.3 GB on an S26 Ultra, with different first-run behavior possible. That is **not a measurement of this OnePlus**. The Windows SDK benchmark uses more memory because backend layouts differ.
- [Gemma 3n](https://ai.google.dev/gemma/docs/gemma-3n): effective size depends on runtime parameter skipping/embedding caching.
- [llama.cpp grammars](https://github.com/ggml-org/llama.cpp/blob/master/grammars/README.md): structured output controls syntax only.

## Artifact and verification

Pinned recommended Android model URL:
`https://huggingface.co/litert-community/gemma-4-E4B-it-litert-lm/resolve/2eee7ac325f20eb8c9ac1d0e972f7c84663062da/gemma-4-E4B-it.litertlm`

Weight size: 3,659,530,240 bytes (3.41 GiB). SHA-256: `0b2a8980ce155fd97673d8e820b4d29d9c7d99b8fa6806f425d969b145bd52e0`. The benchmark download was checksum verified. CPU threads: 4; context: 2048; output budget: 160; temperature: 0; top-k: 1; seed: 42; thinking disabled. No vision/audio backend is initialized. Each grade has a fresh conversation, JSON constraints and strict application parsing. The SDK does not expose usable timing/token statistics in its normal 0.17.1 EngineConfig; the app displays wall-clock time without inventing token counts.

Weights are not bundled in the APK. Existing default 1.7B configuration migrates to the recommendation; custom choices remain preserved. Pinned model files must match their expected size to be considered installed. Interrupted downloads use temporary files.

Compatible alternative / desktop Ollama default:
`https://huggingface.co/unsloth/Qwen3-4B-Instruct-2507-GGUF/resolve/a06e946bb6b655725eafa393f4a9745d460374c9/Qwen3-4B-Instruct-2507-Q4_K_M.gguf`

Qwen weight size: 2,497,281,120 bytes (2.33 GiB). SHA-256: `3605803b982cb64aead44f6c1b2ae36e3acdb41d8e46c8a94c6533bc4c67e597`.

- Twelve regression tests pass: numeric/case handling, missing facts, JSON parsing, prompt escaping, saved history, queue concurrency, both native offline adapters, incomplete downloads and existing truncated files. A one-time parity check verified that the shared-message refactor leaves all 1,700 GGUF prompts (170 cases, five formats, with/without examples) and literal decisions unchanged.
- Targeted lint passes for `grader.ts`, `localLlm.ts`, `quizStats.ts`, `AiSettingsPage.tsx`. Full-project lint has pre-existing failures.
- TypeScript/Vite, Capacitor sync and Android debug compilation pass. Sync reports an existing Capacitor core/android version mismatch.
- Both Android adapters compile for ARM64. The selected mobile export ran locally using LiteRT-LM JVM 0.17.1 CPU: **165/170 agreements**, with no invalid outputs. The shared Java inference class is compiled into the app and the benchmark host. Android results are measured through the installed app's Capacitor plugin, rather than inferred from the desktop score.
- Selected LiteRT runtime checks pass **4/4**: a translated month, a wrong direction, an A/B/A repeated request, and explicit context overflow. Overflow is surfaced as a grading error instead of a wrong-answer verdict. Calibration with human examples is **7/8**, separately from the 170-case score.
- The corrected vendored C++ engine also ran offline on Windows x64 CPU with native GBNF: **159/170 agreements**, plus **22/22** in its smoke test with A/B/A repeats. These runs confirm that GPU scores do not transfer exactly to another runtime.
- Desktop GPU/CPU per-case timings are retained. They are not phone timings and were not collected under rigorously controlled load.
- Windows native-host peak working set observed during the full run was 4,645,130,240 bytes (4.33 GiB). This includes mapped weights and CPU repacking; the 2.33 GiB file size is not a RAM requirement. Android may reclaim mapped pages differently, so this is not a phone memory measurement.
- APK: `android/app/build/outputs/apk/debug/app-debug.apk`; final artifact hash is saved with aggregate results.

Earlier answer-frequency shuffle, category counts, lowercase input and November text-input fixes remain present.

## Android verification

Device: OnePlus 8T (KB2003), Android 14, 8 GB RAM. The APK was installed with `adb install -r`, preserving app data. A private app-data backup was taken before installation. The pinned Gemma model was copied to the app's internal models directory and its SHA-256 verified on the phone. The installed APK checksum also matches the local artifact: `bbaaf1c205f25d3e520c3c7b955e75b80299ddc6343f06fac35c744b740d4314`. No quiz attempts are created by the benchmark.

The first Android session stopped after 28 completed cases when the user disconnected the low-battery phone to charge it. A transport error on case 29 remains in the private raw log. The resumed session retains that evidence and continues from the complete prefix. Literal decisions use the identical compiled app policy on the PC; semantic decisions execute Android ARM64 kernels through the actual installed Capacitor plugin. The activity's temporary keep-screen-on flag is restored after the run; global device settings are not changed.

The resumed session started at 53% charge. Timing samples include both sessions, sustained CPU load and ordinary app UI navigation; they are not a controlled thermal benchmark. Initialization measurements are warm/cache-assisted, not guaranteed cold-start times. Android's `TOTAL PSS` in these reports includes swapped pages; it must not be described as resident physical RAM. RSS and swap PSS are reported separately where observed.

Observed app UI: General Knowledge shows **249 quizzes**; its subcategories show 0, 8, 66, 57, 30, 21, 18 and 49 quizzes. Hobbies / Boat license shows 57. Settings shows **Ready to grade**, `gemma-4-E4B-it.litertlm`, 3.41 GiB and GPU off. Both test-answer fields have `autocapitalize="none"`. The original November question asks for the phonetic-alphabet word for N. The deployed answer-input classifier chooses text for `November`, number for a bare year, and the date input mode for a numeric full date.

Full phone benchmark: **166/170**, three false accepts, one false reject, zero invalid model outputs. The raw log also preserves the earlier transport failure; that interrupted request is not a completed prediction and was resumed once the phone reconnected. No model disagreement was selectively retried or discarded.

Semantic calls took a median **15,656 ms** and p95 **19,776 ms**. The largest sampled Android `TOTAL RSS` was **2,759,264 KiB (2.63 GiB)** and `TOTAL PSS` **3,327,806 KiB (3.17 GiB, including swap)**. A separate snapshot during the resumed session reported **771,115 KiB swap PSS**. These samples cover the entire app process; they are not a guaranteed minimum RAM specification. Warm initialization was 552 ms in the resumed session. The CPU grader is materially slower than an immediate literal match.

The four Android disagreements are the alias rejected by the user, the descriptive identification accepted by the user, an acronym expansion accepted in place of a definition, and an incomplete acronym expansion. Exact existing corrections still take precedence in the app; the benchmark deliberately does not use them as predictions.

Visible app checks pass **6/6**: answer fields are text with capitalization disabled; a French month translation is accepted; the wrong direction is rejected; the contradictory-direction case remains rejected when repeated through the full app pipeline; the original phonetic-alphabet November answer is accepted; and learning history remains unchanged. Observed semantic UI times were 17.2, 17.6 and 18.6 seconds. A screenshot of the original November test is retained privately. The phone finished at 46% charge, compared with 53% at resumption. The temporary screen-awake flag was restored, and continuous inference stopped.

## Reproduction

From the repository root; private data/results remain in ignored `.local`:

```powershell
node --test benchmarks/grader/policy.test.mjs benchmarks/grader/runtime.test.mjs benchmarks/grader/history.test.mjs
node benchmarks/grader/pull.mjs hf.co/unsloth/Qwen3-4B-Instruct-2507-GGUF:Q4_K_M
node benchmarks/grader/run.mjs mode=hybrid model=hf.co/unsloth/Qwen3-4B-Instruct-2507-GGUF:Q4_K_M template=qwen3-instruct constrained=true split=all name=new-selected-run
node benchmarks/grader/build-native-host.mjs
node benchmarks/grader/run-native.mjs D:/LLM/blobs/sha256-3605803b982cb64aead44f6c1b2ae36e3acdb41d8e46c8a94c6533bc4c67e597 native-smoke new-native-run
$env:JAVA_HOME='C:\Program Files\Eclipse Adoptium\jdk-21.0.10.7-hotspot'
$env:ANDROID_HOME='D:\Softwares\Android\Sdk'
node benchmarks/grader/download-litert-model.mjs
node benchmarks/grader/build-litert-host.mjs
node benchmarks/grader/run-litert.mjs all new-litert-run
node benchmarks/grader/smoke-litert.mjs
# With the debug APK and pinned model installed, and the app open:
node benchmarks/grader/run-phone.mjs b18b1fa5 all new-phone-run
node benchmarks/grader/check-phone-ui.mjs b18b1fa5
npm run build
npx cap sync android
.\android\gradlew.bat -p android assembleDebug --quiet
```

The vendored native host requires VS2022 C++ tools, an AVX2 x64 PC and CMake (defaults to Android SDK CMake; pass a different executable path if needed). The LiteRT host requires Java 21 and downloads its pinned SDK dependency from Maven. `extract.mjs <backup.zip>` recreates corrections and an unlabelled audit sample; independently review the latter before grading it. Original snapshots and private reviewed samples remain local. Use new run names after policy changes; metadata records policy hashes. `merge-litert-results.mjs` combines the original complete development and remaining partitions after verifying their configuration and policy hashes.
