# Quiz creation and editing validation

Create, Save and Save & move now validate the active quiz configuration before invoking storage. Invalid submissions stay in the editor and show a linked summary plus messages beside affected fields. The first invalid field receives focus; summary links scroll to the relevant control. Messages update as the draft is corrected or its question/answer type changes. Native alert dialogs are no longer used for the name check.

## Rules

- A name and nonblank question are required. Names cannot contain path separators or control characters, be `.` / `..`, or exceed the underlying filename byte limit. Ordinary punctuation, accents and case remain valid.
- Input quizzes require a nonblank reference answer. Words, numeric strings such as `0`, symbols and commands remain supported.
- Choice quizzes need at least two options and exactly one correct option. Removing the selected correct option requires choosing another before saving.
- Text choices must be nonblank and distinct after whitespace and Unicode normalization. Case is preserved so meaningful differences such as `hostname -I` and `hostname -i` remain valid.
- Image choices need a saved image or their own query; labels are optional. Reusing the same image source or the same normalized query for multiple choices is rejected.
- Question images need a saved source, query or reviewed pool. Random mode needs a query or reviewed pool; a fallback alone does not configure random photos. Active queries must fit the search API's 200-character limit. Unsupported question/answer/image modes and malformed or unsafe image sources produce errors.
- Hidden inactive fields do not block another question or answer type. Validation is structural: it does not call the LLM, check remote image availability, or attempt to prove that the author's reference answer is factually correct.

The storage helper repeats validation before checking destinations or writing anything. Existing collision detection and rollback remain in place. A duplicate name/file error appears at the name field as well as in the save feedback, and moves focus back to the name. Changing input clears stale save feedback. Valid saves trim outer whitespace in names, questions, reference answers, option text and queries.

## Verification

- 55 focused tests passed, including 10 validation cases and a storage test confirming that an incomplete quiz makes no existence check or write. Existing collision, rollback, history, selection, sound and grading tests remain green.
- Targeted lint, TypeScript/Vite build, Capacitor sync and Android Gradle build passed.
- The debug APK was installed with `adb install -r` on the connected OnePlus 8T and launched successfully. It contains `index-Cb8lDXkR.js` and `index-CD9kYT4u.css`.
- Fifteen device checks verified initial errors and focus, summary navigation, no horizontal overflow, required reference/image/query fields, correct-choice and duplicate checks, immediate error clearing, repair after removing a correct option, a valid single save, collision protection, and restoration of original state.
- Device fixtures intercept the live Filesystem bridge after initialization, keep writes in memory, and shadow local storage. They do not create test quizzes in the user's files or run grading inference. Reloading restores the original page; protected history, backup, model and sound settings were verified unchanged. Private screenshots and reports stay under ignored `benchmarks/grader/.local`.
- The live site was updated and its JavaScript verified against the local build. The prior static site is backed up at `/srv/knowledge-grader/backups/web-before-quiz-validation-20261012.tar.gz`.
