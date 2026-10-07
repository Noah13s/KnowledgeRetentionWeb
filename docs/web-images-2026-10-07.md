# Quiz web images

## Setup

For **Question + Image**, choose either **Saved image · swipe for other photos** or **Random web photo each time**. Enter the subject in **Web image search** and use **Preview**. Searches are explicit while editing; typing does not send requests. Searches use Wikimedia Commons, require internet access, and do not use the private grading server or change online/offline grading.

In random mode, select suitable preview cards to create a reviewed photo set. Only that set is used for random selection and swiping. If no cards are selected, the player uses current search results (cached for 30 minutes in the app session). A reviewed set survives saves, category moves and JSON backup because it is stored in the quiz. Review is recommended: search results can include views from a monument, replicas, diagrams, repeated views of one object, or unrelated subjects. URL deduplication does not detect near-duplicate photographs.

Choose a library image as an optional fallback for a failed web search/image request. Selecting a web result as the saved image or fallback stores its URL, which still requires internet; it does not download a permanent offline copy. Each image answer has its own optional query. Legacy question queries apply to the question image, never to every distractor.

## Player behavior

- Search starts when the image slot mounts, rather than on the first swipe.
- Two next photos and the previous photo are prefetched and decoded. Search requests thumbnails fitting 1280 × 1280, including portrait photos; Commons may round up to a pregenerated thumbnail size. A bounded 12-image cache retains image objects; query caching shares requests and is bounded to 16 entries.
- Navigation keeps the current photo visible until the next one is decoded. Failed images are skipped with bounded retries. Cancelled searches and previous questions cannot replace the active question's image.
- Horizontal swipes, arrows, keyboard arrows and a shuffle control browse photos. Vertical scrolling stays available. Swiping a choice does not select it; tapping or pressing Enter/Space does.
- A random starting photo avoids the previous starting photo for that query when multiple candidates exist. This is session history, not a permanent no-repeat guarantee.
- Search terms, filenames, artist/source links and license details stay hidden until feedback; neutral alt text prevents filenames from exposing the answer. Source details are shown after answering/revealing. A random question without a usable photo cannot be confirmed.
- Search/network failures show retry feedback and use the saved fallback when available. Reviewed sets contain URLs and still need internet to load their photos. Image availability does not affect the offline LLM grader.

## Provider evaluation

Live Commons API checks on 2026-10-07 returned 24 supported bitmap results each for Eiffel Tower, Labrador retriever, Golden retriever, red panda, microscope and USB-C cable; hammer returned 23. Berger allemand returned 24, including an unrelated person. Hammer included museum object variations and a painting; microscope included a laboratory portrait. Coverage supports multiple swipeable images, but this is a small qualitative spot check, not evidence of universally better relevance than a broad web search. Commons was chosen for its documented anonymous cross-origin API and reusable images with source/license metadata, rather than undocumented HTML scraping.

References: [Commons API](https://commons.wikimedia.org/wiki/Commons:API/MediaWiki), [MediaWiki cross-site requests](https://www.mediawiki.org/wiki/API:Cross-site_requests).

## Verification and delivery

- 35 focused tests passed, including relevance-order parsing, MIME and URL filtering, URL deduplication, random selection, swipe direction, isolated cancellation, retryable query errors, decoded cache reuse, existing storage/history and grading lifecycle tests.
- Targeted ESLint has no errors. QuizPlayer retains its existing grader preparation dependency warning.
- Browser checks at 360 × 800 verified real image searches, selecting/reopening a reviewed set, random starts, decoded next-photo navigation, pointer swipes, generic alt text, source details only after feedback, independent answer queries, and swiping a choice without selecting it. No horizontal overflow was observed. Fixtures use public example questions in an isolated browser preview.
- Phone installation and real touch/device checks remain manual because the phone is disconnected.
- TypeScript/Vite build, Capacitor sync and Android Gradle build passed. The generated APK was checked for the current embedded bundle and stylesheet. The live site returns HTTP 200 with `index-DmALlTa7.js` and `index-CkSVy54v.css`; the deployed JavaScript matches the local build. The previous site is backed up at `/srv/knowledge-grader/backups/web-before-images-20261007.tar.gz`.

Install after connecting and authorizing the phone, in PowerShell:

```powershell
& "D:\Softwares\Android\Sdk\platform-tools\adb.exe" -d install -r "D:\Projects\Code\KnowledgeRetentionWeb\android\app\build\outputs\apk\debug\app-debug.apk"
```

`-r` updates the installed app while keeping its data.
