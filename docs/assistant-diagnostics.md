# Assistant diagnostics for development

The diagnostic log is opt-in. It records the assistant request, model and runtime, elapsed time, reply or failure, and proposal decisions. A trace ID joins the entries for one request. Imported proposals also get a trace ID. Request and reply excerpts may include quiz text. The recorder redacts the configured server key and common credential formats.

Logs stay on the device or in the development browser profile. Two rotating JSON Lines segments keep the latest activity within a combined 256 KiB UTF-8 limit. They survive app restarts.

## Debug Android build

Connect the device with USB debugging enabled. The app package must allow `run-as`.

```powershell
adb shell run-as com.knowledgeretention.app mkdir -p files/dev-diagnostics
adb shell run-as com.knowledgeretention.app touch files/dev-diagnostics/assistant.enabled
```

Reproduce the issue. Read the older segment first if it exists. Save the output in a private location when sharing it for debugging.

```powershell
adb exec-out run-as com.knowledgeretention.app cat files/dev-diagnostics/assistant.previous.jsonl
adb exec-out run-as com.knowledgeretention.app cat files/dev-diagnostics/assistant.jsonl
```

Stop collection by removing the marker.

```powershell
adb shell run-as com.knowledgeretention.app rm files/dev-diagnostics/assistant.enabled
```

## Local web development

Set `VITE_ASSISTANT_DIAGNOSTICS=1` when starting the Vite development server. Read `knowledgeRetention.dev.assistant.previous.jsonl` and `knowledgeRetention.dev.assistant.jsonl` in the browser's local storage inspector. Stop collection by unsetting the variable and restarting Vite.
