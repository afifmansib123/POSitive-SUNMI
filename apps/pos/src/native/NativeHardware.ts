import type { CodegenTypes, TurboModule } from 'react-native';
import { TurboModuleRegistry } from 'react-native';

// The face of the native module (android/app/src/main/java/com/positivepos/hardware).
// React Native reads THIS file when the app is built and generates the Kotlin class the module
// must fill in, so the two sides cannot disagree about a name or a type.
// Everything complicated crosses as JSON text; src/hardware.ts gives it types again.
export interface Spec extends TurboModule {
  printerInfo(): Promise<string>;
  renderReceipt(receipt: string, widthDots: number): Promise<string>;
  printReceipt(receipt: string, widthDots: number, cut: boolean): Promise<string>;
  customerDisplay(): Promise<string>;
  showCustomer(content: string): Promise<boolean>;
  clearCustomer(): Promise<boolean>;
  drawerInfo(): Promise<string>;
  openDrawer(): Promise<string>;
  // Not hardware, but work that must run in native code to be fast enough: the slow hash that
  // proves a PIN (PBKDF2-HMAC-SHA256, 32 bytes, hex).
  pinProof(pin: string, saltHex: string, iterations: number): Promise<string>;
  // What the device says it is (chapter 41): { serial, model, brand, android }. `serial` is ''
  // where the device will not say.
  deviceInfo(): Promise<string>;
  // Not a function to call but an event to listen to: one scan, as JSON, whichever scanner read it.
  readonly onScan: CodegenTypes.EventEmitter<string>;
}

export default TurboModuleRegistry.getEnforcing<Spec>('Hardware');
