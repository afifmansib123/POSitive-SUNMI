import pkg from '../package.json';

// REL-03: the app carries a version, the one in its package.json. The Android build takes the
// same number from the same file (android/app/build.gradle), so what the terminal reports is
// what was installed.
export const APP_VERSION: string = pkg.version;
