# Category exclusions and sound effects

## Behavior

In Quizzes, use **Select**, select one or more categories, and choose **Deactivate**. The category and all its descendants are excluded from future parent additions and the current quiz queue. Deactivated cards remain browsable and show their status. Child cards indicate when their parent is deactivated. Quiz counts continue to show the total content of each category.

Select a deactivated category and choose **Reactivate** to make it eligible again. Use **Add quizzes** afterward. Independently deactivated descendants keep their own setting after a parent is reactivated. Exclusions apply even when a descendant is explicitly selected alongside its disabled ancestor.

The optional `disabled` flag is saved in `categories.json`, retained by normalization, and included in the existing Google Drive ZIP backup. Old categories default to active. Saving an activation change marks the backup as needing an update.

Sound effects are enabled by default. Correct, wrong, error, and quiz completion cues differ; buttons, navigation, card selection, long presses, and dropdown/checkbox interactions use a short soft click. Settings contains persistent enable/disable and volume controls with correct/wrong previews. These settings use `knowledgeRetention.sounds.v1` in localStorage and device media volume.

Sounds are synthesized with Web Audio and require no downloads or server requests. Oscillators disconnect when finished, the audio context suspends while idle, and backgrounding the app stops outstanding sounds and suspends audio. Grading can continue to display visual feedback when sound is disabled or unavailable.

## Verification and delivery

- Twenty focused selection, sound, grading, lifecycle, and history tests passed.
- Ten checks passed on the connected OnePlus 8T: parent exclusions, immediate queue removal, reactivation, reload persistence, correct/wrong/completion audio scheduling in a running phone audio context, mute, background suspension, and isolated test writes.
- Phone checks used an in-memory native filesystem fixture and isolated test history/preferences. Real quiz files and learning history were not modified by the test cases. No model grading benchmark was resumed.
- Phone screenshots were inspected. The selection toolbar wraps within the 360 CSS-pixel viewport and shows actual Deactivate/Reactivate labels. Existing mobile CSS that substituted “Remove” for every secondary button was removed.
- The reported delete alignment issue was fixed by removing toolbar text padding from icon buttons and making them 36 by 36 pixels. Phone measurements show zero horizontal and vertical center offset for Delete, Rename and Set image, with no horizontal page overflow.
- TypeScript/Vite, Capacitor sync, Android Gradle, APK replacement, and live website deployment passed. The final public bundle is `index-BBB_HHk0.js` and stylesheet `index-Flpenlf2.css`.
- Targeted lint has no new errors. CategoryEditor retains eight pre-existing explicit-any errors; QuizPlayer retains its existing hook dependency warning. The full lint suite was not used as a gate.

The website before this change was backed up at `/srv/knowledge-grader/backups/web-before-category-sounds-20261003.tar.gz`. The grader service, model and GPU session protocol were not changed. Private screenshots, UI state and check results remain in ignored `benchmarks/grader/.local`.

## Relevant files

- `src/lib/categorySelection.ts`, `src/pages/main/CategoryEditor.tsx`, and category/GridList styles.
- `src/lib/sounds.ts`, `src/App.tsx`, `src/pages/main/QuizPlayer.tsx`, and `src/pages/main/AiSettingsPage.tsx`.
- `benchmarks/grader/category-selection.test.mjs`, `sounds.test.mjs`, and `check-category-sounds-phone.mjs`.
