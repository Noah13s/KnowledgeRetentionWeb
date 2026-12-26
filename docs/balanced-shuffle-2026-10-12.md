# Balanced smart shuffle

Sorting strictly by lifetime answers made recently added quizzes dominate until their totals caught up with quizzes added much earlier. Lifetime counts remain useful progress statistics, but are no longer the primary ranking key.

## New behavior

- An introductory quiz has fewer than three actual answers; revealing an answer still does not increase that total.
- Standard batches of 5, 10, 15 and 20 reserve 20% of slots for introductory quizzes and 80% for reviews, when enough of both are available. If one pool is too small, the other fills the remaining slots. Quizzes are selected without replacement.
- Smaller batches use randomized fractional slots so one-question sessions can still introduce new material over time.
- Review ranking uses the last eight retained outcomes, time since the latest outcome, and exposure during the last 14 days. Mistakes and longer gaps raise priority; frequent recent practice lowers it. Lifetime totals of 3 and 500 produce equal weights when the retained evidence is otherwise equal.
- Introductory quizzes use the same exposure/recency weighting within their reserved pool, so a recently answered new quiz does not automatically outrank every unseen one.
- After the third actual answer, a quiz joins the review pool. Graduation does not claim mastery; its recent mistakes can still raise its review priority.
- **All** includes every selected quiz once. It cannot enforce a 20% composition when most selected quizzes are introductory. Without Smart shuffle, the existing order remains unchanged.

No new persistent data or migration is needed. Existing answer totals, attempts, corrections, category moves and backup files retain their behavior. Invalid or future attempt timestamps are ignored for ranking. If old detailed attempts were trimmed, lifetime counts still distinguish introductory quizzes from established ones.

This is a balanced weighted rotation, not a calibrated spaced-repetition scheduler. The 20% default and three-answer introductory period are product choices. The principle of limiting new material separately from reviews is described in the [Anki manual](https://docs.ankiweb.net/deck-options.html).

## Checks

Nine selection regression tests cover a 1,000-new/30-review import, standard batch quotas, equal ranking despite lifetime gaps, repeated recent exposure, recent mistakes, long gaps, recovery from old failures, one-question sessions, small pools, complete coverage, legacy history and invalid timestamps. Existing history tests verify that totals and corrections remain preserved.

All 44 focused regression tests passed, along with targeted library lint, TypeScript/Vite build, Capacitor sync and Android Gradle build. The APK embeds `index-_XlwO_Ti.js` and `index-ZqzOs2Td.css`. The live website returns HTTP 200 and its JavaScript matches the local build. Its previous version is backed up at `/srv/knowledge-grader/backups/web-before-balanced-shuffle-20261012.tar.gz`.

The phone was disconnected; APK installation and device checks are manual. Run in PowerShell once connected and authorized:

```powershell
& "D:\Softwares\Android\Sdk\platform-tools\adb.exe" -d install -r "D:\Projects\Code\KnowledgeRetentionWeb\android\app\build\outputs\apk\debug\app-debug.apk"
```
