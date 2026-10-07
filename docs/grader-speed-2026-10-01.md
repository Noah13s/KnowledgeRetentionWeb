# Offline grading speed investigation — 1 October 2026

## Scope

OnePlus 8T (KB2003), Android 14, 8 GB RAM, Snapdragon 865 / Adreno 650. The same pinned Gemma 4 E4B `.litertlm` weights, 2048-token context, 160-token output budget, reason-first rubric, JSON schema and greedy sampling are used throughout. Private cases and raw results stay in ignored `benchmarks/grader/.local/`.

The previous complete CPU benchmark scored 166/170 with 15.656 s median semantic latency and 19.776 s p95. These are fixed regression labels, not production accuracy. Literal checks and exact saved corrections do not require model inference.

## Research

- [OnePlus specifications](https://www.oneplus.com/global/8t/specs) confirm Snapdragon 865 and Adreno 650. This is older hardware than the S26 Ultra used in Google's published model benchmarks.
- [LiteRT-LM Android guide](https://developers.google.com/edge/litert-lm/android) supports CPU/GPU backends and requires optional `libOpenCL.so` / `libvndksupport.so` manifest declarations for GPU access. Those declarations were absent; both were added for the experiment. The phone has the OpenCL library, and app logs confirm the `LITERT_CL` OpenCL delegate.
- The same guide recommends GPU multi-token prediction (speculative decoding). It must still be tested with our JSON constraints and device. Published [Gemma mobile benchmarks](https://huggingface.co/litert-community/gemma-4-E4B-it-litert-lm) are not OnePlus measurements.
- [Qualcomm NPU guide](https://developers.google.com/edge/litert/next/litert_lm_npu) lists SoC-specific exports for SM8550/SM8650/SM8750. It does not provide the required export for this SM8250 phone. The current Gemma file is a CPU/GPU export. NPU acceleration is not an immediately supported path for this setup.
- [SDK configuration](https://github.com/google-ai-edge/LiteRT-LM/blob/main/kotlin/java/com/google/ai/edge/litertlm/Config.kt) supports `prefillPrefaceOnInit`: the system instructions can be processed while a person reads a question. Availability was verified against the actual pinned 0.17.1 JAR and on Android, rather than assuming current main matches the installed SDK.
- General prefix reuse through cloned sessions is attractive, but the Kotlin 0.17.1 public API does not expose conversation cloning. An [open upstream report](https://github.com/google-ai-edge/LiteRT-LM/issues/2991) also describes sibling-clone interference in a different runtime/model setup. This investigation instead prepares a fresh conversation and consumes it only once.

## Experiments

A fixed 12-case screening set contains all four previous phone disagreements plus translations, missing list items, negation, definitions, similar identifiers, causal reversal and spelling mistakes. Because it intentionally includes failures, its agreement fraction is not comparable to the full 170-case score. No manual overrides are used as predictions.

| Configuration | Screening result | Median time after submission/preparation | Finding |
| --- | --- | ---: | --- |
| Previous CPU 4, same 12 cases | 8/12 | 15.656 s | Reference |
| GPU OpenCL, no speculative decoding | 7/12; 11/12 verdicts match CPU | 12.151 s | About 22% faster; introduces a false accept on the direction contradiction |
| GPU + speculative decoding | Fails first grade | No valid timing score | JSON constraint engine reports `compute_mask() called after stop`; not usable with this pinned runtime |
| CPU 4, fresh prepared preface | 8/12; 12/12 verdicts match CPU | 5.529 s | Median preparation 9.711 s; moves computation before submission |
| CPU 8, prepared, four-case timing screen | 4/4 | 6.009 s | No improvement over warmed CPU 4; preparation 9.818 s median |
| CPU 2, prepared, four-case timing screen | 4/4 | 7.422 s | Preparation is much slower: 17.089 s median |

The first prepared CPU screening launch overlapped APK replacement and did not produce completed cases. It was stopped, retained as diagnostic metadata, and rerun after installation finished. The completed `phone-speed-cpu-prepared-screen-v2` run supplies the 12-case results above.

These are ordinary app-process wall-clock timings under changing cache and thermal conditions, not a controlled laboratory benchmark. The first prepared CPU grade took 9.584 s; later grades took about 4.6–5.9 s. SDK profiling shows only 30–45 input tokens remain after preparation instead of roughly 430–450 total tokens. Its reported time-to-first-token includes prior work and is not treated as click-to-first-token latency.

## Implementation and validation

Preparation processes only the existing system instructions. It does not generate a fake answer, change the rubric, shorten the explanation, or carry another student's answer forward. The prepared conversation is consumed once and closed on success or failure. A mismatched system preface falls back to a fresh conversation. Releasing or replacing the model closes any unused prepared conversation. Native operations and app preparation/grading remain serialized.

The app begins preparation when a quiz question is shown. If a person submits before it finishes, grading waits for the remaining preparation; the 5.5-second result does not promise that wait for an immediate submission. This moves computation earlier rather than removing it. Separate prefill steps can add overhead, so total processing time must be considered separately from the wait after submission.

<!-- Complete validation and final installed configuration are added after measurement. -->

## Reproduction

With the debug APK and pinned model installed, app open, and `ANDROID_HOME` set:

```powershell
node benchmarks/grader/screen-phone-speed.mjs b18b1fa5 gpu 4 false new-gpu-screen
node benchmarks/grader/screen-phone-speed.mjs b18b1fa5 gpu 4 true new-mtp-screen
node benchmarks/grader/screen-phone-speed.mjs b18b1fa5 cpu 4 false new-prepared-screen screen true
node benchmarks/grader/screen-phone-speed.mjs b18b1fa5 cpu 8 false new-thread8-screen quick true
node benchmarks/grader/screen-phone-speed.mjs b18b1fa5 cpu 2 false new-thread2-screen quick true
node benchmarks/grader/screen-phone-speed.mjs b18b1fa5 cpu 4 false new-prepared-validation all true
node benchmarks/grader/check-phone-ui.mjs b18b1fa5 phone-ui-speed-checks 15000
node benchmarks/grader/summarize-speed.mjs
```
