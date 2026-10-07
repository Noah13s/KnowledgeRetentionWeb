import fs from 'node:fs/promises';
import { spawn } from 'node:child_process';

// Windows x64 validation of the vendored engine. Requires VS2022 C++ tools and
// an AVX2 CPU. This deliberately does not substitute a newer llama.cpp release.
const cmake = process.argv[2] ?? `${process.env.ANDROID_HOME}/cmake/3.22.1/bin/cmake.exe`;
const directory = 'benchmarks/grader/.local/native-host';
await fs.mkdir(directory, { recursive: true });
await fs.writeFile(`${directory}/CMakeLists.txt`, 'cmake_minimum_required(VERSION 3.22)\nproject(grader_native_host LANGUAGES C CXX)\ninclude("../../native-host.cmake")\n');
async function run(args) {
  const child = spawn(cmake, args, { stdio: 'inherit', windowsHide: true });
  await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', code => code === 0 ? resolve() : reject(new Error(`CMake exit ${code}`)));
  });
}
await run(['-S', directory, '-B', `${directory}/build`, '-G', 'Visual Studio 17 2022', '-A', 'x64']);
await run(['--build', `${directory}/build`, '--config', 'Release', '--parallel', '4']);
