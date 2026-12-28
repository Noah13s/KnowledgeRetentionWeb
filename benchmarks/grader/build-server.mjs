import fs from 'node:fs/promises';
import path from 'node:path';
import ts from 'typescript';
import { spawn } from 'node:child_process';
const products = process.argv[2] ?? 'D:/Projects/Code/products';
const root = 'benchmarks/grader/.local/server';
await fs.mkdir(`${root}/src/main/java/com/knowledgeretention/app`, { recursive: true });
await fs.copyFile(`${products}/services/knowledge-grader/KnowledgeGraderServer.java`, `${root}/src/main/java/KnowledgeGraderServer.java`);
for (const name of ['KnowledgeGraderWorker', 'SessionLeases']) {
  await fs.copyFile(`${products}/services/knowledge-grader/${name}.java`, `${root}/src/main/java/${name}.java`);
}
await fs.copyFile('android/app/src/main/java/com/knowledgeretention/app/OfflineGraderEngine.java', `${root}/src/main/java/com/knowledgeretention/app/OfflineGraderEngine.java`);
await fs.writeFile(`${root}/settings.gradle`, "rootProject.name = 'knowledge-grader'\n");
await fs.writeFile(`${root}/build.gradle`, `plugins { id 'application' }
repositories { google(); mavenCentral() }
dependencies { implementation 'com.google.ai.edge.litertlm:litertlm-jvm:0.17.1' }
application { mainClass = 'KnowledgeGraderServer' }
java { sourceCompatibility = JavaVersion.VERSION_21; targetCompatibility = JavaVersion.VERSION_21 }
`);
const compiled = ts.transpileModule(await fs.readFile('src/lib/grader.ts', 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 } }).outputText;
const policy = await import('data:text/javascript;base64,' + Buffer.from(compiled).toString('base64'));
const assistantCode = ts.transpileModule(await fs.readFile('src/lib/assistantPolicy.ts', 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 } }).outputText;
const assistant = await import('data:text/javascript;base64,' + Buffer.from(assistantCode).toString('base64'));
await fs.writeFile(`${root}/policy.json`, JSON.stringify({
  system: policy.GRADER_SYSTEM_PROMPT, schema: policy.GRADER_JSON_SCHEMA,
  assistantSystem: assistant.ASSISTANT_LEGACY_SYSTEM, assistantChatSystem: assistant.ASSISTANT_SYSTEM,
  assistantBudget: assistant.ASSISTANT_TOKEN_BUDGET,
}, null, 2) + '\n');
const child = spawn('cmd.exe', ['/d', '/c', 'android\\gradlew.bat', '-p', root, 'installDist', '--quiet'], { stdio: 'inherit', windowsHide: true });
const code = await new Promise(resolve => child.once('exit', resolve));
if (code) process.exit(code);
console.log(path.resolve(`${root}/build/install/knowledge-grader`));
