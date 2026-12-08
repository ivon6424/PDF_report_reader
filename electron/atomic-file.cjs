const fs = require('node:fs/promises');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
// Windows virus scanners/indexers can briefly hold the destination open.
// Retry the atomic replace; never delete the last good file as a workaround.
async function renameWithRetry(source, destination, operations = fs, wait = sleep) {
  for (let attempt = 0; ; attempt++) {
    try { return await operations.rename(source, destination); }
    catch (error) {
      if (!['EPERM', 'EACCES', 'EBUSY'].includes(error.code) || attempt === 5) throw error;
      await wait(40 * 2 ** attempt);
    }
  }
}
module.exports = { renameWithRetry };
