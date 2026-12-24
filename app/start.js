'use strict';
// Electron answers an error in main.js with a message box and waits. Ending at once instead lets bin/passdeck
// put the version before an update back. The error is in last-run.log, or failed-update.log after an update.
try { require('./main'); } catch (error) { console.error(error); process.exit(1); }
