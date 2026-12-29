# Knowledge Retention

A Capacitor-enabled React application for managing quiz categories, image libraries, and online or on-device AI grading.

## Overview

This project is built with:
- React 19 + TypeScript
- Vite 8
- Capacitor 8 for native Android integration
- LiteRT-LM for offline Gemma model inference
- llama-cpp-capacitor for custom GGUF models
- @capacitor/filesystem for managing external storage
- @capgo/capacitor-social-login for Google Drive backup/import

The app includes:
- AI Grader: select private-server grading online or local model inference offline. Both use the selected Gemma 4 E4B model.
- [Quiz assistant](docs/quiz-assistant.md) searches the library, reviews grammar and previews changes. The private ChatGPT connector can apply approved changes to the shared library.
- Image Library: browse external image folders, import photos, create folders, rename/delete assets, and export/import data.
- Web images: preview Wikimedia Commons results in the quiz editor, choose a reviewed random photo set, and swipe through preloaded views while answering. Image choices have their own queries.
- Category Editor: organize quiz categories and quizzes in external storage for offline learning.
- Category exclusions: select categories and deactivate them to keep their entire branches out of parent selections. Reactivate them when needed.
- Smart shuffle: mix about 20% introductory quizzes with 80% reviews, prioritise due reviews, and lengthen review gaps after spaced successes. Eligible mistakes return automatically, with a separate retry score. New quizzes never need to catch up to older lifetime totals.
- Choice feedback: shuffled text/image options, clearly labelled correct and incorrect choices, and optional saved explanations. Learning history distinguishes formats, retries and revealed answers.
- List answers: one numbered entry per expected element, conservative automatic detection of existing lists, and an explicit list/single layout in the quiz editor. Lists are submitted together in one grading call.
- Quiz moves: change a quiz’s category in the editor with a searchable hierarchy and full breadcrumb path. Saving moves the stored quiz and preserves its learning history.
- Quiz validation: required questions and answers, complete and distinct choices, exactly one correct option, and valid image configuration, with inline feedback before saving.
- Sound effects: correct/wrong feedback, quiz completion, taps and selections, with persistent mute and volume controls in Settings. Sounds work offline.
- Quiz reminders: native daily notifications return until a quiz is completed, followed by one optional extra-quiz prompt.

## Getting Started

[Download the latest Android APK](https://github.com/Noah13s/KnowledgeRetentionWeb/releases/latest/download/KnowledgeRetention-debug.apk)

The APK is a debug build for ARM64 phones. GitHub Releases uses the same signing certificate as the original local Android builds, so Android can install it as an in-place update. Builds from December 26–27, 2026 published before signing was fixed used individual runner keys.

The publishing workflow reads the base64-encoded keystore from the repository's `ANDROID_DEBUG_KEYSTORE_BASE64` Actions secret and verifies the certificate before releasing an APK. Keep a private backup of the keystore.

### Prerequisites

- Node.js 18+ (Node 20 recommended)
- npm
- Android SDK if building for Android

### Install dependencies

```bash
npm install
```

### Run the app in development

```bash
npm run dev
```

Then open the local URL shown in your terminal.

### Build for production

```bash
npm run build
```

### Sync Capacitor and run on Android

```bash
npx cap sync
npx cap run android
```

## Project Structure

- `src/App.tsx` - application routing and bottom navigation
- `src/pages/main/AiSettingsPage.tsx` - local model download, load/unload, and grading UI
- `src/pages/main/ImageLibrary.tsx` - external image browsing, import, and Google Drive backup
- `src/pages/main/CategoryEditor.tsx` - category and quiz management UI
- `src/lib/localLlm.ts` - persistent grading modes, authenticated server requests, model downloads, and serialized native inference
- `android/app/src/main/java/com/knowledgeretention/app/OfflineGraderEngine.java` - offline LiteRT-LM adapter, also used in the desktop SDK benchmark
- `docs/grader-investigation-2026-10-01.md` - grading investigation, model comparisons, and benchmark limitations
- `docs/grader-speed-2026-10-01.md` - OnePlus GPU/CPU measurements and background grading preparation
- `docs/grading-modes-2026-10-03.md` - online/offline setup, server deployment, measured response times, and phone verification
- `docs/gpu-lifetime-2026-10-03.md` - foreground sessions, GPU release, and shared server verification
- `docs/assistant-diagnostics.md` - bounded developer traces for assistant requests and proposal decisions
- `docs/category-exclusions-sounds-2026-10-03.md` - category activation, sound controls, phone checks, and deployment
- `docs/quiz-moves-2026-10-06.md` - quiz moves, destination safeguards, editor checks, and APK installation
- `docs/web-images-2026-10-07.md` - photo search, reviewed random images, preloading, provider limitations and APK installation
- `docs/quiz-validation-2026-10-12.md` - creation/editing validation, storage safeguards and connected-phone checks
- `docs/spaced-shuffle-2026-10-15.md` - spaced selection, attempt context, bounded retries, feedback and compatibility
- `docs/list-input-2026-10-16.md` - list entry UI, editor configuration, validation and compatibility
- `capacitor.config.ts` - Capacitor application configuration

## Notes

- Select the grading mode in Settings. Offline mode requires a downloaded device model; online mode requires your private server access key. The key is provisioned on the connected phone and is never bundled into the APK or website.
- In **Images → Data & backup**, **Back up now** saves an incremental snapshot to Google Drive. The first run uploads the library. Later runs check file contents and upload new or changed files. An interrupted run can reuse completed uploads.
- **Restore backup** verifies a snapshot before replacing matching files and learning history. Other local files are kept. If no incremental snapshot exists, the app can restore the previous ZIP backup.
- External files are stored using Capacitor's `Filesystem` API under the device's external storage directory.

## Useful commands

```bash
npm run dev
npm run build
npx cap sync
npx cap run android
```

## License

## License

This repository currently has no license file. Add one if you want to publish or share this project more broadly. Recommended: add an OSI-approved license such as MIT or Apache-2.0.

## Contributing

Contributions are welcome — please follow these steps to contribute:

1. Fork the repository and create a branch named `feature/your-feature`.
2. Install dependencies: `npm install`.
3. Run the development server: `npm run dev` and verify your changes.
4. Open a pull request with a clear description of the problem and the changes made.

Please follow existing code style and add tests for significant changes when possible.

## Author & Contact

- Author: Noah (Noah13s)
- Repository: https://github.com/Noah13s/KnowledgeRetentionWeb
