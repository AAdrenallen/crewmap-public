// Gives the Mapbox SDKs the public token natively (Android `mapbox_access_token` string resource, iOS
// `MBXAccessToken`), so a MapView created before JS has run `Mapbox.setAccessToken` cannot crash. Seen on the first
// launch after an app update: the native MapView inflated ~190 ms after JS started and threw
// MapboxConfigurationException. The token is the public pk. one already embedded in the JS config (extra).
const { withStringsXml, withInfoPlist, AndroidConfig } = require('expo/config-plugins');

module.exports = function withMapboxToken(config) {
  const token = config.extra?.mapboxPublicToken ?? '';
  if (!token) return config;
  config = withStringsXml(config, (cfg) => {
    cfg.modResults = AndroidConfig.Strings.setStringItem(
      [{ $: { name: 'mapbox_access_token', translatable: 'false' }, _: token }],
      cfg.modResults,
    );
    return cfg;
  });
  return withInfoPlist(config, (cfg) => {
    cfg.modResults.MBXAccessToken = token;
    return cfg;
  });
};
