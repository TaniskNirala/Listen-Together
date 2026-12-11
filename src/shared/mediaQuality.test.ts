import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildDirectQualityVariantUrl,
  detectDirectUrlResolution,
  formatVideoHeightAsQuality,
  formatYouTubeQualityLabel,
  mapQualityToYouTubeLevel,
  parseMediaQualityPreference,
} from './mediaQuality';

test('parseMediaQualityPreference and mapQualityToYouTubeLevel handle valid and invalid inputs', () => {
  assert.equal(parseMediaQualityPreference('720p'), '720p');
  assert.equal(parseMediaQualityPreference('240p'), '240p');
  assert.equal(parseMediaQualityPreference('unknown'), 'auto');
  assert.equal(mapQualityToYouTubeLevel('1080p'), 'hd1080');
  assert.equal(mapQualityToYouTubeLevel('480p'), 'large');
  assert.equal(mapQualityToYouTubeLevel('auto'), 'default');
  assert.equal(formatYouTubeQualityLabel('hd720'), '720p');
  assert.equal(formatVideoHeightAsQuality(720), '720p');
  assert.equal(formatVideoHeightAsQuality(1080), '1080p');
});

test('detectDirectUrlResolution and buildDirectQualityVariantUrl handle febspot-style MP4 URLs safely', () => {
  const febspot = 'https://st86.febspot.com/videos/3643000/3643890/3643890_720p.mp4';
  assert.equal(detectDirectUrlResolution(febspot), '720p');
  assert.equal(
    buildDirectQualityVariantUrl(febspot, '480p'),
    'https://st86.febspot.com/videos/3643000/3643890/3643890_480p.mp4'
  );
  assert.equal(buildDirectQualityVariantUrl(febspot, 'auto'), febspot);

  // Preserves query params
  const signed = 'https://cdn.example.com/v/clip-1080p.webm?token=xyz';
  assert.equal(
    buildDirectQualityVariantUrl(signed, '360p'),
    'https://cdn.example.com/v/clip-360p.webm?token=xyz'
  );

  // Leaves non-resolution filenames untouched
  const plain = 'https://cdn.example.com/v/movie.mp4';
  assert.equal(detectDirectUrlResolution(plain), null);
  assert.equal(buildDirectQualityVariantUrl(plain, '480p'), plain);
});
