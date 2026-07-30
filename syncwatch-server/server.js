const { loadConfig } = require("./lib/config");
const { createRuntime } = require("./lib/runtime");

if (require.main === module) {
  const config = loadConfig();
  const { server } = createRuntime(config);
  server.listen(config.port, () => {
    console.log(`SyncWatch server running on port ${config.port}`);
  });
}
