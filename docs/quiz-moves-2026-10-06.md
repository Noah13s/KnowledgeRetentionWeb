# Quiz moves and category display

Edit a quiz, choose **Change category**, search or select a category, then use **Save & move**. Until saved, changing the destination affects only the editor draft. The category panel appears at the top, displays the complete breadcrumb, and highlights the final category. Pending moves show the original category as well. Nested categories with the same name can be distinguished by their ancestor paths.

Deactivated categories remain valid storage destinations; the editor explains that their quizzes are excluded from quiz selection. Previously unassigned quizzes retain their root location until a category is chosen. Assigned quizzes are offered actual categories as destinations.

Moves save both the destination category ID and its canonical path. The new file is written before old copies are removed, neighboring quizzes in legacy arrays are retained, and destination name/file collisions are rejected. Failed writes/removals attempt to restore the original files and remove a newly created destination. Recovery failures are reported with the affected paths. Quiz-file caches refresh around saves so later edits and moves use current contents.

When the question is unchanged, attempts, lifetime answer counts and saved grading corrections follow the quiz into its new category. Rewritten questions do not inherit old corrections. The existing backup-needed flag updates after saving.

## Verification

- Thirty focused category, storage, history, sound, grading and lifecycle tests passed.
- Targeted lint for the new helpers, history library and quiz editor passed.
- Browser checks with isolated local test files verified searchable nested destinations, saving an actual move, removing the source file, reopening with the new category, and collision errors without overwriting another quiz. Fixtures were removed after the checks.
- The editor was inspected at 360 by 800 CSS pixels, with a three-level breadcrumb and no horizontal page overflow. This was browser verification; the phone was disconnected.
- TypeScript/Vite, Capacitor sync and Android Gradle builds passed. The APK is at `android/app/build/outputs/apk/debug/app-debug.apk`.
- The live website was deployed and verified with HTTP 200, bundle `index-jwNRsCPf.js` and stylesheet `index-Rgx7LIty.css`. The previous site is backed up at `/srv/knowledge-grader/backups/web-before-quiz-move-20261006.tar.gz`.

## Install the APK after connecting the phone

Run in PowerShell:

```powershell
& "D:\Softwares\Android\Sdk\platform-tools\adb.exe" -d install -r "D:\Projects\Code\KnowledgeRetentionWeb\android\app\build\outputs\apk\debug\app-debug.apk"
```

`-d` selects the connected USB Android device; `-r` updates the existing app while retaining its data. USB debugging must be enabled and the computer authorized on the phone. The build was completed without installing or testing on a connected phone.
