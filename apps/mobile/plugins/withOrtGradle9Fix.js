const fs = require('node:fs');
const path = require('node:path');
const { withDangerousMod } = require('@expo/config-plugins');

/**
 * Gradle 9 removed `org.gradle.util.VersionNumber`, which `onnxruntime-react-native@1.24.x`
 * still references at `android/build.gradle:250` for a legacy RN < 0.71 check.
 */
module.exports = function withOrtGradle9Fix(config) {
  return withDangerousMod(config, [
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
};
