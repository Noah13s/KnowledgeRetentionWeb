import fs from 'node:fs/promises';
import { spawn } from 'node:child_process';
const root = 'benchmarks/grader/.local/litert-host';
await fs.mkdir(`${root}/src/main/java`, { recursive: true });
await fs.copyFile('benchmarks/grader/GraderLiteRtHost.java', `${root}/src/main/java/GraderLiteRtHost.java`);
await fs.mkdir(`${root}/src/main/java/com/knowledgeretention/app`, { recursive: true });
await fs.copyFile('android/app/src/main/java/com/knowledgeretention/app/OfflineGraderEngine.java', `${root}/src/main/java/com/knowledgeretention/app/OfflineGraderEngine.java`);
await fs.writeFile(`${root}/settings.gradle`, "rootProject.name = 'grader-litert-host'\n");
await fs.writeFile(`${root}/build.gradle`, `plugins { id 'application' }
repositories { google(); mavenCentral() }
dependencies { implementation 'com.google.ai.edge.litertlm:litertlm-jvm:0.17.1' }
application { mainClass = 'GraderLiteRtHost' }
java { sourceCompatibility = JavaVersion.VERSION_21; targetCompatibility = JavaVersion.VERSION_21 }
`);
const child = spawn('cmd.exe', ['/d', '/c', 'android\\gradlew.bat', '-p', root, 'installDist', '--quiet'], { stdio: 'inherit', windowsHide: true });
process.exitCode = await new Promise(resolve => child.once('exit', resolve));
