export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

// Inspect bytes rather than trusting the filename or client Content-Type.
export function hasValidImageSignature(file: Express.Multer.File): boolean {
  const bytes = file.buffer;
  if (bytes.length === 0 || bytes.length > MAX_IMAGE_BYTES) return false;

  switch (file.mimetype) {
    case "image/jpeg":
      return (
        bytes.length >= 3 &&
        bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))
      );
    case "image/png":
      return (
        bytes.length >= 8 &&
        bytes
          .subarray(0, 8)
          .equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
      );
    case "image/webp":
      return (
        bytes.length >= 12 &&
        bytes.subarray(0, 4).equals(Buffer.from("RIFF")) &&
        bytes.subarray(8, 12).equals(Buffer.from("WEBP"))
      );
    default:
      return false;
  }
}
