// A test-only preload (`node --import <this file> <bin>`): writes the process id to `OKFIT_TEST_HANG_PID`, then stops the
// process before the bin loads. A stopped process, like one blocked in an `open`, ends on nothing but SIGKILL.
import { writeFileSync } from "node:fs";

writeFileSync(process.env.OKFIT_TEST_HANG_PID, String(process.pid));
process.kill(process.pid, "SIGSTOP");
