const fs = require('node:fs');
const path = require('node:path');
const { withDangerousMod, withMainApplication } = require('@expo/config-plugins');

/**
 * 1) Gradle 9 removed `org.gradle.util.VersionNumber`, which `onnxruntime-react-native@1.24.x`
 *    still references at `android/build.gradle:250` for a legacy RN < 0.71 check.
 * 2) Ensures `ai.onnxruntime.reactnative.OnnxruntimePackage()` is registered in `MainApplication.kt`
 *    so `NativeModules.Onnxruntime` is never null under React Native New Architecture.
 * 4) Its JSI library is linked for 16 KB memory pages (it was the one 4 KB-aligned library in the APK).
 * 3) Android arm64 links our slim engine (vendor/ort, built by tools/voice/ort/build-android.sh: 9.9 MB instead of 36 MB, no
 *    Microsoft telemetry) in place of `onnxruntime-android:latest.integration`, a floating version that turned telemetry on
 *    by itself (D156). Other ABIs (emulators) use a pinned official version from before that.
 */
const SLIM_ORT = `def slimOrt = fileTree(new File(rootProject.projectDir, '../vendor/ort')).matching { include 'onnxruntime-android-*-slim.aar' }.files
    if (reactNativeArchitectures().toList() == ['arm64-v8a'] && slimOrt.size() == 1) {
      extractLibs files(slimOrt)
    } else {
      extractLibs "com.microsoft.onnxruntime:onnxruntime-android:1.24.3@aar"
    }`;

const PAGE_FLAG = '-DANDROID_SUPPORT_FLEXIBLE_PAGE_SIZES=ON';

const ORT_IOS_PATCHED_MM = `// Patched for React Native 0.88 Bridgeless / New Architecture (RCTTurboModuleWithJSIBindings).
#import "OnnxruntimeModule.h"
#include "JsiMain.h"

#import <Foundation/Foundation.h>
#import <React/RCTLog.h>
#import <ReactCommon/RCTInteropTurboModule.h>
#import <ReactCommon/RCTTurboModule.h>
#import <ReactCommon/RCTTurboModuleWithJSIBindings.h>
#import <jsi/jsi.h>

@interface OnnxruntimeModule () <RCTTurboModule, RCTTurboModuleWithJSIBindings>
@end

@implementation OnnxruntimeModule

@synthesize bridge = _bridge;

static std::shared_ptr<onnxruntimejsi::Env> env;

RCT_EXPORT_MODULE(Onnxruntime)

- (std::shared_ptr<facebook::react::TurboModule>)getTurboModule:
    (const facebook::react::ObjCTurboModule::InitParams &)params {
  return std::make_shared<facebook::react::ObjCInteropTurboModule>(params);
}

- (void)installJSIBindingsWithRuntime:(facebook::jsi::Runtime &)runtime
                          callInvoker:(const std::shared_ptr<facebook::react::CallInvoker> &)callinvoker {
  @try {
    env = onnxruntimejsi::install(runtime, callinvoker);
  } @catch (...) {
    RCTLogError(@"onnxruntime JSI install failed");
  }
}

RCT_EXPORT_BLOCKING_SYNCHRONOUS_METHOD(install) {
  return @YES;
}

- (void)dealloc {
  env.reset();
}

@end
`;

module.exports = function withOrtGradle9Fix(config) {
  config = withDangerousMod(config, [
    'android',
    async (c) => {
      const candidates = [
        path.resolve(c.modRequest.projectRoot, 'node_modules/onnxruntime-react-native/android/build.gradle'),
        path.resolve(c.modRequest.projectRoot, '../../node_modules/onnxruntime-react-native/android/build.gradle'),
      ];
      for (const file of candidates) {
        if (!fs.existsSync(file)) continue;
        const src = fs.readFileSync(file, 'utf8');
        let next = src.replace(
          'if (VersionNumber.parse(REACT_NATIVE_VERSION) < VersionNumber.parse("0.71")) {',
          'if (REACT_NATIVE_VERSION.tokenize(".")[0].toInteger() == 0 && REACT_NATIVE_VERSION.tokenize(".")[1].toInteger() < 71) {',
        );
        next = next
          .replace('extractLibs "com.microsoft.onnxruntime:onnxruntime-android:latest.integration@aar"', () => SLIM_ORT)
          .replaceAll('"-DUSE_NNAPI=${!useQnn}"', '"-DUSE_NNAPI=OFF"');
        if (!next.includes(PAGE_FLAG)) next = next.replaceAll('"-DANDROID_STL=c++_shared",', `"-DANDROID_STL=c++_shared", "${PAGE_FLAG}",`);
        if (!next.includes(PAGE_FLAG)) throw new Error('withOrtGradle9Fix: onnxruntime-react-native changed, 16 KB pages not set');
        if (!next.includes('slimOrt')) throw new Error('withOrtGradle9Fix: onnxruntime-react-native changed, slim engine not linked');
        if (next !== src) {
          fs.rmSync(file); // pnpm hard-links files from its store: replace the link, do not edit the shared copy
          fs.writeFileSync(file, next, 'utf8');
          // An older engine unpacked by an earlier build would match the same CMake glob as the slim one.
          const build = path.join(path.dirname(file), 'build');
          for (const d of fs.existsSync(build) ? fs.readdirSync(build) : []) {
            if (/^onnxruntime-android-.*\.aar$/.test(d)) fs.rmSync(path.join(build, d), { recursive: true, force: true });
          }
        }
      }
      return c;
    },
  ]);

  config = withDangerousMod(config, [
    'ios',
    async (c) => {
      const podfile = path.resolve(c.modRequest.platformProjectRoot, 'Podfile');
      const localPkg = path.resolve(c.modRequest.projectRoot, 'node_modules/onnxruntime-react-native');
      const rootPkg = path.resolve(c.modRequest.projectRoot, '../../node_modules/onnxruntime-react-native');
      if (fs.existsSync(podfile) && !fs.existsSync(localPkg) && fs.existsSync(rootPkg)) {
        const src = fs.readFileSync(podfile, 'utf8');
        const next = src.replace(
          /['"]\.\.\/node_modules\/onnxruntime-react-native['"]/g,
          "'../../../node_modules/onnxruntime-react-native'",
        );
        if (next !== src) fs.writeFileSync(podfile, next, 'utf8');
      }
      const mmCandidates = [
        path.resolve(c.modRequest.projectRoot, 'node_modules/onnxruntime-react-native/ios/OnnxruntimeModule.mm'),
        path.resolve(c.modRequest.projectRoot, '../../node_modules/onnxruntime-react-native/ios/OnnxruntimeModule.mm'),
      ];
      for (const mmPath of mmCandidates) {
        if (!fs.existsSync(mmPath)) continue;
        const cur = fs.readFileSync(mmPath, 'utf8');
        if (!cur.includes('getTurboModule:')) {
          fs.rmSync(mmPath);
          fs.writeFileSync(mmPath, ORT_IOS_PATCHED_MM, 'utf8');
        }
      }
      return c;
    },
  ]);

  return withMainApplication(config, (c) => {
    const src = c.modResults.contents;
    if (!src.includes('OnnxruntimePackage')) {
      c.modResults.contents = src.replace(
        'PackageList(this).packages.apply {',
        'PackageList(this).packages.apply {\n          if (none { it is ai.onnxruntime.reactnative.OnnxruntimePackage }) add(ai.onnxruntime.reactnative.OnnxruntimePackage())',
      );
    }
    return c;
  });
};
