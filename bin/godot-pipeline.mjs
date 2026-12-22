#!/usr/bin/env node
import { cli, errorResult } from '../lib/commands.mjs';
try {
  const result=await cli(process.argv.slice(2));
  console.log(JSON.stringify({ok:true,...result}));
} catch(err) {
  console.log(JSON.stringify(errorResult(err)));
  process.exitCode=err.errorCode==='INVALID_ARGUMENT'?2:6;
}
