# Spaced Smart shuffle — 15 October 2026

Smart shuffle is the existing practice flow. There is no separate review mode and no AI generation of question formats.

## Selection and spacing

- Preserve the introductory quota: approximately 20% introductory questions (fewer than three actual first answers), with reviews filling the rest. Pool shortages fill from the other pool. Lifetime totals never require new quizzes to catch up to old ones.
- Within each pool, due or unscheduled questions precede early reviews. Weighted randomness considers recent mistakes, exposure, elapsed time and how overdue a review is. When too few questions are due, early reviews fill the requested size; **All** still includes every selected quiz once before any optional retries.
- A successful first review starts at one day. Further successful retrieval spaced by at least one day and 80% of the prior interval grows the interval: 2.5× for input, 1.6× for choices, rounded up and capped at 180 days. Early drilling does not extend the due date or earn additional spaced successes.
- Mistakes and revealed answers reset the interval and make the quiz due in ten minutes. Optional in-session retries do not earn spaced successes, clear the original lapse, or further increase lapse counts.
- These are transparent conservative defaults, not a calibrated forgetting model, a scientifically optimal sequence, or a measured long-term learning result.

## History and compatibility

Attempts now retain answer format, whether the reference was visible, first attempt versus retry, session ID and reference content. Existing `source` retains the grading method. A manual grade made after an inference error is assisted because the reference is displayed before the decision.

Formats have independent scheduling state. Reference changes start a fresh progression for that format. Legacy attempts keep their unknown format rather than inventing historical details. Existing lifetime counts and human corrections remain; retries and reveals do not increase coverage counts.

Review state is stored alongside history and included in the existing JSON backup/export/import. It survives the 10,000-attempt log cap. Each new attempt carries its previous review snapshot, allowing a human grade correction to replay the retained sequence from its actual baseline. Category moves and renames migrate schedules with existing history when the question is unchanged. Invalid or future timestamps do not create a schedule.

## Practice and feedback

- Optional **Retry mistakes later in this session**, enabled by default in shuffle. The choice persists across restarts.
- One retry per original quiz, after three intervening questions. At most `min(5, floor(original question count × 0.2))` retries per session. No padding or immediate repeats at the end. Very short sessions rely on later shuffles instead.
- First-attempt score and retry score are separate. Retries do not increase the daily completion counter or lifetime coverage total.
- Text and image answer options shuffle once per appearance, preserving their correct flags and original identities. Selection is locked after submission. Correct and selected incorrect choices have explicit labels and different colours.
- An optional explanation can be saved in the editor and appears after answering. No inference is required to select questions, schedule reviews, retry or display saved feedback.

## Verification

- 65 focused tests passed, including 10 new spacing/history/queue tests and existing grading, image, validation and storage regressions.
- Browser integration passed with the real React player at a 393 × 851 viewport: choice feedback, explanation, locked selection, delayed retry, first-attempt scoring, retry opt-out, image correction, assisted manual grading, grade override schedule updates and no runtime errors. Fixtures and grading transport are isolated from user data and actual inference.
- Feedback screenshot inspected: `benchmarks/grader/.local/shuffle-feedback.png` (ignored).
- TypeScript/Vite build passed. CategoryEditor retains eight pre-existing explicit-any lint errors; the changed player/library/editor files are checked separately.

The phone was not connected during this work; physical-device behaviour and long-term retention are not established by browser/unit checks.

Android Gradle `assembleDebug` succeeded. The APK embeds the verified `index-D682j-2y.js` bundle (SHA-256 `f6088f7dc8a03dd39c02b1c01dedd07301e8ee119e8cf4dab2f5c6c999e2b2a0`). The public website returns that same bundle; the previous site is backed up at `/srv/knowledge-grader/backups/web-before-spaced-shuffle-20261015.tar.gz`. No grader service or GPU configuration changed.

Once connected and authorised, install while retaining existing app data:

```powershell
& "D:\Softwares\Android\Sdk\platform-tools\adb.exe" -d install -r "D:\Projects\Code\KnowledgeRetentionWeb\android\app\build\outputs\apk\debug\app-debug.apk"
```
