// Stop the gateway and the stand-in, and check that both ports are free again.
//   npm run down

import { UserError, runMain, stopService, sym } from "./_lib.mjs";

async function main() {
  if (process.argv.includes("--help") || process.argv.includes("-h")) {
    console.log("Stop the gateway and the stand-in.\n\nUsage: npm run down");
    return;
  }
  const problems = [];
  for (const which of ["gateway", "sim"]) {
    const result = await stopService(which);
    if (!result.freed) {
      problems.push(`${result.label} port ${result.port} is still in use. ${result.detail}`);
      console.log(`${sym.bad} ${result.label}: port ${result.port} is still in use.`);
    } else {
      console.log(`${sym.ok} ${result.label} ${result.was === "stopped" ? "stopped" : "was not running"}. Port ${result.port} is free.`);
    }
  }
  if (problems.length > 0) {
    throw new UserError("Some ports could not be freed.", problems.join("\n"));
  }
}

runMain(main);
