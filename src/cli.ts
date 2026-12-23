#!/usr/bin/env node
import { run } from "./scan/command.ts";

process.exitCode = await run(process.argv.slice(2), console.log, console.error);
