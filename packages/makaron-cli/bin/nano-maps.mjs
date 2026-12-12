// Shared by the standalone CLI and the hosted image adapter. Google uses ordinary
// image + text inputs for these tasks, with RGB encoding defined by the prompt.
// https://aistudio.google.com/docs/image-generation#promptable-dense-visual-perception
const depth = [
  'Estimate monocular metric depth for the whole scene. Encode distance using this continuous RGB ramp (metres):',
  '0 black, 0.38 dark red, 0.80 red, 1.28 orange, 1.83 yellow, 2.47 yellow-green, 3.23 green, 4.14 aquamarine,',
  '5.28 cyan, 6.73 sky blue, 8.71 blue, 11.6 violet, 16.5 magenta, 27.4 pink, 50 pale pink, infinity white.',
  'Interpolate smoothly on surfaces and preserve sharp occlusion boundaries.',
].join(' ');

const normal = [
  'Estimate camera-space surface normals for the entire scene. Unit axes point right (+X), up (+Y), and toward the camera (+Z).',
  'Encode RGB = round(127.5 * (1-nx, 1+ny, 1+nz)). A front-facing plane is (128,128,255),',
  'left (255,128,128), right (0,128,128), up (128,255,128), down (128,0,128).',
  'Preserve changes of orientation across curved surfaces and folds.',
].join(' ');

/** @param {string | undefined} task @param {string} [instruction] */
export function nanoMapPreset(task, instruction = '') {
  if (task !== 'depth' && task !== 'normal') return undefined;
  return {
    imageResolution: '2K',
    imageReasoningEffort: /** @type {const} */ ('high'),
    outputFormat: /** @type {const} */ ('png'),
    prompt: [
      task === 'depth' ? depth : normal,
      'Return only one opaque map registered to the source. Keep its framing, proportions and contours exactly.',
      'Exclude source colors, texture, cast shadows, illumination, labels, legends and borders.',
      instruction.trim() && 'Scene interpretation: ' + instruction.trim(),
    ].filter(Boolean).join(' '),
  };
}
