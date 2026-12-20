const fs = require('node:fs');
const path = require('node:path');
const { withDangerousMod, withMainApplication } = require('@expo/config-plugins');

/**
 * 1) Gradle 9 removed `org.gradle.util.VersionNumber`, which `onnxruntime-react-native@1.24.x`
 *    still references at `android/build.gradle:250` for a legacy RN < 0.71 check.
 * 2) Ensures `ai.onnxruntime.reactnative.OnnxruntimePackage()` is registered in `MainApplication.kt`
 *    so `NativeModules.Onnxruntime` is never null under React Native New Architecture.
 */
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
        const next = src.replace(
          'if (VersionNumber.parse(REACT_NATIVE_VERSION) < VersionNumber.parse("0.71")) {',
          'if (REACT_NATIVE_VERSION.tokenize(".")[0].toInteger() == 0 && REACT_NATIVE_VERSION.tokenize(".")[1].toInteger() < 71) {',
        );
        if (next !== src) fs.writeFileSync(file, next, 'utf8');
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
