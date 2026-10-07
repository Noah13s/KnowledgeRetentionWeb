# Knowledge Retention Android fork

This directory is a repository-owned fork of `llama-cpp-capacitor` 0.1.5. The
application consumes it through a local `file:` dependency.

## Native performance additions

- Builds a portable ARMv8 backend and an ARMv8.2 dot-product/FP16 backend.
- Selects the optimized backend only when Android reports `asimddp` and
  `asimdhp` CPU features.
- Compiles llama.cpp's ARM quantization and CPU repacking kernels.
- Wires `n_threads`, `n_threads_batch`, and `n_ubatch` into the native context.
- Supports `cpu_affinity_mask` and `strict_cpu` through attached llama.cpp
  threadpools. For example, `0xF0` selects CPU cores 4 through 7.

## State and measurement additions

- `loadSession()` and `saveSession()` persist real llama.cpp state.
- `prefillPrompt(prompt, options)` evaluates a prompt without generating a
  token and can persist/restore the resulting KV state.
- Prefill caches are invalidated by model identity, context/batch/thread
  configuration, caller cache key, and exact prompt contents.
- Prefill results report cache-load, prompt-evaluation, and cache-save times.
- `bench()` calls the native llama.cpp benchmark instead of returning a stub.

The fork is Android-only. Generated native libraries and Gradle/CMake build
artifacts are intentionally not committed.
