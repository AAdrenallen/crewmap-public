import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { VOICE_PACKS } from '../../packages/shared/src/voicePackList.ts';

// The slim ONNX Runtime holds only the operators the voice packs need (D156). A pack with other models would fail on the
// phone when it loads, so a changed model must go through required_ops.py and build-android.sh first.
const root = new URL('../../', import.meta.url);
const read = (p) => readFileSync(new URL(p, root));
const json = (p) => JSON.parse(read(p));
const sha = (b) => createHash('sha256').update(b).digest('hex');
const ops = json('tools/voice/ort/required_ops.json');
const slim = json('apps/mobile/vendor/ort/slim.json');

test('the shipped engine is the one built from the current operator list', () => {
  assert.equal(sha(read('tools/voice/ort/required_ops.config')), ops.configSha256, 'required_ops.config was edited by hand: run required_ops.py');
  assert.equal(slim.configSha256, ops.configSha256, 'operator list changed: run tools/voice/ort/build-android.sh');
  assert.equal(sha(read(`apps/mobile/vendor/ort/${slim.file}`)), slim.sha256);
  assert.ok(slim.engineBytes < 11_000_000, `engine grew to ${slim.engineBytes} bytes`);
});

test('every model of every pack was read for the operator list', () => {
  for (const pack of VOICE_PACKS) {
    for (const f of pack.files.filter((x) => x.name.endsWith('.onnx'))) {
      const known = ops.models.some((m) => m.file === f.name && (f.md5 ? m.md5 === f.md5 : ['hybrid', 'fp16'].includes(m.pack)));
      assert.ok(known, `${pack.id}/${f.name}: run required_ops.py with this pack, then build-android.sh`);
    }
  }
});
