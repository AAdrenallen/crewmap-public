// Patches react-native-libsodium's iOS ObjC++ bridge for React Native 0.88 Bridgeless / New Architecture
// (conforms to RCTTurboModule + RCTTurboModuleWithJSIBindings via ObjCInteropTurboModule so JSI globals install).
const fs = require('fs');
const path = require('path');
const { withDangerousMod } = require('expo/config-plugins');

const PATCHED_MM = `#import "Libsodium.h"
#import <React/RCTLog.h>
#import <ReactCommon/RCTInteropTurboModule.h>
#import <ReactCommon/RCTTurboModule.h>
#import <ReactCommon/RCTTurboModuleWithJSIBindings.h>
#import "react-native-libsodium.h"

@interface Libsodium () <RCTTurboModule, RCTTurboModuleWithJSIBindings>
@end

@implementation Libsodium

@synthesize bridge=_bridge;

RCT_EXPORT_MODULE()

- (std::shared_ptr<facebook::react::TurboModule>)getTurboModule:
    (const facebook::react::ObjCTurboModule::InitParams &)params {
  return std::make_shared<facebook::react::ObjCInteropTurboModule>(params);
}

- (void)installJSIBindingsWithRuntime:(facebook::jsi::Runtime &)runtime
                          callInvoker:(const std::shared_ptr<facebook::react::CallInvoker> &)callinvoker {
  RCTLogInfo(@"installing libsodium via RCTTurboModuleWithJSIBindings");
  ReactNativeLibsodium::installLibsodium(runtime);
}

RCT_EXPORT_BLOCKING_SYNCHRONOUS_METHOD(install) {
  return @YES;
}

@end
`;

module.exports = function withLibsodiumIosFix(config) {
  return withDangerousMod(config, [
    'ios',
    (cfg) => {
      const pkg = require.resolve('react-native-libsodium/package.json', {
        paths: [cfg.modRequest.projectRoot],
      });
      const mmPath = path.join(path.dirname(pkg), 'ios', 'Libsodium.mm');
      const cur = fs.readFileSync(mmPath, 'utf8');
      if (!cur.includes('getTurboModule:')) {
        fs.rmSync(mmPath);
        fs.writeFileSync(mmPath, PATCHED_MM);
      }
      return cfg;
    },
  ]);
};
