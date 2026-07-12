module.exports = {
  uiPort: process.env.PORT || 1880,
  flowFile: "flows.json",
  credentialSecret: "bicing-lambda-local-secret",
  flowFilePretty: true,
  functionExternalModules: true,
  functionTimeout: 30,
  httpAdminRoot: "/red",
  httpNodeRoot: "/",
  dashboard: {
    path: "ui"
  },
  contextStorage: {
    default: {
      module: "localfilesystem"
    }
  },
  logging: {
    console: {
      level: "info",
      metrics: false,
      audit: false
    }
  },
  editorTheme: {
    projects: {
      enabled: false
    }
  }
};
