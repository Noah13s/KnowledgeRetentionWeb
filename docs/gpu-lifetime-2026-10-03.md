# Foreground GPU lifetime — 3 October 2026

## Behavior

The selected Gemma 4 E4B model and grading rules remain the same. The server no longer loads the model at service startup or holds it indefinitely after the app closes.

- Opening an **online** app acquires a foreground session and starts preparing the model. Heartbeats renew the session every 15 seconds.
- Backgrounding, closing, hiding a browser page or selecting offline mode ends that client's session. Status polling stops contacting the server while backgrounded.
- When the last session ends, the server stops **only its own recorded inference child process**, releasing both the model's tensors and the child's complete GPU driver context.
- An undelivered close notification, force-stop, crash or disconnected phone is covered by a 45-second session expiry, checked every second.
- Independent app/browser instances have independent session IDs. Closing one does not unload a worker another foreground client still needs. Versioned leases prevent a delayed heartbeat from undoing a newer close.
- The always-running HTTP service owns no GPU context. Status requests do not extend sessions or wake the model.

No GPU-wide reset, power setting, persistence setting, Ollama unload, other service restart or other project's process termination is performed. Other projects continue to own their resources independently. A GPU used by another project can remain active after this grader releases its model.

The close request is a best-effort HTTPS request with keepalive. Android foreground/background events and browser visibility/page events are both handled. The server timeout is the fallback when an app is terminated before it can send anything.

## Verified on the actual server and OnePlus 8T

| Check | Observation |
| --- | --- |
| Foreground online grading | Correct translated-month answer in 1,580 ms; worker occupied about 2.6 GB of VRAM |
| Phone sent to background | Last session ended and model VRAM released in 1,705 ms; only 1 MiB total VRAM remained |
| Two clients, one closes | Remaining foreground client's worker stayed loaded and ready |
| Remaining client stops heartbeats | Worker and VRAM released about 45.4 seconds after acquisition |
| Phone resumed | Fresh worker automatically loaded and prepared in 16,927 ms |
| Phone backgrounded again | No model process remained; GPU returned to P8 idle at 1 MiB VRAM and about 4.05 W |
| Learning history | Unchanged |

P0 immediately after work can persist briefly while the driver settles. The later P8 reading confirms low-power idle in this test, where no other GPU workload was present. It is not a guarantee that every other project's usage permits idle.

Reopening after VRAM release requires a cold initialization. The measured approximately 17 seconds is preparation after reopening, not warm grading time. Loading starts while the person is in the app so subsequent submissions can use the prepared model. The model weights are not downloaded again.

Sixteen targeted policy/history/runtime tests passed, including foreground heartbeats, background polling isolation, release/resume ordering, offline isolation and cancellation. Eight clock-controlled Java checks passed for session expiry, multiple clients, heartbeat renewal and reordered messages. No 170-case grading benchmark was resumed.

The TypeScript/Vite build, targeted lint, Capacitor sync, Gradle build and APK replacement passed. The server runtime and live website were updated. The phone retains online mode but was left in the background, with this grader's GPU resources released.

## Implementation

- Mobile lifecycle: `src/App.tsx`, `src/lib/localLlm.ts`.
- Server: `products/services/knowledge-grader/KnowledgeGraderServer.java`, `KnowledgeGraderWorker.java`, `SessionLeases.java`.
- The HTTP daemon supervises one isolated worker. Only that worker loads the shared LiteRT engine. Engine calls remain serialized.
- The model, SDK 0.17.1, system rubric, JSON schema, sampling and output budget are unchanged.
- Server build: `node benchmarks/grader/build-server.mjs` copies the actual mobile engine and generates the policy.
- Private phone/test diagnostics stay in ignored `benchmarks/grader/.local`. Public aggregate: `benchmarks/grader/gpu-lifetime-results-2026-10-03.json`.

The previous service JAR and website bundle were backed up under `/srv/knowledge-grader/backups/` before deployment. Authentication keys and downloaded model files were preserved.
