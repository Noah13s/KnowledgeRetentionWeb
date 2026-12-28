# Assistant diagnostics for development

The app records assistant diagnostics automatically in the background. Each trace records the request, model and runtime, elapsed time, reply or failure, and proposal decisions. A trace ID joins the entries for one request. Imported proposals also get a trace ID. Request and reply excerpts may include quiz text. The recorder redacts the configured server key and common credential formats.

Logs stay on the device or in the current browser profile. Two rotating JSON Lines segments keep the latest activity within a combined 256 KiB UTF-8 limit. They survive app restarts.

## Debug Android build

Reproduce the issue, then connect the device with USB debugging enabled. The app package must allow `run-as`. Read the older segment first if it exists. Save the output in a private location when sharing it for debugging.

```powershell
adb exec-out run-as com.knowledgeretention.app cat files/dev-diagnostics/assistant.previous.jsonl
adb exec-out run-as com.knowledgeretention.app cat files/dev-diagnostics/assistant.jsonl
```

## Browser

Open the app's origin in the browser's local storage inspector. Read `knowledgeRetention.dev.assistant.previous.jsonl` and `knowledgeRetention.dev.assistant.jsonl`.
