# Chapter 10: The POS app, and the shared engine on a Sunmi device

The first chapter that is not backend. It makes the Android app as an empty shell with one job: to show, on a real Sunmi terminal, that the pricing engine the backend runs gives the same answers there. Everything the app will do later (pricing every sale itself, selling with no connection) stands on that.

Tag `ch10`. Nothing changed in the backend; its tests are as in chapter 9.

**How to read this chapter.** As before: each step says why, gives the commands in order, shows one file in full, lists what is written around it, and ends with a check. The checks of this chapter need an Android device connected by USB.

```bash
git diff --stat ch09 ch10
git show ch10:apps/pos/src/golden.ts
```

**This chapter is smaller than the plan said.** Chapter 10 was planned as the whole foundation: local database, sync, hardware. Done in one piece that would have been a commit nobody can study. It is now four chapters, each with one thing to prove on a device, and the later chapters moved up by three numbers (the new plan is in `HANDOFF.md`):

| Chapter | Proves | Gate of the requirements |
| --- | --- | --- |
| 10 (this one) | The shared packages run on the device and agree with the backend | the last condition of G3 |
| 11 | 20,000 products in a local database; a scan finds its line in time | G1 |
| 12 | Sales made on the terminal survive kills and power cuts and reach the backend once | G3 |
| 13 | Bangla receipts on Sunmi printers; scanner, drawer, display | G2 |

**What the requirements ask for here**

| Requirement | Step |
| --- | --- |
| One pricing engine package, shared by the terminal and the backend (POS-070 to POS-072, OFF-12) | 10.2, 10.3 |
| "If the same engine package cannot run on both sides with identical results, the technology choice changes before the build starts" (section 12.1, G3) | 10.4 |
| Names and messages in Bangla and English (LOC-02) | 10.3 |

| Step | What it does | The file to understand |
| --- | --- | --- |
| 10.1 | What the machine needs | (commands only) |
| 10.2 | The app, inside the workspace | `apps/pos/package.json`, `metro.config.js` |
| 10.3 | The golden cases, in the app | `apps/pos/src/golden.ts` |
| 10.4 | Build, install, read the result | (commands and their output) |

---

## 10.1 What the machine needs

**Why.** An Android app is built by Gradle, which needs Java and the Android SDK. None of it was needed until now.

**Commands** (macOS; what was already there on the build machine is noted)

```bash
brew install openjdk@17                      # Java 17. Homebrew does not put it on the PATH, so:
export JAVA_HOME="$(brew --prefix openjdk@17)/libexec/openjdk.jdk/Contents/Home"
export ANDROID_HOME="$HOME/Library/Android/sdk"   # where Android Studio or the command-line tools put the SDK
adb devices                                  # the device must be listed, ending in "device"
```

If `adb devices` shows nothing although the cable is in: USB debugging is off on the device (Settings, About, tap the build number seven times, then Developer options), or `adb` needs a restart (`adb kill-server; adb start-server`). The second was the case here.

The SDK needs the licences accepted once (Android Studio does that on first start). The exact platform and build tools the app asks for (37 at the time of writing) are downloaded by the first build itself.

---

## 10.2 The app, inside the workspace

**Why.** The app must import `@positive/pricing` and `@positive/error-codes` the way the backend does: as workspace packages, not as copies. So it lives in `apps/pos`, next to `apps/backend`.

React Native was chosen in the plan for this reason: the shared packages are TypeScript, and a React Native app runs TypeScript on the device. It is the bare React Native, not Expo, because the Sunmi printer and scanner will need native Android code (chapter 13) and the bare project is the one whose `android/` folder is ours.

**Commands**

```bash
cd apps
npx @react-native-community/cli@latest init PositivePos --directory pos --version 0.88.1 --skip-install --skip-git-init
cd pos
rm -rf ios Gemfile .bundle __tests__ jest.config.js README.md .eslintrc.js .prettierrc.js   # Android only; tests and lint come with the first real code
# edit package.json and metro.config.js (below), then from the repo root:
pnpm install
```

**The files to understand**

`apps/pos/package.json`. Two lines in `devDependencies` are there because of pnpm: it gives every package only the dependencies it names, and the Android build looks for `@react-native/gradle-plugin` and `@react-native/codegen` next to the app.

```json
{
  "name": "@positive/pos",
  "version": "0.0.1",
  "private": true,
  "scripts": {
    "start": "pnpm -w build:packages && react-native start",
    "android": "react-native run-android",
    "typecheck": "tsc --noEmit"
  },
  "dependencies": {
    "react": "19.3.0",
    "react-native": "0.88.1",
    "@react-native/new-app-screen": "0.88.1",
    "react-native-safe-area-context": "^5.5.2",
    "@positive/pricing": "workspace:*",
    "@positive/error-codes": "workspace:*"
  },
  "devDependencies": {
    "@babel/core": "^7.25.2",
    "@babel/runtime": "^7.25.0",
    "@react-native-community/cli": "20.2.0",
    "@react-native-community/cli-platform-android": "20.2.0",
    "@react-native/babel-preset": "0.88.1",
    "@react-native/metro-config": "0.88.1",
    "@react-native/typescript-config": "0.88.1",
    "@types/react": "^19.2.0",
    "typescript": "^6.0.3",
    "@react-native/gradle-plugin": "0.88.1",
    "@react-native/codegen": "0.88.1"
  },
  "engines": {
    "node": ">= 22.11.0"
  }
}
```

`apps/pos/metro.config.js`. Metro is the bundler: it turns the app's TypeScript and everything it imports into the one file the device runs.

```js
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
```

**Written around it**

| File | Worth noticing |
| --- | --- |
| `packages/pricing/package.json` | `exports` gained `./golden/cases.json`. A package only lets out what it names there, and the app needs that file |
| `apps/pos/tsconfig.json` | `resolveJsonModule`, to import the JSON file; `types: []`, because the template expected Jest |
| `apps/pos/android/` | As the template made it. `local.properties` (the path of your SDK) is not committed |

---

## 10.3 The golden cases, in the app

**Why.** Chapter 4 saved twelve carts and the result the engine gives for each, and said: the Android app will replay the same file. This is that moment. The backend runs the engine on Node (the V8 engine); the device runs it on Hermes, a different JavaScript engine made for phones. The pricing code uses `BigInt` for every multiplication. If Hermes rounded one of them differently, every sale would be flagged as wrong.

**The file to understand:** `apps/pos/src/golden.ts`.

```ts
import { ENGINE_VERSION, priceCart, type Cart, type PriceData, type PricingResult } from '@positive/pricing';
import cases from '@positive/pricing/golden/cases.json';

// Chapter 4 saved twelve carts with the result the pricing engine gives for them
// (packages/pricing/golden/cases.json). The backend's tests replay that file on Node.
// This replays the SAME file inside the app, on the phone's own JavaScript engine (Hermes).
// If both pass, the terminal and the backend price alike - not by hope, by proof.
export interface GoldenReport {
  engine: number;
  cases: number;
  passed: number;
  failed: string[];
  milliseconds: number;
  runtime: string;
}

// Two results are equal when they are the same JSON. Keys are sorted first, so the order in
// which an engine happens to list them does not matter.
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, v) =>
    v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v,
  );
}

export function runGolden(): GoldenReport {
  const list = cases as unknown as { name: string; data: PriceData; cart: Cart; expected: PricingResult }[];
  const started = Date.now();
  const failed: string[] = [];
  for (const c of list) {
    try {
      if (canonical(priceCart(c.cart, c.data)) !== canonical(c.expected)) failed.push(c.name);
    } catch (e) {
      failed.push(`${c.name}: ${(e as Error).message}`);
    }
  }
  const hermes = (globalThis as { HermesInternal?: { getRuntimeProperties?: () => Record<string, string> } }).HermesInternal;
  return {
    engine: ENGINE_VERSION, cases: list.length, passed: list.length - failed.length, failed, milliseconds: Date.now() - started,
    runtime: hermes ? `Hermes ${hermes.getRuntimeProperties?.()['OSS Release Version'] ?? ''}`.trim() : 'not Hermes',
  };
}
```

**Written around it:** `apps/pos/App.tsx`, the whole app for now. It runs the cases once, shows the result, and writes one line to the device log so the result can be read from the computer. It also shows one error text from `@positive/error-codes` in English and Bangla: the second shared package, and the first Bangla on the device's screen.

```tsx
import React, { useMemo } from 'react';
import { Platform, StatusBar, StyleSheet, Text, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { errorMessage } from '@positive/error-codes';
import { runGolden } from './src/golden';

// Chapter 10: the first screen of the app has one job - to show that the shared packages
// run on this device and give the backend's answers.
export default function App() {
  const report = useMemo(() => {
    const r = runGolden();
    // One line in the device log, so the result can be read without looking at the screen:
    //   adb logcat -s ReactNativeJS
    console.log(`POSITIVE_GOLDEN ${JSON.stringify(r)}`);
    return r;
  }, []);
  const ok = report.failed.length === 0;

  return (
    <SafeAreaProvider>
      <StatusBar barStyle="dark-content" />
      <SafeAreaView style={styles.screen}>
        <Text style={styles.title}>POSitive</Text>
        <Text style={styles.label}>Pricing engine on this device</Text>
        <Text style={[styles.result, ok ? styles.good : styles.bad]}>
          {report.passed} of {report.cases} golden cases {ok ? 'match the backend' : 'MATCH'}
        </Text>
        {report.failed.map((name) => <Text key={name} style={styles.bad}>differs: {name}</Text>)}
        <View style={styles.facts}>
          <Text style={styles.fact}>Engine version {report.engine}</Text>
          <Text style={styles.fact}>{report.runtime}</Text>
          <Text style={styles.fact}>{report.milliseconds} ms for all cases</Text>
          <Text style={styles.fact}>Android {Platform.Version}</Text>
        </View>
        {/* The error texts are shared too: the same Bangla sentence the backend would send. */}
        <Text style={styles.label}>Shared error texts</Text>
        <Text style={styles.fact}>{errorMessage('SALE_PRICES_CHANGED', 'en')}</Text>
        <Text style={styles.fact}>{errorMessage('SALE_PRICES_CHANGED', 'bn')}</Text>
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#ffffff', padding: 20 },
  title: { fontSize: 28, fontWeight: '700', color: '#111111', marginBottom: 16 },
  label: { fontSize: 13, color: '#666666', marginTop: 20, marginBottom: 6 },
  result: { fontSize: 20, fontWeight: '600' },
  good: { color: '#0a7a33' },
  bad: { color: '#b3261e' },
  facts: { marginTop: 12 },
  fact: { fontSize: 15, color: '#222222', marginVertical: 2 },
});
```

---

## 10.4 Build, install, read the result

**Commands**

```bash
cd apps/pos/android
./gradlew assembleDebug -PreactNativeArchitectures=arm64-v8a      # the first build downloads a lot; about three minutes here
# BUILD SUCCESSFUL in 2m 35s
adb install -r app/build/outputs/apk/debug/app-debug.apk
cd .. && pnpm start                                               # Metro: serves the app's code to the debug build. Leave it running
```

In a second terminal:

```bash
adb reverse tcp:8081 tcp:8081                  # lets the device reach Metro on this computer through the cable
adb shell am start -n com.positivepos/.MainActivity
adb logcat -d -s ReactNativeJS:V | grep POSITIVE_GOLDEN
```

On the first install the device may ask "Send app for a security check?" (Google Play Protect). It is our own debug build: choose "Don't send". `adb install` waits until that is answered.

**Check.** On a Sunmi V2s (Android 11, 2.8 GB of memory), the log line was:

```
POSITIVE_GOLDEN {"engine":1,"cases":12,"passed":12,"failed":[],"milliseconds":77,"runtime":"Hermes 260318099.0.5"}
```

and the screen read:

```
POSitive
Pricing engine on this device
12 of 12 golden cases match the backend
Engine version 1
Hermes 260318099.0.5
77 ms for all cases
Android 30
Shared error texts
Prices have changed. Review the sale before taking payment.
দাম পরিবর্তিত হয়েছে। পেমেন্ট নেওয়ার আগে বিক্রয়টি দেখে নিন।
```

Twelve of twelve: the terminal and the backend price alike, on the device's own JavaScript engine. Twelve carts, the largest with six lines, in 77 milliseconds.

"Android 30" is the API level; it is Android 11.

A debug build gets its code from Metro. Without Metro running and `adb reverse`, the app shows a red error screen: that is expected, and release builds (chapter 18) carry their code inside.

---

## Mistakes found while building

| What went wrong | How it showed | Fix |
| --- | --- | --- |
| `adb devices` was empty though the device was plugged in and listed under USB | The first commands | The `adb` server had started before the device was ready. `adb kill-server; adb start-server` |
| The install seemed to hang | `adb install` did not return | The device was showing the Play Protect question; it waits for an answer |
| The template's `tsconfig` expected Jest, and its `StatusBar` no longer takes `backgroundColor` | `tsc` | `types: []`; the prop removed |

## Versions pinned in this chapter

| What | Version | Why this one |
| --- | --- | --- |
| React Native | 0.88.1 | The current release when the app was made; the version every other package here follows |
| React | 19.3.0 | The one React Native 0.88.1 asks for |
| `@react-native/gradle-plugin`, `@react-native/codegen` | 0.88.1 | Must equal React Native's version; named only so pnpm puts them where the Android build looks |
| Java | 17 (OpenJDK 17.0.18) | What the Android build tools of this React Native run on |
| Gradle | 9.4.1, Android SDK 37, NDK 27.1.12297006 | As the React Native template sets them; not chosen by us |

## Alternatives rejected

| Instead of | I considered | Why not |
| --- | --- | --- |
| React Native | A native Kotlin app | The requirements want one pricing engine on both sides. A Kotlin app would need the engine written a second time, and the golden file would then test two programs against each other for ever |
| Bare React Native | Expo | Sunmi's printer and scanner need native Android code; the bare project keeps `android/` in our hands from the first day |
| The app in the workspace | Its own repository | It imports the shared packages; in another repository they would be copies |
| Keeping pnpm's strict linking and naming two extra packages | Switching the whole workspace to hoisted linking | That would change how the backend finds its packages, to solve a problem of the app |
| Replaying the golden file on the device | Trusting that JavaScript is JavaScript | Hermes is a different engine from Node's. Section 12.1 makes identical results a condition for the whole technology choice |
| Four chapters for the app's foundation | One | One thing to prove on a device per chapter; one commit that can be studied |
