import fs from 'node:fs/promises';
import ts from 'typescript';
const compile = source => ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 } }).outputText;
const url = source => 'data:text/javascript;base64,' + Buffer.from(compile(source)).toString('base64');
export const reviewUrl = url(await fs.readFile('src/lib/quizReview.ts', 'utf8'));
export const review = await import(reviewUrl);
const inputUrl = url(await fs.readFile('src/lib/answerInput.ts', 'utf8'));
export const answerInput = await import(inputUrl);
let source = await fs.readFile('src/lib/quizStats.ts', 'utf8');
source = source.replace("import { markBackupNeeded } from './backupStatus';", 'const markBackupNeeded = () => {};')
    .replace("from './quizReview';", `from '${reviewUrl}';`)
    .replace("from './answerInput';", `from '${inputUrl}';`);
export const history = await import(url(source));
