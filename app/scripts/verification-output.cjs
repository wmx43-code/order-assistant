// The terminal may close either pipe while the test window is still running.
function handleOutputErrors(onError) {
  for (const stream of [process.stdout, process.stderr]) stream.on('error', onError);
}

function protectDriverOutput() {
  // Let the Node driver finish its checks and close its Electron child in finally.
  handleOutputErrors(error => { if (error.code !== 'EPIPE') throw error; });
}

async function runElectronCheck(app, check) {
  let status = 0;
  // Finish pending IPC before disposing its window, even if the log reader is gone.
  handleOutputErrors(error => { if (error.code !== 'EPIPE') status = 1; });
  try {
    const checkStatus = await check();
    status ||= checkStatus ?? 0;
  } catch (error) {
    if (error?.code !== 'EPIPE') {
      status = 1;
      try {
        console.error(error?.message ?? error);
      } catch {
        // A synchronous diagnostic write can fail too. Keep the original failure status.
      }
    }
  } finally {
    app.exit(status);
  }
}

module.exports = { protectDriverOutput, runElectronCheck };
