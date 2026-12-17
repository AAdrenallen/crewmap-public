// Android keep-alive that does not depend on JS timers: React Native pauses JS timers while the app is in the
// background, so nostr-tools' ping interval never fires there and a relay socket that the carrier NAT dropped stays
// half-open unnoticed. OkHttp pings from its own threads; a failed ping fails the socket, which feeds the app's
// sentinel failover. Applies to every React Native WebSocket (relays), nothing else.
const { withMainApplication } = require('@expo/config-plugins');

const MARK = 'withOkHttpPing';
const PING_SECONDS = 270;

module.exports = function withOkHttpPing(config) {
  return withMainApplication(config, (c) => {
    let src = c.modResults.contents;
    if (src.includes(MARK)) return c;
    const inject = `super.onCreate()
    // ${MARK}: native WebSocket keep-alive (see plugins/withOkHttpPing.js)
    com.facebook.react.modules.network.OkHttpClientProvider.setOkHttpClientFactory(
      object : com.facebook.react.modules.network.OkHttpClientFactory {
        override fun createNewNetworkModuleClient(): okhttp3.OkHttpClient =
          com.facebook.react.modules.network.OkHttpClientProvider.createClientBuilder()
            .pingInterval(${PING_SECONDS}, java.util.concurrent.TimeUnit.SECONDS)
            .build()
      },
    )`;
    if (!src.includes('super.onCreate()')) throw new Error('withOkHttpPing: MainApplication.onCreate not found');
    c.modResults.contents = src.replace('super.onCreate()', inject);
    return c;
  });
};
