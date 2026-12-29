# Quiz assistant

Open **Assistant** from the app's bottom navigation and type a message. Ask a general question, look up a quiz by topic, request a grammar check, or describe quizzes you want to add, edit or remove. Name a category in your message when it matters. The assistant uses recent messages to interpret follow-up requests and reviews a few relevant quizzes per reply.

Review the current and proposed text on each card. Use **Apply change**, **Approve removal** or **Discard**. If the underlying quiz changed since a proposal was drafted, generate a fresh proposal. Check generated facts and answers before approving.

The assistant follows the **AI Grader** mode in Settings. Online mode runs the existing model on the private grading server and sends the request and a small set of relevant quiz text. Offline mode uses the downloaded model on the device.

## Use the live library in ChatGPT

Open **Knowledge Retention Quizzes** in ChatGPT and ask it to find a quiz or to preview an addition, edit or removal. Review the current and proposed text in the conversation, then choose **Apply change**. Changes apply directly to the shared library. A preview expires after 15 minutes. If the quiz was edited in the meantime, request a new preview.

The app syncs quiz and category files when **AI Grader** is set to **Online** and the private server key is configured. The **Assistant** tab shows the sync status and lets you compare and resolve conflicting versions. Edits made offline stay on the device until sync resumes. Imported images and learning history are stored on each device and can be restored using the Google Drive backup.

The app uses the authenticated `/api/library/sync` endpoint. Victus stores the database in `/var/lib/knowledge-quiz-library/library.sqlite`, managed by `deploy/knowledge-quiz-library.service`. The private MCP tunnel runs `scripts/shared-quiz-mcp.mjs` with the library credential and reaches the SQLite service over loopback. Keep the widget’s approval endpoints on loopback. To initialize an empty database from a verified Drive backup bundle, use `node scripts/shared-quiz-library.mjs <database> --seed <bundle>`.

## Use an exported snapshot with another MCP client

The standalone snapshot server reads an exported library and produces proposals for manual import.

1. In **Assistant → Import or export**, choose **Export quiz text for MCP**. Save the JSON on the computer that will run MCP. The file includes questions, answers, explanations and category paths. Treat it as private.
2. From the repository with Node.js 22.18 or newer, run `npm ci`. Configure a local MCP client to launch the following command over stdio. Use absolute paths when the client launches from a different directory.

   ```powershell
   node scripts/quiz-mcp.mjs "C:\path\to\knowledge-quiz-library.json"
   ```

3. Ask the client to search the library or draft a change, and to save the complete proposal object as a JSON file. For multiple changes, ask it to combine the returned `changes` entries in one `{"version":1,"changes":[...]}` object.
4. Choose **Import proposed changes** in the app, review each card, and approve the changes you want. Export a fresh snapshot after changes to give the MCP client the latest library. Restart a stdio client after replacing its snapshot.

For an API client that accepts a bearer token, the same server offers Streamable HTTP. Set a private random `QUIZ_MCP_TOKEN` of at least 32 characters in the server process environment and start the command above with `--http`. The endpoint is `http://127.0.0.1:3923/mcp` by default. To use it remotely, provide a private tunnel or an authenticated HTTPS deployment and configure the client to send the bearer token. See [OpenAI Responses API MCP authentication](https://developers.openai.com/api/docs/guides/tools-connectors-mcp).
