import type { TurboModule } from 'react-native';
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
}

export default TurboModuleRegistry.getEnforcing<Spec>('Hardware');
