// The caller resolves and bounds-checks the document asset path first.
function pageImages(bytes, nativeImage, { fullPageOnly = false } = {}) {
  const image = nativeImage.createFromBuffer(bytes);
  if (image.isEmpty()) throw new Error('原页图片无法读取');
  const encode = buffer => 'data:image/png;base64,' + buffer.toString('base64');
  // Preflight needs only the existing PNG, not two unused crops or a re-encode.
  if (fullPageOnly && bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) return [encode(bytes)];
  if (fullPageOnly) return [encode(image.toPNG())];
  const { width, height } = image.getSize(), half = Math.ceil(width / 2);
  return [image, image.crop({ x: 0, y: 0, width: half, height }),
    image.crop({ x: width - half, y: 0, width: half, height })].map(img => encode(img.toPNG()));
}
module.exports = { pageImages };
