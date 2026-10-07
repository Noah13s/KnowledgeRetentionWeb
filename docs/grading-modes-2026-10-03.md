# Online and offline grading — 3 October 2026

## Use

Open **Settings → AI answer grading → Grading mode**.

- **Online · private server:** sends the submitted question, reference, answer and up to six relevant previous human grades to the authenticated HTTPS endpoint on `knowledge.noah-work.com`. Gemma 4 E4B runs on the private server's GTX 1650. It does not load the phone's model.
- **Offline · on this device:** uses the installed Gemma 4 E4B model and LiteRT-LM CPU engine. Server status checks, question preparation and grading requests are disabled. Existing server requests are cancelled when changing mode. The quiz player's own image-search and optional Google Drive features remain separate from grading; the mode does not toggle Android's Wi-Fi.

The choice persists across app restarts. Switching to online unloads the native model but retains its downloaded file. Switching back to offline may need a cold load and preparation; subsequent quiz questions prepare the grader while being read. Online errors do not silently fall back to offline inference and do not record a wrong answer. Literal matches and exact saved human corrections still return immediately without LLM inference.

**GPU lifetime update:** online foreground clients now hold renewable sessions. Backgrounding, closing or choosing offline releases this app's session; the last client releases the server worker and its VRAM. A 45-second timeout covers undelivered close notifications. The server no longer loads the model at service startup. See [lifetime verification](gpu-lifetime-2026-10-03.md).

The connected phone's server access key has been provisioned privately; no key is bundled into the APK or public website. Other clients can enter the key in Settings. The Android default remains offline. The browser defaults to online; its optional offline mode supports only Ollama at a loopback address on that computer, never a remote Ollama endpoint.

## Same selected model

Both environments use `gemma-4-E4B-it.litertlm` from revision `2eee7ac325f20eb8c9ac1d0e972f7c84663062da`.

- Bytes: 3,659,530,240.
- SHA-256: `0b2a8980ce155fd97673d8e820b4d29d9c7d99b8fa6806f425d969b145bd52e0`.
- SDK: LiteRT-LM 0.17.1, Android and JVM editions.
- Same shared Java grading engine, generated grading rubric, JSON schema, 2048-token context, greedy sampler, 160-token output cap and disabled thinking.

The service's model is resident. It consumes each fresh conversation once, then prepares another unused system preface between submissions. The preface contains no student's answer. Backend arithmetic differs between server GPU and phone CPU, so identical weights do not guarantee identical verdicts. These changes do not establish a new accuracy score.

## Measurements and delivery

Only four public server checks and one answer per phone mode were used. The discontinued 170-case benchmark was not resumed.

| Public HTTPS server check | Expected verdict matched | Request time |
| --- | --- | ---: |
| November / novembre translation | Yes | 1,355 ms |
| Wrong port-side direction | Yes | 2,754 ms |
| Contradictory port-side direction | Yes | 2,712 ms |
| Photosynthesis paraphrase | Yes | 2,570 ms |

Server CPU 6 testing was slower (about 4.8–10 seconds) and missed the contradictory-direction example. The selected Linux GPU backend passed all four small checks; it uses about 2.8 GB of the GTX 1650's 4 GB. Linux uses LiteRT WebGPU, whereas the earlier phone GPU experiment used OpenCL; the phone retains its validated CPU configuration. These are ordinary-device timings, not a production accuracy estimate.

Actual OnePlus 8T UI checks:

- Online November translation: correct, 1,357 ms after clicking; one server request and no native inference calls.
- Offline translation immediately after switching and initiating the model: correct, 21,170 ms after clicking. The observation includes unfinished cold preparation and is not a warmed decoder measurement.
- Offline grading/status/preparation: zero server requests; native initialize/grade/prepare observed.
- Offline selection persisted after reload; learning history unchanged.

Fifteen targeted policy/history/runtime tests passed, including cancellation during an online grade, offline network isolation and no automatic fallback on server error. TypeScript/Vite build, Capacitor sync, Android Gradle build and APK replacement passed. Targeted lint has no errors; QuizPlayer retains its pre-existing hook dependency warning. The full project lint was not used as a gate.

The live website was updated and its public bundle verified. The server service is enabled under systemd, listens only on loopback, and accepts authenticated grading through Nginx HTTPS. Unauthenticated calls return 401, disallowed origins 403, and Android preflight succeeds. Static website and Nginx backups were taken before deployment.

## Maintenance

Server source and deployment files live in `D:\Projects\Code\products\services\knowledge-grader` and `deploy`. See that service's README. `benchmarks/grader/build-server.mjs` copies the actual mobile engine and generates the server's policy so subsequent deployments can preserve the shared implementation.

Private diagnostics and phone configuration backups stay in ignored `benchmarks/grader/.local`. No private quiz answers, server key or model weights are published in the source report.

The selected SDK's configuration and supported backend APIs were checked against the actual JAR and [LiteRT-LM source](https://github.com/google-ai-edge/LiteRT-LM), with the [model export](https://huggingface.co/litert-community/gemma-4-E4B-it-litert-lm) pinned above. The service reuses the app's 0.17.1 API rather than assuming the current main branch has the same interface.
