#!/bin/zsh
# Build the release APK on this Mac (chapter 41).
#   apps/pos/scripts/release.sh
# The signing key is named in the environment or in ~/.gradle/gradle.properties (see
# android/app/build.gradle); it is never in the repository. The APK is the one file to upload
# to the Sunmi partner portal. It serves every backend: where the backend is, is typed when a
# terminal is set up.
set -e
cd "$(dirname "$0")/.."
version=$(node -p "require('./package.json').version")
[ -n "$(git status --porcelain -- . ../../packages)" ] && echo "WARNING: there are changes that are not committed; this APK is not what the tag holds."
pnpm -w build:packages > /dev/null
(cd android && ./gradlew assembleRelease "$@")
apk=android/app/build/outputs/apk/release/app-release.apk
out=android/app/build/outputs/apk/release/positive-pos-$version.apk
cp $apk $out
echo "version   $version"
echo "file      $(pwd)/$out"
echo "size      $(stat -f %z $out) bytes"
echo "sha256    $(shasum -a 256 $out | cut -d' ' -f1)"
