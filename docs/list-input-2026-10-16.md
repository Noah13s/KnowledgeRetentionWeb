# List answer inputs — 16 October 2026

Input quizzes can display a numbered field for every expected element. Fields have neutral labels, no expected-answer placeholders, lowercase keyboard behaviour and per-element numeric/date input modes. All fields must be nonblank before submission. Enter advances to the next element and submits from the final field when complete. Fields lock after grading/reveal and reset for the next question or retry.

## Quiz editor

Under **Answer type: Input → Input layout**:

- **Automatic** (default for existing quizzes): detects multiline bullet/numbered lists. For questions that clearly ask for a list, it also recognises newline, semicolon or comma-separated elements. Parenthesised/quoted commas and decimal commas are preserved. Detection is conservative, not an AI classifier.
- **Single answer** overrides detection for prose, aliases or ambiguous punctuation.
- **List of elements** provides separate expected-element fields, with add/remove controls and inline validation for fewer than two items, blanks and exact duplicates. Meaningful case differences are preserved.

Explicit lists save `inputAnswerMode: "list"`, `inputAnswerItems: string[]` and a numbered `inputAnswer` text reference for compatibility with existing transports and backups. Other answer types ignore these fields.

## Grading and history

The response is assembled into one numbered list and submitted once to the existing selected grader. This does not add per-element inference or change the model/rubric. Existing list grading requires all requested items and permits any order. The user can still correct a verdict. This UI change does not establish a new model accuracy result.

Grading preparation, submission, manual fallback, overrides and review-reference snapshots all use the same effective reference. Explicit list element edits invalidate saved grades for the old reference. Existing automatically detected quizzes keep their original reference text, preserving compatibility with previous corrections. Each list response records one attempt and one first-answer coverage count, with normal retry/assistance semantics. The existing raw quiz JSON and history export/import preserve the new fields.

## Verification

- 71 focused tests passed, including detection, quoted/parenthesised separators, ordinary text/date/number preservation, layout overrides, list validation, single-attempt recording, correction expiry and backup round trips.
- Ten browser integration groups passed against actual React components with a mocked grader: prior shuffle/feedback behaviour plus list completeness, next-field keyboard navigation, one combined request, locked inputs, manual overrides, blank reset, answer reveal, legacy detection, single override and editor validation/save.
- The 393 × 851 list-entry screenshot was visually inspected (`benchmarks/grader/.local/list-input.png`, ignored).
- Targeted lint and TypeScript/Vite production build passed. No phone was detected by ADB; physical-device checks remain pending.
- Capacitor sync and Android Gradle `assembleDebug` passed. The APK and public website contain the same verified `index-BzTtC1aW.js` bundle (SHA-256 `fa9d3c0ef87d48ab54b1163d77fa4ffa4791b66e4bed432a18badd70c8133da4`). Prior website backup: `/srv/knowledge-grader/backups/web-before-list-input-20261016.tar.gz`.

Update without clearing app data:

```powershell
& "D:\Softwares\Android\Sdk\platform-tools\adb.exe" -d install -r "D:\Projects\Code\KnowledgeRetentionWeb\android\app\build\outputs\apk\debug\app-debug.apk"
```
