#!/usr/bin/env node
import { main } from "./index.ts";

process.exitCode = await main(process.argv.slice(2), process.env, { out: (l) => console.log(l), err: (l) => console.error(l) });
