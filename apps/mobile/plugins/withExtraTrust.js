// Trust SSL.com TLS RSA Root CA 2022 for the Régie essence Québec fuel feed only (D64 follow-up).
// The Régie server chains to this 2022 root, which Android 13 and older do not ship, so every price download failed
// there with "Trust anchor for certification path not found". The root is public (SSL.com repository), pinned below by
// SHA-256, and added next to the system roots for that one domain; every other host keeps the default trust.
// Debug builds get a copy that also allows cleartext (Metro over adb reverse), as React Native's debug manifest does.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { withAndroidManifest, withDangerousMod } = require('expo/config-plugins');

const PEM = path.join(__dirname, 'certs', 'sslcom_tls_rsa_root_2022.pem');
const PEM_SHA256 = '8FAF7D2E2CB4709BB8E0B33666BF75A5DD45B5DE480F8EA8D4BFE6BEBC17F2ED';
const RAW_NAME = 'sslcom_tls_rsa_root_2022';
const DOMAINS = ['regieessencequebec.ca'];

function derSha256(pem) {
  const b64 = pem.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
  return crypto.createHash('sha256').update(Buffer.from(b64, 'base64')).digest('hex').toUpperCase();
}

function xml(cleartext) {
  const domains = DOMAINS.map((d) => `        <domain includeSubdomains="true">${d}</domain>`).join('\n');
  return `<?xml version="1.0" encoding="utf-8"?>
<network-security-config>
    <base-config cleartextTrafficPermitted="${cleartext}">
        <trust-anchors>
            <certificates src="system" />
        </trust-anchors>
    </base-config>
    <domain-config>
${domains}
        <trust-anchors>
            <certificates src="system" />
            <certificates src="@raw/${RAW_NAME}" />
        </trust-anchors>
    </domain-config>
</network-security-config>
`;
}

module.exports = function withExtraTrust(config) {
  config = withDangerousMod(config, [
    'android',
    (cfg) => {
      const pem = fs.readFileSync(PEM, 'utf8');
      if (derSha256(pem) !== PEM_SHA256) throw new Error('withExtraTrust: root certificate fingerprint mismatch');
      const src = path.join(cfg.modRequest.platformProjectRoot, 'app', 'src');
      for (const [variant, cleartext] of [
        ['main', false],
        ['debug', true],
      ]) {
        fs.mkdirSync(path.join(src, variant, 'res', 'xml'), { recursive: true });
        fs.writeFileSync(path.join(src, variant, 'res', 'xml', 'network_security_config.xml'), xml(cleartext));
      }
      fs.mkdirSync(path.join(src, 'main', 'res', 'raw'), { recursive: true });
      fs.writeFileSync(path.join(src, 'main', 'res', 'raw', `${RAW_NAME}.pem`), pem);
      return cfg;
    },
  ]);
  return withAndroidManifest(config, (cfg) => {
    const app = cfg.modResults.manifest.application?.[0];
    if (app) app.$['android:networkSecurityConfig'] = '@xml/network_security_config';
    return cfg;
  });
};
