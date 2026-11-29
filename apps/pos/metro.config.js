const path = require('node:path');
const { getDefaultConfig, mergeConfig } = require('@react-native/metro-config');

// The app lives in a workspace and imports the shared packages (packages/pricing,
// packages/error-codes) that the backend imports too. Metro, the bundler, only looks inside
// the app's own folder unless told otherwise.
const workspaceRoot = path.resolve(__dirname, '../..');

/** @type {import('@react-native/metro-config').MetroConfig} */
const config = {
  // also watch the shared packages, and pnpm's store of real files behind the symlinks
  watchFolders: [workspaceRoot],
  resolver: {
    nodeModulesPaths: [path.resolve(__dirname, 'node_modules'), path.resolve(workspaceRoot, 'node_modules')],
  },
};

module.exports = mergeConfig(getDefaultConfig(__dirname), config);
