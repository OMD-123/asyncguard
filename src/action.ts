#!/usr/bin/env node
import { runAction } from "./github/action.ts";

process.exitCode = await runAction(process.env, console.log);
