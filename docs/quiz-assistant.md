# Quiz assistant

Open **Assistant** from the app's bottom navigation.

- **Find quizzes** searches quiz text and category names in the selected scope and shows matching questions.
- **Review grammar** proposes corrections for two quizzes at a time. Use **Next** to review another batch.
- **Make changes** accepts requests to create, edit or remove quizzes. Select the destination category before asking for a new quiz.

Review the current and proposed text on each card. Use **Apply change**, **Approve removal** or **Discard**. If the underlying quiz changed since a proposal was drafted, generate a fresh proposal. Check generated facts and answers before approving.

The assistant follows the **AI Grader** mode in Settings. Online mode runs the existing model on the private grading server and sends the request and a small set of relevant quiz text. Offline mode uses the downloaded model on the device.

## Use ChatGPT or another MCP client

Each app installation stores its own quiz library. The MCP server reads an exported snapshot and produces proposals for that installation to review.

1. In **Assistant → External assistant**, choose **Export quiz text for MCP**. Save the JSON on the computer that will run MCP. The file includes questions, answers, explanations and category paths. Treat it as private.
2. From the repository with Node.js 22.18 or newer, run `npm ci`. Configure a local MCP client to launch the following command over stdio. Use absolute paths when the client launches from a different directory.

   ```powershell
   node scripts/quiz-mcp.mjs "C:\path\to\knowledge-quiz-library.json"
   ```

3. Ask the client to search the library or draft a change, and to save the complete proposal object as a JSON file. For multiple changes, ask it to combine the returned `changes` entries in one `{"version":1,"changes":[...]}` object.
4. Choose **Import proposed changes** in the app, review each card, and approve the changes you want. Export a fresh snapshot after changes to give the MCP client the latest library. Restart a stdio client after replacing its snapshot.

For ChatGPT, connect the stdio process through an OpenAI Platform secure MCP tunnel. In an eligible ChatGPT workspace, open **Plugins → Add custom MCP server** and select that tunnel. For accounts without custom MCP apps, an OpenAI API client can use the tunnel through the Responses API. See [ChatGPT connection and workspace requirements](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt) and [OpenAI's secure MCP tunnel setup](https://developers.openai.com/api/docs/guides/secure-mcp-tunnels).

For an API client that accepts a bearer token, the same server offers Streamable HTTP. Set a private random `QUIZ_MCP_TOKEN` of at least 32 characters in the server process environment and start the command above with `--http`. The endpoint is `http://127.0.0.1:3923/mcp` by default. To use it remotely, provide a private tunnel or an authenticated HTTPS deployment and configure the client to send the bearer token. See [OpenAI Responses API MCP authentication](https://developers.openai.com/api/docs/guides/tools-connectors-mcp).
