'use strict';

const MCP_APPS_PARTITION = 'persist:scodex-mcp-apps';

function createMcpAppData(sessionApi) {
  const appSession = sessionApi.fromPartition(MCP_APPS_PARTITION);
  let clearing;

  return {
    session: appSession,
    clear: () => {
      if (clearing) return clearing;
      clearing = (async () => {
        await appSession.clearStorageData();
        await appSession.clearCache();
        return { cleared: true };
      })();
      return clearing.finally(() => { clearing = null; });
    },
  };
}

module.exports = { MCP_APPS_PARTITION, createMcpAppData };
