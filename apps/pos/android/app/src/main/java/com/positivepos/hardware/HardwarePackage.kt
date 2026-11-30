package com.positivepos.hardware

import com.facebook.react.BaseReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.module.model.ReactModuleInfo
import com.facebook.react.module.model.ReactModuleInfoProvider

// Tells React Native that this app has a module called "Hardware" and how to make it.
class HardwarePackage : BaseReactPackage() {
  override fun getModule(name: String, reactContext: ReactApplicationContext): NativeModule? =
    if (name == HardwareModule.NAME) HardwareModule(reactContext) else null

  override fun getReactModuleInfoProvider() = ReactModuleInfoProvider {
    mapOf(HardwareModule.NAME to ReactModuleInfo(HardwareModule.NAME, HardwareModule.NAME, false, false, false, true))
  }
}
