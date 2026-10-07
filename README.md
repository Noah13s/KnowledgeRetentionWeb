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
- Image Library: browse external image folders, import photos, create folders, rename/delete assets, and export/import data.
- Web images: preview Wikimedia Commons results in the quiz editor, choose a reviewed random photo set, and swipe through preloaded views while answering. Image choices have their own queries.
- Category Editor: organize quiz categories and quizzes in external storage for offline learning.
- Category exclusions: select categories and deactivate them to keep their entire branches out of parent selections. Reactivate them when needed.
- Quiz moves: change a quiz’s category in the editor with a searchable hierarchy and full breadcrumb path. Saving moves the stored quiz and preserves its learning history.
- Sound effects: correct/wrong feedback, quiz completion, taps and selections, with persistent mute and volume controls in Settings. Sounds work offline.
- Quiz reminders: native daily notifications return until a quiz is completed, followed by one optional extra-quiz prompt.

## Getting Started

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
- `docs/category-exclusions-sounds-2026-10-03.md` - category activation, sound controls, phone checks, and deployment
- `docs/quiz-moves-2026-10-06.md` - quiz moves, destination safeguards, editor checks, and APK installation
- `docs/web-images-2026-10-07.md` - photo search, reviewed random images, preloading, provider limitations and APK installation
- `capacitor.config.ts` - Capacitor application configuration

## Notes

- Select the grading mode in Settings. Offline mode requires a downloaded device model; online mode requires your private server access key. The key is provisioned on the connected phone and is never bundled into the APK or website.
- Google Drive backup requires signing in with the configured Google OAuth client.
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
